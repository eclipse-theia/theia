// *****************************************************************************
// Copyright (C) 2017 TypeFox and others.
//
// This program and the accompanying materials are made available under the
// terms of the Eclipse Public License v. 2.0 which is available at
// http://www.eclipse.org/legal/epl-2.0.
//
// This Source Code may also be made available under the following Secondary
// Licenses when the conditions for such availability set forth in the Eclipse
// Public License v. 2.0 are satisfied: GNU General Public License, version 2
// with the GNU Classpath Exception which is available at
// https://www.gnu.org/software/classpath/license.html.
//
// SPDX-License-Identifier: EPL-2.0 OR GPL-2.0-only WITH Classpath-exception-2.0
// *****************************************************************************

import { injectable, postConstruct, inject, named } from '@theia/core/shared/inversify';
import URI from '@theia/core/lib/common/uri';
import { RecursivePartial, Emitter, Event, CommandService, nls, ContributionProvider, Prioritizeable, Disposable } from '@theia/core/lib/common';
import {
    WidgetOpenerOptions, NavigatableWidgetOpenHandler, NavigatableWidgetOptions, CommonCommands, getDefaultHandler, defaultHandlerPriority, DiffUris,
    TabBar, Widget
} from '@theia/core/lib/browser';
import { EditorWidget } from './editor-widget.js';
import { Range, Position, Location, TextEditor } from './editor.js';
import { EditorWidgetFactory } from './editor-widget-factory.js';
import { NavigationLocationService } from './navigation/navigation-location-service.js';
import { PreferenceService } from '@theia/core/lib/common/preferences';
import { ILogger } from '@theia/core';

export interface WidgetId {
    id: number;
    uri: string;
}

export interface EditorOpenerOptions extends WidgetOpenerOptions {
    selection?: RecursivePartial<Range>;
    revealOption?: 'auto' | 'center' | 'centerIfOutsideViewport'; // defaults to 'center'
    preview?: boolean;
    counter?: number;
}

export const EditorSelectionResolver = Symbol('EditorSelectionResolver');
export interface EditorSelectionResolver {
    priority?: number;
    resolveSelection(widget: EditorWidget, options: EditorOpenerOptions, uri?: URI): Promise<RecursivePartial<Range> | undefined>;
}

@injectable()
export class EditorManager extends NavigatableWidgetOpenHandler<EditorWidget> {

    readonly id = EditorWidgetFactory.ID;

    readonly label = nls.localizeByDefault('Text Editor');

    protected readonly onActiveEditorChangedEmitter = new Emitter<EditorWidget | undefined>();
    /**
     * Emit when the active editor is changed.
     */
    readonly onActiveEditorChanged: Event<EditorWidget | undefined> = this.onActiveEditorChangedEmitter.event;

    protected readonly onCurrentEditorChangedEmitter = new Emitter<EditorWidget | undefined>();
    /**
     * Emit when the current editor is changed.
     */
    readonly onCurrentEditorChanged: Event<EditorWidget | undefined> = this.onCurrentEditorChangedEmitter.event;

    @inject(CommandService) protected readonly commands: CommandService;
    @inject(PreferenceService) protected readonly preferenceService: PreferenceService;

    @inject(ContributionProvider) @named(EditorSelectionResolver)
    protected readonly resolverContributions: ContributionProvider<EditorSelectionResolver>;
    protected selectionResolvers: EditorSelectionResolver[] = [];

    @inject(NavigationLocationService)
    protected readonly navigationLocationService: NavigationLocationService;

    @inject(ILogger) @named('editor:EditorManager')
    protected readonly logger: ILogger;

    @postConstruct()
    protected override init(): void {
        super.init();

        this.selectionResolvers = Prioritizeable.prioritizeAllSync(
            this.resolverContributions.getContributions(),
            resolver => resolver.priority ?? 0
        ).map(p => p.value);

        this.shell.onDidChangeActiveWidget(() => this.updateActiveEditor());
        this.shell.onDidChangeCurrentWidget(() => this.updateCurrentEditor());
        this.shell.onDidDoubleClickMainArea(() =>
            this.commands.executeCommand(CommonCommands.NEW_UNTITLED_TEXT_FILE.id)
        );
        this.onCreated(widget => {
            widget.onDidChangeVisibility(() => {
                if (widget.isVisible) {
                    this.addRecentlyVisible(widget);
                }
                this.updateCurrentEditor();
            });

            widget.disposed.connect(() => {
                this.removeRecentlyVisible(widget, true);
                this.updateCurrentEditor();
            });
        });
        for (const widget of this.all) {
            if (widget.isVisible) {
                this.addRecentlyVisible(widget);
            }
        }

        this.updateCurrentEditor();
    }

