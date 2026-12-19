/********************************************************************************
 * Copyright (C) 2022 Arm and others.
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License v. 2.0 which is available at
 * http://www.eclipse.org/legal/epl-2.0.
 *
 * This Source Code may also be made available under the following Secondary
 * Licenses when the conditions for such availability set forth in the Eclipse
 * Public License v. 2.0 are satisfied: GNU General Public License, version 2
 * with the GNU Classpath Exception which is available at
 * https://www.gnu.org/software/classpath/license.html.
 *
 * SPDX-License-Identifier: EPL-2.0 OR GPL-2.0-only WITH Classpath-exception-2.0
 ********************************************************************************/

import type { ApplicationShell } from './shell/index.js';
import { inject, injectable, named } from 'inversify';
import { ContributionProvider, UNTITLED_SCHEME, URI, Disposable, DisposableCollection, Emitter, Event, ILogger } from '../common/index.js';
import { Navigatable, NavigatableWidget } from './navigatable-types.js';
import { AutoSaveMode, Saveable, SaveableSource, SaveableWidget, SaveOptions, SaveReason, setDirty, close, PostCreationSaveableWidget, ShouldSaveDialog } from './saveable.js';
import { waitForClosed, Widget } from './widgets/index.js';
import { FrontendApplicationContribution } from './frontend-application-contribution.js';
import { FrontendApplication } from './frontend-application.js';
import { WindowFocusService } from './window/window-focus-service.js';
import throttle from '../../shared/lodash.throttle/index.cjs';

export const SaveErrorChecker = Symbol('SaveErrorChecker');

/**
 * Contribution point for checking whether a given URI has errors.
 * When `files.autoSaveWhenNoErrors` is enabled, auto-save will be suppressed
 * for files where any registered checker reports errors.
 */
export interface SaveErrorChecker {
    /**
     * Returns `true` if the given URI has errors that should prevent auto-save.
     */
    hasErrors(uri: URI): boolean;
    /**
     * Event fired when the error state may have changed (e.g. diagnostics updated).
     * The SaveableService listens to this to re-evaluate auto-save for dirty widgets.
     */
    onDidErrorStateChange: Event<void>;
}

@injectable()
export class SaveableService implements FrontendApplicationContribution {

    @inject(ContributionProvider) @named(SaveErrorChecker)
    protected readonly errorCheckers: ContributionProvider<SaveErrorChecker>;

    @inject(WindowFocusService)
    protected readonly windowFocusService: WindowFocusService;

    @inject(ILogger) @named('core:SaveableService')
    protected readonly logger: ILogger;

    protected saveThrottles = new Map<Widget, AutoSaveThrottle>();
    protected saveMode: AutoSaveMode = 'off';
    protected saveDelay = 1000;
    protected saveWhenNoErrors = false;
    protected shell: ApplicationShell;

    protected readonly onDidAutoSaveChangeEmitter = new Emitter<AutoSaveMode>();
    protected readonly onDidAutoSaveDelayChangeEmitter = new Emitter<number>();
    protected readonly onDidAutoSaveConditionsChangeEmitter = new Emitter<void>();

    get onDidAutoSaveChange(): Event<AutoSaveMode> {
        return this.onDidAutoSaveChangeEmitter.event;
    }

    get onDidAutoSaveDelayChange(): Event<number> {
        return this.onDidAutoSaveDelayChangeEmitter.event;
    }

    get onDidAutoSaveConditionsChange(): Event<void> {
        return this.onDidAutoSaveConditionsChangeEmitter.event;
    }

    get autoSave(): AutoSaveMode {
        return this.saveMode;
    }

    set autoSave(value: AutoSaveMode) {
        this.updateAutoSaveMode(value);
    }

    /**
     * @returns whether closing the given widget would discard changes, i.e. whether it is dirty and not saved automatically
     */
    wouldLoseChangesOnClose(widget: Widget): boolean {
        const saveable = Saveable.get(widget);
        return !!saveable && saveable.dirty && this.autoSave === 'off';
    }

    get autoSaveDelay(): number {
        return this.saveDelay;
    }

    set autoSaveDelay(value: number) {
        this.updateAutoSaveDelay(value);
    }

