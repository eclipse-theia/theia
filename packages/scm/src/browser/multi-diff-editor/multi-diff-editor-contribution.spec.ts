// *****************************************************************************
// Copyright (C) 2026 Yash Kakade and others.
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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import * as sinon from 'sinon';
import { Command, CommandHandler, CommandRegistry, Emitter, Event, URI } from '@theia/core';
import { ApplicationShell, Keybinding, KeybindingRegistry, LabelProvider, Widget, WidgetManager } from '@theia/core/lib/browser';
import { ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { TabBarToolbarAction, TabBarToolbarRegistry } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { EditorCommands } from '@theia/editor/lib/browser';
import { Container } from '@theia/core/shared/inversify';
import { Emitter as MonacoEmitter } from '@theia/monaco-editor-core/esm/vs/base/common/event.js';
import { observableValue, transaction } from '@theia/monaco-editor-core/esm/vs/base/common/observable.js';
import { DocumentDiffItemViewModel, MultiDiffEditorViewModel } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/multiDiffEditor/multiDiffEditorViewModel.js';
import { MultiDiffEditorWidget } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/multiDiffEditor/multiDiffEditorWidget.js';
import { MultiDiffEditor, MultiDiffEditorData } from './multi-diff-editor.js';
import { MULTI_DIFF_EDITOR_FOCUS, MultiDiffEditorCommands, MultiDiffEditorContribution } from './multi-diff-editor-contribution.js';

disableJSDOM();

describe('MultiDiffEditorContribution', () => {

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    const resource = { originalUri: new URI('file:///workspace/a.ts'), modifiedUri: new URI('file:///workspace/b.ts') };
    const labelProvider = {
        getIcon: () => 'codicon codicon-file',
        getName: (uri: URI) => uri.path.base,
        getLongName: (uri: URI) => uri.path.toString()
    } as unknown as LabelProvider;

    interface Setup {
        contribution: MultiDiffEditorContribution;
        shell: { currentWidget?: Widget; activeWidget?: Widget };
        activeWidgetChanged: Emitter<void>;
        widgetCreated: Emitter<{ widget: Widget }>;
        focusKey: { set: sinon.SinonSpy };
        handlers: Map<string, CommandHandler>;
    }

    function setup(): Setup {
        const activeWidgetChanged = new Emitter<void>();
        const widgetCreated = new Emitter<{ widget: Widget }>();
        const shell: Setup['shell'] & { onDidChangeActiveWidget: Event<void> } = { onDidChangeActiveWidget: activeWidgetChanged.event };
        const focusKey = { set: sinon.spy() };
        const createKey = sinon.stub().returns(focusKey);
        const container = new Container();
        container.bind(ApplicationShell).toConstantValue(shell as unknown as ApplicationShell);
        container.bind(WidgetManager).toConstantValue({ onDidCreateWidget: widgetCreated.event } as unknown as WidgetManager);
        container.bind(ContextKeyService).toConstantValue({ createKey } as unknown as ContextKeyService);
        container.bind(MultiDiffEditorContribution).toSelf();
        const contribution = container.get(MultiDiffEditorContribution);
        expect(createKey.calledOnceWith(MULTI_DIFF_EDITOR_FOCUS, false)).to.be.true;
        const handlers = new Map<string, CommandHandler>();
        contribution.registerCommands({
            registerCommand: (command: Command, handler: CommandHandler) => handlers.set(command.id, handler),
            registerHandler: (id: string, handler: CommandHandler) => handlers.set(id, handler)
        } as unknown as CommandRegistry);
        return { contribution, shell, activeWidgetChanged, widgetCreated, focusKey, handlers };
    }

    function createEditor(count: number): { editor: MultiDiffEditor; setActiveIndex: (index: number) => void } {
        const itemsObs = observableValue<readonly DocumentDiffItemViewModel[]>('items', Array.from({ length: count }, () => ({
            originalUri: resource.originalUri,
            modifiedUri: resource.modifiedUri,
            collapsed: observableValue('collapsed', false),
            dispose: sinon.stub()
        } as unknown as DocumentDiffItemViewModel)));
        const activeObs = observableValue<DocumentDiffItemViewModel | undefined>('activeDiffItem', undefined);
        const mockViewModel = {
            items: itemsObs,
            activeDiffItem: activeObs,
            isLoading: observableValue('isLoading', false),
            collapseAll: () => transaction(tx => {
                for (const item of itemsObs.get()) {
                    item.collapsed.set(true, tx);
                }
            }),
            expandAll: () => transaction(tx => {
                for (const item of itemsObs.get()) {
                    item.collapsed.set(false, tx);
                }
            }),
            dispose: sinon.stub()
        } as unknown as MultiDiffEditorViewModel;
        const mockWidget = {
            createViewModel: sinon.stub().returns(mockViewModel),
            setViewModel: sinon.stub(),
            layout: sinon.stub(),
            reveal: sinon.stub(),
            goToNextChange: sinon.stub(),
            goToPreviousChange: sinon.stub(),
            getActiveControl: sinon.stub().returns(undefined),
            onDidChangeActiveControl: new MonacoEmitter<void>().event,
            dispose: sinon.stub()
        } as unknown as MultiDiffEditorWidget;

        class TestMultiDiffEditor extends MultiDiffEditor {
            protected override createMultiDiffEditorWidget(): MultiDiffEditorWidget {
                return mockWidget;
            }
        }

        const container = new Container();
        container.bind(LabelProvider).toConstantValue(labelProvider);
        container.bind(ApplicationShell).toConstantValue({
            widgets: [],
            onDidAddWidget: () => ({ dispose: () => { } }),
            onDidRemoveWidget: () => ({ dispose: () => { } })
        } as unknown as ApplicationShell);
        container.bind(MultiDiffEditorData).toConstantValue({ title: 'Changes', resources: Array(count).fill(resource) });
        container.bind(TestMultiDiffEditor).toSelf();
        const editor = container.get(TestMultiDiffEditor);
        editor.setModel({ documents: { value: [], onDidChange: new MonacoEmitter<void>().event } });
        return {
            editor,
            setActiveIndex: (index: number) => activeObs.set(itemsObs.get()[index], undefined)
        };
    }

    it('should act on the toolbar widget, or on the multi-diff editor that contains the current widget', () => {
        const { shell, handlers } = setup();
        const { editor, setActiveIndex } = createEditor(2);
        const handler = (command: Command) => handlers.get(command.id)!;
        try {
            expect(handler(MultiDiffEditorCommands.GO_TO_NEXT_FILE).isVisible!()).to.be.false;
            shell.currentWidget = editor;
            expect(handler(MultiDiffEditorCommands.GO_TO_NEXT_FILE).isEnabled!()).to.be.true;
            expect(handler(MultiDiffEditorCommands.GO_TO_PREVIOUS_FILE).isEnabled!()).to.be.false;
            expect(handler(MultiDiffEditorCommands.GO_TO_PREVIOUS_CHANGE).isEnabled!()).to.be.false;
            expect(handler(MultiDiffEditorCommands.GO_TO_NEXT_CHANGE).isEnabled!()).to.be.true;
            // A toolbar passes its own widget, which wins over the current widget.
            expect(handler(MultiDiffEditorCommands.GO_TO_NEXT_FILE).isVisible!(new Widget())).to.be.false;
            expect(handler(MultiDiffEditorCommands.GO_TO_NEXT_FILE).isVisible!(editor)).to.be.true;

            const goToNextEntry = sinon.spy(editor, 'goToNextEntry');
            handler(MultiDiffEditorCommands.GO_TO_NEXT_FILE).execute(editor);
            expect(goToNextEntry.calledOnce).to.be.true;
            const goToPreviousEntry = sinon.spy(editor, 'goToPreviousEntry');
            setActiveIndex(1);
            expect(handler(MultiDiffEditorCommands.GO_TO_PREVIOUS_FILE).isEnabled!(editor)).to.be.true;
            handler(MultiDiffEditorCommands.GO_TO_PREVIOUS_FILE).execute();
            expect(goToPreviousEntry.calledOnce).to.be.true;
        } finally {
            editor.dispose();
        }
    });

    it('should show either collapse all or expand all, and disable both without entries', () => {
        const { handlers } = setup();
        const { editor } = createEditor(2);
        const { editor: empty } = createEditor(0);
        const collapseAll = handlers.get(MultiDiffEditorCommands.COLLAPSE_ALL.id)!;
        const expandAll = handlers.get(MultiDiffEditorCommands.EXPAND_ALL.id)!;
        try {
            expect(collapseAll.isVisible!(editor)).to.be.true;
            expect(expandAll.isVisible!(editor)).to.be.false;
            collapseAll.execute(editor);
            expect(editor.areAllEntriesCollapsed()).to.be.true;
            expect(collapseAll.isVisible!(editor)).to.be.false;
            expect(expandAll.isVisible!(editor)).to.be.true;
            expandAll.execute(editor);
            expect(editor.areAllEntriesCollapsed()).to.be.false;
            expect(collapseAll.isEnabled!(empty)).to.be.false;
            expect(expandAll.isEnabled!(empty)).to.be.false;
        } finally {
            editor.dispose();
            empty.dispose();
        }
    });

    it('should track the focus in multi-diff editors and refresh the toolbar when their navigation state changes', () => {
        const { contribution, shell, activeWidgetChanged, widgetCreated, focusKey } = setup();
        const { editor } = createEditor(1);
        const items: TabBarToolbarAction[] = [];
        contribution.registerToolbarItems({ registerItem: (item: TabBarToolbarAction) => items.push(item) } as unknown as TabBarToolbarRegistry);
        const toolbarChanged = sinon.spy();
        items[0].onDidChange!(toolbarChanged);
        try {
            expect(items.map(item => item.id)).to.deep.equal([
                MultiDiffEditorCommands.GO_TO_PREVIOUS_FILE.id,
                MultiDiffEditorCommands.GO_TO_NEXT_FILE.id,
                MultiDiffEditorCommands.GO_TO_PREVIOUS_CHANGE.id,
                MultiDiffEditorCommands.GO_TO_NEXT_CHANGE.id,
                MultiDiffEditorCommands.COLLAPSE_ALL.id,
                MultiDiffEditorCommands.EXPAND_ALL.id
            ]);
            shell.activeWidget = editor;
            activeWidgetChanged.fire();
            expect(focusKey.set.lastCall.args[0]).to.be.true;
            shell.currentWidget = editor;
            shell.activeWidget = undefined;
            activeWidgetChanged.fire();
            expect(focusKey.set.lastCall.args[0]).to.be.false;

            widgetCreated.fire({ widget: editor });
            editor.collapseAll();
            expect(toolbarChanged.called).to.be.true;
        } finally {
            editor.dispose();
        }
    });

    it('should bind change navigation to Alt+F5 and Shift+Alt+F5 in multi-diff editors', () => {
        const { contribution } = setup();
        const bindings: Keybinding[] = [];
        contribution.registerKeybindings({ registerKeybinding: (binding: Keybinding) => bindings.push(binding) } as unknown as KeybindingRegistry);
        expect(bindings).to.deep.equal([
            { command: MultiDiffEditorCommands.GO_TO_NEXT_CHANGE.id, keybinding: 'alt+f5', when: MULTI_DIFF_EDITOR_FOCUS },
            { command: MultiDiffEditorCommands.GO_TO_PREVIOUS_CHANGE.id, keybinding: 'shift+alt+f5', when: MULTI_DIFF_EDITOR_FOCUS }
        ]);
    });

    it('should resolve getActiveEditor via currentWidget fallback and handle revert commands on the active multi-diff editor', async () => {
        const { contribution, shell, handlers } = setup();
        const { editor } = createEditor(1);
        const fakeCodeEditor = { getId: () => 'card-editor' };
        sinon.stub(editor, 'getActiveModifiedEditor').returns(fakeCodeEditor);

        // When activeWidget is undefined (e.g. Command Palette open), currentWidget still identifies the multi-diff editor
        shell.activeWidget = undefined;
        shell.currentWidget = editor;
        expect(contribution.getActiveEditor()).to.equal(fakeCodeEditor);

        // When activeWidget is an unrelated sidebar widget, do not hijack its active editor
        shell.activeWidget = new Widget();
        expect(contribution.getActiveEditor()).to.be.undefined;

        const revertStub = sinon.stub(editor.saveable, 'revert').resolves();
        const closeWidgetStub = sinon.stub().resolves(editor);
        (shell as unknown as { closeWidget: unknown }).closeWidget = closeWidgetStub;

        const revertHandler = handlers.get(EditorCommands.REVERT_EDITOR.id)!;
        expect(revertHandler.isEnabled!()).to.be.true;
        await revertHandler.execute();
        expect(revertStub.calledOnce).to.be.true;

        const revertAndCloseHandler = handlers.get(EditorCommands.REVERT_AND_CLOSE.id)!;
        await revertAndCloseHandler.execute();
        expect(revertStub.calledTwice).to.be.true;
        expect(closeWidgetStub.calledOnceWith(editor.id, { save: false })).to.be.true;

        editor.dispose();
    });
});