    /**
     * Registers a dynamic selection resolver.
     * The resolver is added to the sorted list of selection resolvers and can later be disposed to remove it.
     *
     * @param resolver The selection resolver to register.
     * @returns A Disposable that unregisters the resolver when disposed.
     */
    public registerSelectionResolver(resolver: EditorSelectionResolver): Disposable {
        this.selectionResolvers.push(resolver);
        this.selectionResolvers.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
        return {
            dispose: () => {
                const index = this.selectionResolvers.indexOf(resolver);
                if (index !== -1) {
                    this.selectionResolvers.splice(index, 1);
                }
            }
        };
    }

    override getByUri(uri: URI, options?: EditorOpenerOptions): Promise<EditorWidget | undefined> {
        return this.getWidget(uri, options);
    }

    override getOrCreateByUri(uri: URI, options?: EditorOpenerOptions): Promise<EditorWidget> {
        return this.getOrCreateWidget(uri, options);
    }

    createByUri(uri: URI, options?: EditorOpenerOptions): Promise<EditorWidget> {
        return this.getOrCreateByUri(uri, { ...options, counter: this.nextCounter() });
    }

    protected readonly recentlyVisibleEditors: EditorWidget[] = [];

    /**
     * Returns the editors in most-recently-visible order, most recent first.
     */
    getRecentlyVisibleEditors(): readonly EditorWidget[] {
        return this.recentlyVisibleEditors.slice();
    }

    /** @deprecated since 1.72.0. Use {@link recentlyVisibleEditors} instead. */
    protected get recentlyVisibleIds(): string[] {
        return this.recentlyVisibleEditors.map(w => w.id);
    }
    protected get recentlyVisible(): EditorWidget | undefined {
        return this.recentlyVisibleEditors[0];
    }
    protected addRecentlyVisible(widget: EditorWidget): void {
        this.removeRecentlyVisible(widget);
        this.recentlyVisibleEditors.unshift(widget);
    }
    protected removeRecentlyVisible(widget: EditorWidget, disposed = false): void {
        const index = this.recentlyVisibleEditors.indexOf(widget);
        if (index !== -1) {
            this.recentlyVisibleEditors.splice(index, 1);
        }
        if (disposed && this.recentEditorNavigation?.editors.includes(widget)) {
            this.recentEditorNavigation = undefined;
        }
    }

    protected recentEditorNavigation: {
        tabBar: TabBar<Widget>;
        editors: EditorWidget[];
        index: number;
    } | undefined;

    openNextRecentlyUsedEditorInGroup(): Promise<boolean> {
        return this.openRecentlyUsedEditorInGroup(1);
    }

    openPreviousRecentlyUsedEditorInGroup(): Promise<boolean> {
        return this.openRecentlyUsedEditorInGroup(-1);
    }

    canOpenRecentlyUsedEditorInGroup(): boolean {
        const tabBar = this.shell.currentTabBar;
        return !!tabBar && !!this.getCurrentEditor(tabBar) && this.getRecentlyUsedEditors(tabBar).length > 1;
    }