    get autoSaveWhenNoErrors(): boolean {
        return this.saveWhenNoErrors;
    }

    set autoSaveWhenNoErrors(value: boolean) {
        this.saveWhenNoErrors = value;
    }

    onDidInitializeLayout(app: FrontendApplication): void {
        this.shell = app.shell;
        // Listen to error state changes from all registered error checkers
        for (const checker of this.errorCheckers.getContributions()) {
            checker.onDidErrorStateChange(() => {
                this.onDidAutoSaveConditionsChangeEmitter.fire();
            });
        }
        // Register restored editors first
        for (const widget of this.shell.widgets) {
            const saveable = Saveable.get(widget);
            if (saveable) {
                this.registerSaveable(widget, saveable);
            }
        }
        this.shell.onDidAddWidget(e => {
            const saveable = Saveable.get(e);
            if (saveable) {
                this.registerSaveable(e, saveable);
            }
        });
        this.shell.onDidChangeCurrentWidget(e => {
            if (this.saveMode === 'onFocusChange') {
                const widget = e.oldValue;
                const saveable = Saveable.get(widget);
                if (saveable && widget && this.shouldAutoSave(widget, saveable)) {
                    this.autoSaveWidgets(widget, saveable, SaveReason.FocusChange);
                }
            }
        });
        this.shell.onDidRemoveWidget(e => {
            this.saveThrottles.get(e)?.dispose();
            this.saveThrottles.delete(e);
        });
        // Save all dirty editors when any application window loses focus
        this.windowFocusService.onDidWindowChangeFocus(({ hasFocus }) => {
            if (!hasFocus) {
                this.saveOnWindowBlur();
            }
        });
    }

    /**
     * Save all dirty saveables when the application window loses focus.
     * Triggered for both `onFocusChange` and `onWindowChange` auto-save modes,
     * matching VSCode's behavior where a window focus loss is a superset of
     * editor focus loss.
     */
    protected saveOnWindowBlur(): void {
        if (this.saveMode !== 'onWindowChange' && this.saveMode !== 'onFocusChange') {
            return;
        }
        if (!this.shell) {
            return;
        }
        for (const widget of this.shell.widgets) {
            const saveable = Saveable.get(widget);
            if (saveable && this.shouldAutoSave(widget, saveable)) {
                this.autoSaveWidgets(widget, saveable, SaveReason.FocusChange);
            }
        }
    }

    protected updateAutoSaveMode(mode: AutoSaveMode): void {
        this.saveMode = mode;
        this.onDidAutoSaveChangeEmitter.fire(mode);
        if (mode === 'onFocusChange') {
            // If the new mode is onFocusChange, we need to save all dirty documents that are not focused
            if (!this.shell) {
                // Shell is not ready yet, skip auto-saving widgets
                return;
            }
            const widgets = this.shell.widgets;
            for (const widget of widgets) {
                const saveable = Saveable.get(widget);
                if (saveable && widget !== this.shell.currentWidget && this.shouldAutoSave(widget, saveable)) {
                    this.autoSaveWidgets(widget, saveable, SaveReason.FocusChange);
                }
            }
        }
    }

    protected updateAutoSaveDelay(delay: number): void {
        this.saveDelay = delay;
        this.onDidAutoSaveDelayChangeEmitter.fire(delay);
    }

    registerSaveable(widget: Widget, saveable: Saveable): Disposable {
        const saveThrottle = new AutoSaveThrottle(
            saveable,
            this,
            () => {
                if (this.saveMode === 'afterDelay' && this.shouldAutoSave(widget, saveable)) {
                    this.autoSaveWidgets(widget, saveable, SaveReason.AfterDelay);
                }
            }
        );
        this.saveThrottles.set(widget, saveThrottle);
        this.applySaveableWidget(widget, saveable);
        return saveThrottle;
    }

    protected getSaveableUri(widget: Widget, saveable: Saveable): URI | undefined {
        const candidate = (saveable as { uri?: string | URI }).uri;
        if (candidate instanceof URI) {
            return candidate;
        }
        if (typeof candidate === 'string' && candidate.length > 0) {
            return new URI(candidate);
        }
        return NavigatableWidget.getUri(widget);
    }

