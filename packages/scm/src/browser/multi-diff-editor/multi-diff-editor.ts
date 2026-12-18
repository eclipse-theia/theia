// *****************************************************************************
// Copyright (C) 2026 EclipseSource and others.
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

import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { Disposable, DisposableCollection, Emitter, Event, nls, URI } from '@theia/core';
import {
    ApplicationShell, BaseWidget, codicon, CompositeSaveable, LabelProvider, LabelProviderContribution, Message,
    Navigatable, NavigatableWidgetOpenHandler, Saveable, SaveableSource, StatefulWidget, Widget, WidgetOpenerOptions
} from '@theia/core/lib/browser';
import { Dimension } from '@theia/monaco-editor-core/esm/vs/base/browser/dom.js';
import { StandaloneServices } from '@theia/monaco-editor-core/esm/vs/editor/standalone/browser/standaloneServices.js';
import { IInstantiationService } from '@theia/monaco-editor-core/esm/vs/platform/instantiation/common/instantiation.js';
import { IMultiDiffEditorModel } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/multiDiffEditor/model.js';
import { DocumentDiffItemViewModel, MultiDiffEditorViewModel } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/multiDiffEditor/multiDiffEditorViewModel.js';
import { MultiDiffEditorWidget } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/multiDiffEditor/multiDiffEditorWidget.js';
import {
    IResourceLabel,
    IResourceLabelOptions,
    IWorkbenchUIElementFactory
} from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/multiDiffEditor/workbenchUIElementFactory.js';
import { autorun } from '@theia/monaco-editor-core/esm/vs/base/common/observable.js';
import { MultiDiffEditorUri, MultiDiffEditorResourcePair, MultiDiffEditorUriData } from './multi-diff-editor-uri.js';

export { MultiDiffEditorUri, MultiDiffEditorResourcePair, MultiDiffEditorUriData };

export interface MultiDiffEditorOpenerOptions extends WidgetOpenerOptions {
    reveal?: URI;
}

export const MultiDiffEditorData = Symbol('MultiDiffEditorData');

class TheiaResourceLabel implements IResourceLabel {
    constructor(
        protected readonly element: HTMLElement,
        protected readonly labelProvider: LabelProvider
    ) {
        this.element.classList.add('multi-diff-resource-label');
    }

    setUri(uri: { toString(): string } | undefined, options?: IResourceLabelOptions): void {
        this.element.replaceChildren();
        if (!uri) {
            return;
        }
        const theiaUri = new URI(uri.toString());

        const icon = document.createElement('span');
        icon.className = `${this.labelProvider.getIcon(theiaUri)} file-icon multi-diff-entry-icon`;
        this.element.appendChild(icon);

        const label = document.createElement('span');
        label.classList.add('multi-diff-entry-label');
        if (options?.strikethrough) {
            label.classList.add('strikethrough');
        }
        label.textContent = this.labelProvider.getName(theiaUri);
        this.element.appendChild(label);

        const description = document.createElement('span');
        description.classList.add('multi-diff-entry-description');
        description.textContent = this.labelProvider.getLongName(theiaUri);
        this.element.appendChild(description);
    }

    dispose(): void {
        this.element.replaceChildren();
    }
}

@injectable()
export class MultiDiffEditor extends BaseWidget implements Navigatable, StatefulWidget, SaveableSource {

    @inject(MultiDiffEditorData)
    protected readonly data: MultiDiffEditorUriData;

    @inject(LabelProvider)
    protected readonly labelProvider: LabelProvider;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    protected encodedUri: URI;
    private widget: MultiDiffEditorWidget;
    private viewModel: MultiDiffEditorViewModel | undefined;
    protected readonly viewModelDisposables = new DisposableCollection();
    protected readonly compositeSaveable = new CompositeSaveable();
    protected readonly onDirtyChangedEmitter = new Emitter<void>();
    protected readonly removedWidgets = new Set<Widget>();
    protected lastDirty = false;
    protected readonly multiDiffSaveable: Saveable = this.createMultiDiffSaveable();
    protected pendingReveal: URI | undefined;

    protected readonly onDidChangeNavigationStateEmitter = new Emitter<void>();
    readonly onDidChangeNavigationState: Event<void> = this.onDidChangeNavigationStateEmitter.event;