    /**
     * Activate an editor in the current group by its position in the MRU history.
     * The snapshot is reused only while its last target is still current, so ordinary
     * editor activation starts a new navigation path without tracking modifier keys.
     */
    protected async openRecentlyUsedEditorInGroup(direction: 1 | -1): Promise<boolean> {
        const tabBar = this.shell.currentTabBar;
        if (!tabBar) {
            this.recentEditorNavigation = undefined;
            return false;
        }
        const currentEditor = this.getCurrentEditor(tabBar);
        if (!currentEditor) {
            this.recentEditorNavigation = undefined;
            return false;
        }

        let navigation = this.recentEditorNavigation;
        if (!navigation || navigation.tabBar !== tabBar || navigation.editors[navigation.index] !== currentEditor) {
            const editors = this.getRecentlyUsedEditors(tabBar);
            const index = editors.indexOf(currentEditor);
            if (index < 0 || editors.length < 2) {
                this.recentEditorNavigation = undefined;
                return false;
            }
            navigation = { tabBar, editors, index };
        }

        const nextIndex = (navigation.index + direction + navigation.editors.length) % navigation.editors.length;
        const nextEditor = navigation.editors[nextIndex];
        if (!nextEditor || nextEditor.isDisposed || nextEditor === currentEditor) {
            this.recentEditorNavigation = undefined;
            return false;
        }
        navigation.index = nextIndex;
        this.recentEditorNavigation = navigation;
        try {
            const activated = await this.shell.activateWidget(nextEditor.id);
            if (!activated) {
                this.recentEditorNavigation = undefined;
                return false;
            }
            return true;
        } catch (error) {
            this.recentEditorNavigation = undefined;
            throw error;
        }
    }

    protected getCurrentEditor(tabBar: TabBar<Widget>): EditorWidget | undefined {
        const currentOwner = tabBar.currentTitle?.owner ?? this.shell.currentWidget;
        const editor = this.all.find(widget => widget === currentOwner || currentOwner?.contains(widget));
        return editor && !editor.isDisposed && this.shell.getTabBarFor(editor) === tabBar ? editor : undefined;
    }

    /**
     * Returns the editors in a tab bar, ordered by most recently used first.
     * Editors without visibility history are placed at the end.
     */
    getRecentlyUsedEditors(tabBar: TabBar<Widget> | undefined): EditorWidget[] {
        if (!tabBar) {
            return [];
        }
        const recentlyVisible = this.getRecentlyVisibleEditors();
        return this.all
            .filter(widget => !widget.isDisposed && this.shell.getTabBarFor(widget) === tabBar)
            .sort((left, right) => {
                const leftIndex = recentlyVisible.indexOf(left);
                const rightIndex = recentlyVisible.indexOf(right);
                if (leftIndex === -1 && rightIndex === -1) {
                    return 0;
                }
                if (leftIndex === -1) {
                    return 1;
                }
                if (rightIndex === -1) {
                    return -1;
                }
                return leftIndex - rightIndex;
            });
    }

    protected _activeEditor: EditorWidget | undefined;
    /**
     * The active editor.
     * If there is an active editor (one that has focus), active and current are the same.
     */
    get activeEditor(): EditorWidget | undefined {
        return this._activeEditor;
    }
    protected setActiveEditor(active: EditorWidget | undefined): void {
        if (this._activeEditor !== active) {
            this._activeEditor = active;
            this.onActiveEditorChangedEmitter.fire(this._activeEditor);
        }
    }
    protected updateActiveEditor(): void {
        const widget = this.shell.activeWidget;
        if (widget instanceof EditorWidget) {
            this.addRecentlyVisible(widget);
            this.setActiveEditor(widget);
        } else {
            this.setActiveEditor(undefined);
        }
    }

    protected _currentEditor: EditorWidget | undefined;
    /**
     * The most recently activated editor (which might not have the focus anymore, hence it is not active).
     * If no editor has focus, e.g. when a context menu is shown, the active editor is `undefined`, but current might be the editor that was active before the menu popped up.
     */
    get currentEditor(): EditorWidget | undefined {
        return this._currentEditor;
    }
    protected setCurrentEditor(current: EditorWidget | undefined): void {
        if (this._currentEditor !== current) {
            this._currentEditor = current;
            this.onCurrentEditorChangedEmitter.fire(this._currentEditor);
        }
    }
    protected updateCurrentEditor(): void {
        const widget = this.shell.currentWidget;
        if (widget instanceof EditorWidget) {
            this.setCurrentEditor(widget);
        } else if (!this._currentEditor || !this._currentEditor.isVisible || this.currentEditor !== this.recentlyVisible) {
            this.setCurrentEditor(this.recentlyVisible);
        }
    }

    canHandle(uri: URI, options?: WidgetOpenerOptions): number {
        if (DiffUris.isDiffUri(uri)) {
            const [/* left */, right] = DiffUris.decode(uri);
            uri = right;
        }
        if (getDefaultHandler(uri, this.preferenceService) === 'default') {
            return defaultHandlerPriority;
        }
        return 100;
    }