    protected shouldAutoSaveSaveable(saveable: Saveable, uri: URI | undefined): boolean {
        if (uri?.scheme === UNTITLED_SCHEME) {
            // Never auto-save untitled documents
            return false;
        }
        if (saveable.autosaveable === false || !saveable.dirty) {
            return false;
        }
        if (this.saveWhenNoErrors && uri) {
            if (this.errorCheckers.getContributions().some(checker => checker.hasErrors(uri))) {
                return false;
            }
        }
        return true;
    }

    protected getAutoSaveTargets(widget: Widget, saveable: Saveable): Saveable[] {
        if (Saveable.isSource(widget) && widget.getSaveables) {
            return widget.getSaveables().filter(child =>
                this.shouldAutoSaveSaveable(child, this.getSaveableUri(widget, child))
            );
        }
        return this.shouldAutoSaveSaveable(saveable, NavigatableWidget.getUri(widget)) ? [saveable] : [];
    }

    protected async autoSaveWidgets(widget: Widget, saveable: Saveable, saveReason: SaveReason): Promise<void> {
        if (Saveable.isSource(widget) && widget.getSaveables) {
            await Promise.all(this.getAutoSaveTargets(widget, saveable).map(target => target.save({ saveReason })));
            return;
        }
        await saveable.save({ saveReason });
    }

    protected canAutoSaveAllDirty(widget: Widget, saveable: Saveable): boolean {
        if (Saveable.isSource(widget) && widget.getSaveables) {
            const dirtyChildren = widget.getSaveables().filter(child => child.dirty);
            return dirtyChildren.length > 0 && dirtyChildren.every(child =>
                this.shouldAutoSaveSaveable(child, this.getSaveableUri(widget, child))
            );
        }
        return this.shouldAutoSave(widget, saveable);
    }

    protected shouldAutoSave(widget: Widget, saveable: Saveable): boolean {
        return this.getAutoSaveTargets(widget, saveable).length > 0;
    }

    protected applySaveableWidget(widget: Widget, saveable: Saveable): void {
        if (SaveableWidget.is(widget)) {
            return;
        }
        const saveableWidget = widget as PostCreationSaveableWidget;
        setDirty(saveableWidget, saveable.dirty);
        saveable.onDirtyChanged(() => setDirty(saveableWidget, saveable.dirty));
        const closeWithSaving = this.createCloseWithSaving();
        const closeWithoutSaving = async () => {
            const revert = Saveable.closingWidgetWouldLoseSaveable(saveableWidget, Array.from(this.saveThrottles.keys()));
            await this.closeWithoutSaving(saveableWidget, revert);
        };
        Object.assign(saveableWidget, {
            closeWithoutSaving,
            closeWithSaving,
            close: closeWithSaving,
            [close]: saveableWidget.close,
        });
    }

    protected createCloseWithSaving(): (this: SaveableWidget, options?: SaveableWidget.CloseOptions) => Promise<void> {
        let closing = false;
        const doSave = this.closeWithSaving.bind(this);
        return async function (this: SaveableWidget, options?: SaveableWidget.CloseOptions): Promise<void> {
            if (closing) {
                return;
            }
            closing = true;
            try {
                await doSave(this, options);
            } finally {
                closing = false;
            }
        };
    }

    protected async closeWithSaving(widget: PostCreationSaveableWidget, options?: SaveableWidget.CloseOptions): Promise<void> {
        const result = await this.shouldSaveWidget(widget, options);
        if (typeof result === 'boolean') {
            if (result) {
                await this.save(widget, {
                    saveReason: SaveReason.AfterDelay
                });
                if (!Saveable.isDirty(widget)) {
                    await widget.closeWithoutSaving();
                }
            } else {
                await widget.closeWithoutSaving();
            }
        }
    }