    @postConstruct()
    protected init(): void {
        this.encodedUri = MultiDiffEditorUri.encode(this.data);
        this.id = `multi-diff-editor:${this.encodedUri.toString()}`;
        this.title.label = this.data.title;
        this.title.caption = this.data.title;
        this.title.iconClass = codicon('diff-multiple');
        this.title.closable = true;
        this.addClass('theia-multi-diff-editor');

        this.widget = this.createMultiDiffEditorWidget() as MultiDiffEditorWidget;
        this.toDispose.push(this.widget);
        this.toDispose.push(this.compositeSaveable);
        this.toDispose.push(this.onDirtyChangedEmitter);
        this.toDispose.push(this.shell.onDidAddWidget(added => {
            this.removedWidgets.delete(added);
            this.updateDirtyState();
        }));
        this.toDispose.push(this.shell.onDidRemoveWidget(removed => {
            this.removedWidgets.add(removed);
            this.updateDirtyState();
        }));
        this.toDispose.push(Disposable.create(() => this.removedWidgets.clear()));
        this.toDispose.push(Disposable.create(() => {
            this.widget.setViewModel(undefined);
            this.viewModel = undefined;
            this.viewModelDisposables.dispose();
        }));
        this.toDispose.push(this.onDidChangeNavigationStateEmitter);

        const activeControlDisposables = new DisposableCollection();
        this.toDispose.push(activeControlDisposables);
        this.toDispose.push(this.widget.onDidChangeActiveControl(() => {
            activeControlDisposables.dispose();
            const diffEditor = this.widget.getActiveControl();
            if (diffEditor) {
                const cursorListener = diffEditor.getModifiedEditor().onDidChangeCursorPosition(() => {
                    this.onDidChangeNavigationStateEmitter.fire();
                });
                const diffListener = diffEditor.onDidUpdateDiff(() => {
                    this.onDidChangeNavigationStateEmitter.fire();
                });
                activeControlDisposables.push(Disposable.create(() => {
                    cursorListener.dispose();
                    diffListener.dispose();
                }));
            }
            this.onDidChangeNavigationStateEmitter.fire();
        }));
    }

    protected createMultiDiffEditorWidget(): unknown {
        const uiElementFactory: IWorkbenchUIElementFactory = {
            createResourceLabel: element => new TheiaResourceLabel(element, this.labelProvider)
        };
        const instantiationService = StandaloneServices.get(IInstantiationService);
        return new MultiDiffEditorWidget(this.node, uiElementFactory, { variant: 'cards' }, instantiationService);
    }

    private createMultiDiffSaveable(): Saveable {
        const self = this;
        return {
            get dirty(): boolean {
                return self.computeDirty();
            },
            get onDirtyChanged(): Event<void> {
                return self.onDirtyChangedEmitter.event;
            },
            get onContentChanged(): Event<void> {
                return self.compositeSaveable.onContentChanged;
            },
            save: async options => {
                await Promise.all(self.getOwnedSaveables()
                    .filter(s => s.dirty)
                    .map(s => s.save(options)));
            },
            revert: async options => {
                await Promise.all(self.compositeSaveable.saveables
                    .filter(s => s.dirty && !self.isSharedSaveable(s))
                    .map(s => s.revert?.(options)));
            }
        };
    }

    protected computeDirty(): boolean {
        return this.getOwnedSaveables().some(s => s.dirty);
    }

    protected getOwnedSaveables(): readonly Saveable[] {
        return this.compositeSaveable.saveables.filter(s => !this.hasDirectOwner(s));
    }

    protected updateDirtyState(): void {
        if (this.removedWidgets.size > 0) {
            const currentWidgets = new Set(this.shell.widgets);
            for (const widget of this.removedWidgets) {
                if (!currentWidgets.has(widget)) {
                    this.removedWidgets.delete(widget);
                }
            }
        }
        const dirty = this.computeDirty();
        if (dirty !== this.lastDirty) {
            this.lastDirty = dirty;
            this.onDirtyChangedEmitter.fire();
        }
    }

    hasSaveable(saveable: Saveable): boolean {
        return this.compositeSaveable.saveables.includes(saveable);
    }

    getSaveables(): readonly Saveable[] {
        return this.getOwnedSaveables();
    }