    override async open(uri: URI, options?: EditorOpenerOptions): Promise<EditorWidget> {
        this.navigationLocationService.startNavigation();
        try {
            if (options?.counter === undefined) {
                const insertionOptions = this.shell.getInsertionOptions(options?.widgetOptions ?? this.getDefaultWidgetOptions());
                // Definitely creating a new tabbar - no widget can match.
                if (insertionOptions.addOptions.mode?.startsWith('split')) {
                    return await super.open(uri, { counter: this.nextCounter(), ...options });
                }
                // Check the target tabbar for an existing widget.
                const tabbar = insertionOptions.addOptions.ref && this.shell.getTabBarFor(insertionOptions.addOptions.ref);
                if (tabbar) {
                    // Note: there can be multiple editor widgets with the given URI in the target tabbar
                    // (e.g., a regular editor widget and an editor widget within the 3-way merge editor).
                    // Try to find the most recently visible editor widget with the given URI in the target tabbar.
                    const currentUri = uri.toString();
                    const predicate = (widget: EditorWidget) => widget.editor.uri.toString() === currentUri && tabbar.titles.find(title => title.owner.contains(widget));
                    const existingWidget = this.recentlyVisibleEditors.find(predicate) ?? this.all.find(predicate);
                    if (existingWidget) {
                        const { id } = this.extractIdFromWidget(existingWidget);
                        return await super.open(uri, { counter: id, ...options });
                    }
                }
                // If the user has opted to prefer to open an existing editor even if it's on a different tab, check if we have anything about the URI.
                if (this.preferenceService.get('workbench.editor.revealIfOpen', false)) {
                    const counter = this.getCounterForUri(uri);
                    if (counter !== undefined) {
                        return await super.open(uri, { counter, ...options });
                    }
                }
                // Open a new widget.
                return await super.open(uri, { counter: this.nextCounter(), ...options });
            }

            return await super.open(uri, options);

        } finally {
            this.navigationLocationService.endNavigation();
        }
    }

    /**
     * Opens an editor to the side of the current editor. Defaults to opening to the right.
     * To modify direction, pass options with `{widgetOptions: {mode: ...}}`
     */
    openToSide(uri: URI, options?: EditorOpenerOptions): Promise<EditorWidget> {
        const counter = this.nextCounter();
        const splitOptions: EditorOpenerOptions = { widgetOptions: { mode: 'split-right' }, ...options, counter };
        return this.open(uri, splitOptions);
    }

    protected override async doOpen(widget: EditorWidget, uri: URI, options?: EditorOpenerOptions): Promise<void> {
        await super.doOpen(widget, uri, options);
        await this.revealSelection(widget, uri, options);
    }

    protected async revealSelection(widget: EditorWidget, uri: URI, options?: EditorOpenerOptions): Promise<void> {
        let inputSelection = options?.selection;
        if (!inputSelection) {
            inputSelection = await this.resolveSelection(widget, options ?? {}, uri);
        }
        // this logic could be moved into a 'EditorSelectionResolver'
        if (!inputSelection && uri) {
            // support file:///some/file.js#73,84
            // support file:///some/file.js#L73
            const match = /^L?(\d+)(?:,(\d+))?/.exec(uri.fragment);
            if (match) {
                inputSelection = {
                    start: {
                        line: parseInt(match[1]) - 1,
                        character: match[2] ? parseInt(match[2]) - 1 : 0
                    }
                };
            }
        }
        if (inputSelection) {
            const selection = this.getSelection(widget, inputSelection);
            const editor = widget.editor;
            if (Position.is(selection)) {
                editor.cursor = selection;
                editor.revealPosition(selection, { vertical: options?.revealOption ?? 'center' });
            } else if (Range.is(selection)) {
                editor.cursor = selection.end;
                editor.selection = { ...selection, direction: 'ltr' };
                editor.revealRange(selection, { at: options?.revealOption ?? 'center' });
            }
        }
    }