    protected async shouldSaveWidget(widget: PostCreationSaveableWidget, options?: SaveableWidget.CloseOptions): Promise<boolean | undefined> {
        if (!Saveable.isDirty(widget)) {
            return false;
        }
        const saveable = Saveable.get(widget);
        if (!saveable) {
            this.logger.warn('Saveable.get returned undefined on a known saveable widget. This is unexpected.');
        }
        // Enter branch if saveable absent since we cannot check autosaveability more definitely.
        if (this.autoSave !== 'off' && (!saveable || this.canAutoSaveAllDirty(widget, saveable))) {
            return true;
        }
        const notLastWithDocument = !Saveable.closingWidgetWouldLoseSaveable(widget, Array.from(this.saveThrottles.keys()));
        if (notLastWithDocument) {
            await widget.closeWithoutSaving(false);
            return undefined;
        }
        if (options && options.shouldSave) {
            return options.shouldSave();
        }
        return new ShouldSaveDialog(widget).open();
    }

    protected async closeWithoutSaving(widget: PostCreationSaveableWidget, doRevert: boolean = true): Promise<void> {
        const saveable = Saveable.get(widget);
        if (saveable && doRevert && saveable.dirty && saveable.revert) {
            await Saveable.revertBeforeClose(widget, saveable, Array.from(this.saveThrottles.keys()));
        }
        widget[close]();
        return waitForClosed(widget);
    }

    /**
     * Indicate if the document can be saved ('Save' command should be disable if not).
     */
    canSave(widget?: Widget): widget is Widget & (Saveable | SaveableSource) {
        return Saveable.isDirty(widget) && (this.canSaveNotSaveAs(widget) || this.canSaveAs(widget));
    }

    canSaveNotSaveAs(widget?: Widget): widget is Widget & (Saveable | SaveableSource) {
        // By default, we never allow a document to be saved if it is untitled.
        return Boolean(widget && NavigatableWidget.getUri(widget)?.scheme !== UNTITLED_SCHEME);
    }

    /**
     * Saves the document
     *
     * No op if the widget is not saveable.
     */
    async save(widget: Widget | undefined, options?: SaveOptions): Promise<URI | undefined> {
        if (this.canSaveNotSaveAs(widget)) {
            const saveable = Saveable.get(widget);
            if (saveable && options?.saveReason && !SaveReason.isManual(options.saveReason) && Saveable.isSource(widget) && widget.getSaveables) {
                await this.autoSaveWidgets(widget, saveable, options.saveReason);
            } else {
                await Saveable.save(widget, options);
            }
            return NavigatableWidget.getUri(widget);
        } else if (this.canSaveAs(widget)) {
            return this.saveAs(widget, options);
        }
    }

    canSaveAs(saveable?: Widget): saveable is Widget & SaveableSource & Navigatable {
        return false;
    }

    saveAs(sourceWidget: Widget & SaveableSource & Navigatable, options?: SaveOptions): Promise<URI | undefined> {
        return Promise.reject('Unsupported: The base SaveResourceService does not support saveAs action.');
    }
}

export class AutoSaveThrottle implements Disposable {

    private _saveable: Saveable;
    private _callback: () => void;
    private _saveService: SaveableService;
    private _disposable: DisposableCollection;
    private _throttle?: ReturnType<typeof throttle>;

    constructor(saveable: Saveable, saveService: SaveableService, callback: () => void, ...disposables: Disposable[]) {
        this._callback = callback;
        this._saveable = saveable;
        this._saveService = saveService;
        this._disposable = new DisposableCollection(
            ...disposables,
            saveable.onContentChanged(() => {
                this.throttledSave();
            }),
            saveable.onDirtyChanged(() => {
                this.throttledSave();
            }),
            saveService.onDidAutoSaveChange(() => {
                this.throttledSave();
            }),
            saveService.onDidAutoSaveDelayChange(() => {
                this.throttledSave(true);
            }),
            saveService.onDidAutoSaveConditionsChange(() => {
                this.throttledSave();
            })
        );
    }

    protected throttledSave(reset = false): void {
        this._throttle?.cancel();
        if (reset) {
            this._throttle = undefined;
        }
        if (this._saveService.autoSave === 'afterDelay' && this._saveable.dirty) {
            if (!this._throttle) {
                this._throttle = throttle(() => this._callback(), this._saveService.autoSaveDelay, {
                    leading: false,
                    trailing: true
                });
            }
            this._throttle();
        }
    }

    dispose(): void {
        this._disposable.dispose();
    }

}