    protected hasDirectOwner(saveable: Saveable): boolean {
        return this.shell.widgets.some(w => w !== this && !this.removedWidgets.has(w) && Saveable.get(w) === saveable);
    }

    protected isSharedSaveable(saveable: Saveable): boolean {
        return this.shell.widgets.some(w => w !== this && Saveable.holdsSaveable(w, saveable));
    }

    get saveable(): Saveable {
        return this.multiDiffSaveable;
    }

    getActiveModifiedEditor(): unknown {
        return this.widget.getActiveControl()?.getModifiedEditor();
    }

    addSaveable(saveable: Saveable): void {
        if (!Saveable.is(saveable) || this.hasSaveable(saveable)) {
            return;
        }
        this.compositeSaveable.add(saveable);
        this.toDispose.push(saveable.onDirtyChanged(() => this.updateDirtyState()));
        this.updateDirtyState();
    }

    setModel(model: unknown, modelDisposable?: Disposable): void {
        const typedModel = model as IMultiDiffEditorModel;
        this.widget.setViewModel(undefined);
        this.viewModel = undefined;
        this.viewModelDisposables.dispose();
        if (modelDisposable) {
            this.viewModelDisposables.push(modelDisposable);
        }
        const vm = this.widget.createViewModel(typedModel);
        this.viewModel = vm;
        this.widget.setViewModel(vm);
        this.viewModelDisposables.push(vm);

        const itemDisposables = new Map<DocumentDiffItemViewModel, Disposable>();
        this.viewModelDisposables.push(Disposable.create(() => {
            for (const disposable of itemDisposables.values()) {
                disposable.dispose();
            }
            itemDisposables.clear();
        }));

        const itemsAutorun = autorun(reader => {
            const items = vm.items.read(reader);
            const currentSet = new Set(items);
            for (const [existing, disposable] of itemDisposables) {
                if (!currentSet.has(existing)) {
                    disposable.dispose();
                    itemDisposables.delete(existing);
                }
            }
            for (const item of items) {
                if (!itemDisposables.has(item)) {
                    const collapsedAutorun = autorun(innerReader => {
                        item.collapsed.read(innerReader);
                        this.onDidChangeNavigationStateEmitter.fire();
                    });
                    itemDisposables.set(item, Disposable.create(() => collapsedAutorun.dispose()));
                }
            }
            if (this.pendingReveal && this.tryRevealResource(this.pendingReveal)) {
                this.pendingReveal = undefined;
            }
            this.onDidChangeNavigationStateEmitter.fire();
        });
        this.viewModelDisposables.push(Disposable.create(() => itemsAutorun.dispose()));
    }

    get entryCount(): number {
        return this.viewModel?.items.get().length ?? 0;
    }

    private get items(): readonly DocumentDiffItemViewModel[] {
        return this.viewModel?.items.get() ?? [];
    }

    revealResource(resource: URI): void {
        if (!this.tryRevealResource(resource)) {
            this.pendingReveal = resource;
        }
    }

    protected tryRevealResource(resource: URI): boolean {
        const items = this.items;
        const target = resource.toString();
        const item = items.find(candidate =>
            candidate.modifiedUri?.toString() === target || candidate.originalUri?.toString() === target
        );
        if (item) {
            this.revealItem(item);
            return true;
        }
        return false;
    }

    hasPreviousEntry(): boolean {
        return this.getActiveEntryIndex() > 0;
    }

    hasNextEntry(): boolean {
        const items = this.items;
        return items.length > 0 && this.getActiveEntryIndex() < items.length - 1;
    }

    goToPreviousEntry(): void {
        const index = this.getActiveEntryIndex();
        if (index > 0) {
            this.revealItem(this.items[index - 1]);
        }
    }

    goToNextEntry(): void {
        const items = this.items;
        if (items.length === 0) {
            return;
        }
        const index = this.getActiveEntryIndex();
        const targetIndex = index < 0 ? 0 : Math.min(index + 1, items.length - 1);
        if (targetIndex !== index) {
            this.revealItem(items[targetIndex]);
        }
    }

    hasPreviousChange(): boolean {
        const index = this.getActiveEntryIndex();
        if (index < 0) {
            return false;
        }
        const activeControl = this.widget.getActiveControl();
        const changes = activeControl?.getDiffComputationResult()?.changes2;
        if (changes) {
            const line = activeControl?.getModifiedEditor().getPosition()?.lineNumber ?? 1;
            if (changes.some(c => c.modified.endLineNumberExclusive <= line)) {
                return true;
            }
        }
        return index > 0;
    }