    protected async resolveSelection(widget: EditorWidget, options: EditorOpenerOptions, uri?: URI): Promise<RecursivePartial<Range> | undefined> {
        if (options.selection) {
            return options.selection;
        }
        for (const resolver of this.selectionResolvers) {
            try {
                const selection = await resolver.resolveSelection(widget, options, uri);
                if (selection) {
                    return selection;
                }
            } catch (error) {
                this.logger.error(error);
            }
        }
        return undefined;
    }

    protected getSelection(widget: EditorWidget, selection: RecursivePartial<Range>): Range | Position | undefined {
        const { start, end } = selection;
        if (Position.is(start)) {
            if (Position.is(end)) {
                return widget.editor.document.toValidRange({ start, end });
            }
            return widget.editor.document.toValidPosition(start);
        }
        const line = start && start.line !== undefined && start.line >= 0 ? start.line : undefined;
        if (line === undefined) {
            return undefined;
        }
        const character = start && start.character !== undefined && start.character >= 0 ? start.character : 0;
        const endLine = end && end.line !== undefined && end.line >= 0 ? end.line : undefined;
        if (endLine === undefined) {
            return { line, character };
        }
        const endCharacter = end && end.character !== undefined && end.character >= 0 ? end.character : 0;
        return {
            start: { line, character },
            end: { line: endLine, character: endCharacter }
        };
    }

    protected extractIdFromWidget(widget: EditorWidget): WidgetId {
        const uri = widget.editor.uri.toString();
        const id = Number(widget.id.slice(widget.id.lastIndexOf(':') + 1));
        return { id, uri };
    }

    protected nextCounter(): number {
        return Math.floor(Math.random() * (Number.MAX_SAFE_INTEGER - 100) + 100);
    }

    protected getCounterForUri(uri: URI): number | undefined {
        const idWithoutCounter = EditorWidgetFactory.createID(uri);
        const counterOfMostRecentlyVisibleEditor = this.recentlyVisibleEditors.find(widget => widget.id.startsWith(idWithoutCounter))?.id.slice(idWithoutCounter.length + 1);
        return counterOfMostRecentlyVisibleEditor === undefined ? undefined : parseInt(counterOfMostRecentlyVisibleEditor);
    }

    protected override createWidgetOptions(uri: URI, options?: EditorOpenerOptions): NavigatableWidgetOptions {
        const navigatableOptions = super.createWidgetOptions(uri, options);
        navigatableOptions.counter = options?.counter ?? this.getCounterForUri(uri) ?? this.nextCounter();
        return navigatableOptions;
    }
}

/**
 * Provides direct access to the underlying text editor.
 */
@injectable()
export abstract class EditorAccess {

    @inject(EditorManager)
    protected readonly editorManager: EditorManager;

    /**
     * The URI of the underlying document from the editor.
     */
    get uri(): string | undefined {
        const editor = this.editor;
        if (editor) {
            return editor.uri.toString();
        }
        return undefined;
    }

    /**
     * The selection location from the text editor.
     */
    get selection(): Location | undefined {
        const editor = this.editor;
        if (editor) {
            const uri = editor.uri.toString();
            const range = editor.selection;
            return {
                range,
                uri
            };
        }
        return undefined;
    }

    /**
     * The unique identifier of the language the current editor belongs to.
     */
    get languageId(): string | undefined {
        const editor = this.editor;
        if (editor) {
            return editor.document.languageId;
        }
        return undefined;
    }

    /**
     * The text editor.
     */
    get editor(): TextEditor | undefined {
        const editorWidget = this.editorWidget();
        if (editorWidget) {
            return editorWidget.editor;
        }
        return undefined;
    }

    /**
     * The editor widget, or `undefined` if not applicable.
     */
    protected abstract editorWidget(): EditorWidget | undefined;

}

/**
 * Provides direct access to the currently active text editor.
 */
@injectable()
export class CurrentEditorAccess extends EditorAccess {

    protected editorWidget(): EditorWidget | undefined {
        return this.editorManager.currentEditor;
    }

}

/**
 * Provides access to the active text editor.
 */
@injectable()
export class ActiveEditorAccess extends EditorAccess {

    protected editorWidget(): EditorWidget | undefined {
        return this.editorManager.activeEditor;
    }

}

export namespace EditorAccess {
    export const CURRENT = 'current-editor-access';
    export const ACTIVE = 'active-editor-access';
}