    hasNextChange(): boolean {
        const items = this.items;
        if (items.length === 0) {
            return false;
        }
        const index = this.getActiveEntryIndex();
        if (index < 0) {
            return true;
        }
        const activeControl = this.widget.getActiveControl();
        const changes = activeControl?.getDiffComputationResult()?.changes2;
        if (changes) {
            const line = activeControl?.getModifiedEditor().getPosition()?.lineNumber ?? 1;
            if (changes.some(c => c.modified.startLineNumber > line)) {
                return true;
            }
        }
        return index < items.length - 1;
    }

    goToPreviousChange(): void {
        this.widget.goToPreviousChange();
        this.onDidChangeNavigationStateEmitter.fire();
    }

    goToNextChange(): void {
        this.widget.goToNextChange();
        this.onDidChangeNavigationStateEmitter.fire();
    }

    areAllEntriesCollapsed(): boolean {
        const items = this.items;
        return items.length > 0 && items.every(item => item.collapsed.get());
    }

    collapseAll(): void {
        this.viewModel?.collapseAll();
        this.onDidChangeNavigationStateEmitter.fire();
    }

    expandAll(): void {
        this.viewModel?.expandAll();
        this.onDidChangeNavigationStateEmitter.fire();
    }

    protected getActiveEntryIndex(): number {
        const items = this.items;
        const active = this.viewModel?.activeDiffItem.get();
        return active ? items.indexOf(active) : -1;
    }

    protected revealItem(item: DocumentDiffItemViewModel): void {
        item.collapsed.set(false, undefined);
        this.widget.reveal({ original: item.originalUri, modified: item.modifiedUri });
        this.onDidChangeNavigationStateEmitter.fire();
    }

    protected layoutWidget(width?: number, height?: number): void {
        const w = width !== undefined && width >= 0 ? width : this.node.clientWidth;
        const h = height !== undefined && height >= 0 ? height : this.node.clientHeight;
        if (w > 0 && h > 0) {
            this.widget.layout(new Dimension(w, h));
        }
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        const activeControl = this.widget.getActiveControl();
        if (activeControl) {
            activeControl.focus();
        } else {
            this.node.tabIndex = -1;
            this.node.focus({ preventScroll: true });
        }
    }

    protected override onResize(msg: Widget.ResizeMessage): void {
        super.onResize(msg);
        this.layoutWidget(msg.width, msg.height);
    }

    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        this.layoutWidget();
    }

    storeState(): undefined {
        // Resource providers may not be registered yet when the layout is restored.
        return undefined;
    }

    restoreState(_state: object): void { }

    getResourceUri(): URI | undefined {
        return this.encodedUri;
    }

    createMoveToUri(_resourceUri: URI): URI | undefined {
        // Multi-diff editors represent a collection of resources, so they cannot be moved to a single resource.
        return undefined;
    }
}

@injectable()
export class MultiDiffEditorLabelProvider implements LabelProviderContribution {

    canHandle(element: object): number {
        return element instanceof URI && MultiDiffEditorUri.isMultiDiffEditorUri(element) ? 20 : 0;
    }

    getName(uri: URI): string {
        return MultiDiffEditorUri.decode(uri).title;
    }

    getLongName(uri: URI): string {
        return this.getName(uri);
    }

    getIcon(): string {
        return codicon('diff-multiple');
    }
}

@injectable()
export class MultiDiffEditorOpenHandler extends NavigatableWidgetOpenHandler<MultiDiffEditor> {

    static readonly ID = 'multi-diff-editor-opener';

    readonly id = MultiDiffEditorOpenHandler.ID;

    readonly label = nls.localizeByDefault('Multi Diff Editor');

    override canHandle(uri: URI, _options?: MultiDiffEditorOpenerOptions): number {
        return MultiDiffEditorUri.isMultiDiffEditorUri(uri) ? 1000 : 0;
    }

    override async open(uri: URI, options?: MultiDiffEditorOpenerOptions): Promise<MultiDiffEditor> {
        const widget = await super.open(uri, options);
        if (options?.reveal) {
            widget.revealResource(options.reveal);
        }
        return widget;
    }
}
