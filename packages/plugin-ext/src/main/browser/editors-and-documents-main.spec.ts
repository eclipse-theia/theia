// *****************************************************************************
// Copyright (C) 2026 JuliaHub, Inc. and others.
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

import { expect } from 'chai';
import { CancellationToken, Emitter, Event, URI } from '@theia/core';
import { Listener, ListenerList } from '@theia/core/lib/common/listener';
import { BaseWidget, Navigatable, Saveable, SaveableSource, Widget } from '@theia/core/lib/browser';
import { SaveableService } from '@theia/core/lib/browser/saveable-service';
import { EditorManager, EditorWidget } from '@theia/editor/lib/browser';
import { EncodingRegistry } from '@theia/core/lib/browser/encoding-registry';
import { NotebookCellEditorService, NotebookEditorWidgetService } from '@theia/notebook/lib/browser';
import * as monaco from '@theia/monaco-editor-core';
import { MonacoEditorModel, WillSaveMonacoModelEvent } from '@theia/monaco/lib/browser/monaco-editor-model';
import { MonacoTextModelService } from '@theia/monaco/lib/browser/monaco-text-model-service';
import { MonacoWorkspace } from '@theia/monaco/lib/browser/monaco-workspace';
import { interfaces } from '@theia/core/shared/inversify';
import { URI as CodeURI } from '@theia/core/shared/vscode-uri';
import { EditorsAndDocumentsMain } from './editors-and-documents-main.js';
import { DocumentsMainImpl } from './documents-main.js';
import type { NotebookDocumentsMainImpl } from './notebooks/notebook-documents-main.js';
import { EditorModelService } from './text-editor-model-service.js';
import { TabsMainImpl } from './tabs/tabs-main.js';
import { RPCProtocol } from '../../common/rpc-protocol.js';
import { EditorsAndDocumentsDelta } from '../../common/plugin-api-rpc.js';
import { EditorsAndDocumentsExtImpl } from '../../plugin/editors-and-documents.js';

disableJSDOM();

class TestSaveable implements Saveable {
    dirty = true;
    readonly onDirtyChanged = new Emitter<void>().event;
    readonly onContentChanged = new Emitter<void>().event;
    saveCount = 0;

    async save(): Promise<void> {
        this.saveCount++;
        this.dirty = false;
    }
}

/** Navigatable to the resource, but with nothing to save. */
class TestNavigatableWidget extends BaseWidget implements Navigatable {
    constructor(private readonly uri: URI) {
        super();
    }

    getResourceUri(): URI {
        return this.uri;
    }

    createMoveToUri(): URI {
        return this.uri;
    }
}

/** Stands in for a `CustomEditorWidget`: saveable and navigatable, but not an `EditorWidget`. */
class TestSaveableWidget extends TestNavigatableWidget implements SaveableSource {
    readonly saveable = new TestSaveable();
}

function createEditorsAndDocumentsMain(
    editor: EditorWidget | undefined,
    widgets: Widget[]
): EditorsAndDocumentsMain {
    // Bypass the constructor's RPC/container wiring: `save` and `saveAs` only touch the
    // editor manager, the shell and the saveable service.
    const main = Object.create(EditorsAndDocumentsMain.prototype) as EditorsAndDocumentsMain;
    const fields = main as unknown as Record<string, unknown>;
    fields.editorManager = { getByUri: async () => editor } as unknown as EditorManager;
    fields.shell = { widgets };
    fields.saveResourceService = new SaveableService();
    return main;
}

describe('EditorsAndDocumentsMain#save', () => {

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    const uri = new URI('custom-editor:/some/resource?viewType=test');

    it('saves a saveable widget that the editor manager does not know', async () => {
        const widget = new TestSaveableWidget(uri);
        const main = createEditorsAndDocumentsMain(undefined, [widget]);

        const saved = await main.save(uri);

        expect(widget.saveable.saveCount).to.equal(1);
        expect(saved?.toString()).to.equal(uri.toString());
    });

    it('prefers the text editor when the editor manager has one', async () => {
        const editor = new TestSaveableWidget(uri);
        const custom = new TestSaveableWidget(uri);
        const main = createEditorsAndDocumentsMain(editor as unknown as EditorWidget, [custom]);

        await main.save(uri);

        expect(editor.saveable.saveCount).to.equal(1);
        expect(custom.saveable.saveCount).to.equal(0);
    });

    it('leaves widgets bound to another resource alone', async () => {
        const other = new TestSaveableWidget(new URI('custom-editor:/other/resource'));
        const main = createEditorsAndDocumentsMain(undefined, [other]);

        const saved = await main.save(uri);

        expect(other.saveable.saveCount).to.equal(0);
        expect(saved).to.be.undefined;
    });

    it('ignores a widget that is navigatable to the resource but not saveable', async () => {
        const main = createEditorsAndDocumentsMain(undefined, [new TestNavigatableWidget(uri)]);

        expect(await main.save(uri)).to.be.undefined;
    });

    it('resolves saveAs through the same fallback', async () => {
        const widget = new TestSaveableWidget(uri);
        const main = createEditorsAndDocumentsMain(undefined, [widget]);
        const saveAsTargets: Widget[] = [];
        // `SaveableService.canSaveAs` is unconditionally false on the base class, so the
        // service is stubbed to reach the `saveAs` branch at all.
        (main as unknown as Record<string, unknown>).saveResourceService = {
            canSaveAs: (candidate: Widget) => candidate === widget,
            saveAs: async (target: Widget) => { saveAsTargets.push(target); return uri; }
        };

        const saved = await main.saveAs(uri);

        expect(saveAsTargets).to.deep.equal([widget]);
        expect(saved?.toString()).to.equal(uri.toString());
    });
});

function createModel(uri: CodeURI, content: string): MonacoEditorModel {
    const event = new Emitter<never>().event;
    return {
        textEditorModel: {
            uri,
            getVersionId: () => 1,
            getLinesContent: () => [content],
            getEOL: () => '\n',
            onDidChangeLanguage: event
        },
        getLanguageId: () => 'json',
        languageId: 'json',
        dirty: false,
        getEncoding: () => 'utf8',
        onDidSaveModel: event,
        onModelWillSaveModel: event,
        onDirtyChanged: event,
        onDidChangeEncoding: event
    } as unknown as MonacoEditorModel;
}

interface SaveParticipantFixture {
    readonly textModel: monaco.editor.ITextModel;
    /** The edits that the save participant returns for the next save. */
    readonly edits: monaco.editor.IIdentifiedSingleEditOperation[];
    save(): Promise<unknown>;
    dispose(): void;
}

/** Sets up a `DocumentsMainImpl` for a real text model. */
function createSaveParticipantFixture(content: string): SaveParticipantFixture {
    const textModel = monaco.editor.createModel(content);
    const willSave = new ListenerList<WillSaveMonacoModelEvent, Promise<void>>();
    const model = Object.assign(createModel(CodeURI.parse(textModel.uri.toString()), content), {
        uri: textModel.uri.toString(), textEditorModel: textModel, onModelWillSaveModel: willSave.registration
    });
    const service = new EditorModelService(
        { models: [model], onDidCreate: Event.None } as unknown as MonacoTextModelService,
        { onDidCloseTextDocument: Event.None } as unknown as MonacoWorkspace
    );
    const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];
    const proxy = { $acceptModelWillSave: async () => edits };
    const main = new DocumentsMainImpl(
        { onDocumentAdd: Event.None, onDocumentRemove: Event.None, dispose: () => { } } as unknown as EditorsAndDocumentsMain,
        { onDidAddNotebookCellModel: Event.None } as unknown as NotebookDocumentsMainImpl,
        service, { getProxy: () => proxy } as unknown as RPCProtocol,
        undefined!, undefined!, undefined!, undefined!
    );
    return {
        textModel, edits,
        save: () => Listener.awaitAll({ model, token: CancellationToken.None }, willSave),
        dispose: () => {
            textModel.dispose();
            main.dispose();
        }
    };
}

describe('EditorsAndDocumentsMain document synchronization', () => {

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    const uri = CodeURI.parse('user-storage:/user/settings.json');

    it('undoes save participant edits separately from the preceding user edit', async () => {
        const original = 'line 1\nline 2\nline 3';
        const edited = original + ' word';
        const header = '<!-- x -->\n';
        const { textModel, edits, save, dispose } = createSaveParticipantFixture(original);
        try {
            // A save without edits must not split the user's open undo group.
            textModel.pushEditOperations([], [{ range: new monaco.Range(3, 7, 3, 7), text: ' wo' }], () => []);
            await save();
            textModel.pushEditOperations([], [{ range: new monaco.Range(3, 10, 3, 10), text: 'rd' }], () => []);
            edits.push({ range: new monaco.Range(1, 1, 1, 1), text: header });
            await save();
            expect(textModel.getValue()).to.equal(header + edited);
            await textModel.undo();
            expect(textModel.getValue()).to.equal(edited);
            await textModel.undo();
            expect(textModel.getValue()).to.equal(original);
            await textModel.redo();
            expect(textModel.getValue()).to.equal(edited);
            await textModel.redo();
            expect(textModel.getValue()).to.equal(header + edited);
        } finally {
            dispose();
        }
    });

    it('keeps the auto indentation when applying save participant edits', async () => {
        const original = '    line 1\nline 2';
        const indented = '    line 1\n    \nline 2';
        const header = '<!-- x -->\n';
        const { textModel, edits, save, dispose } = createSaveParticipantFixture(original);
        try {
            // Like Enter after an indented line: Monaco trims the new line's whitespace when it pushes the next edit.
            const enter = { range: new monaco.Range(1, 11, 1, 11), text: '\n    ', isAutoWhitespaceEdit: true };
            textModel.pushEditOperations([], [enter as monaco.editor.IIdentifiedSingleEditOperation], () => []);
            edits.push({ range: new monaco.Range(1, 1, 1, 1), text: header });
            await save();
            expect(textModel.getValue()).to.equal(header + indented);
            expect(textModel.getOptions().trimAutoWhitespace).to.equal(true);
            await textModel.undo();
            expect(textModel.getValue()).to.equal(indented);
            await textModel.undo();
            expect(textModel.getValue()).to.equal(original);
        } finally {
            dispose();
        }
    });

    it('keeps the auto indentation of a line that a save participant edits', async () => {
        const original = 'line 1\n    line 2';
        const indented = 'line 1\n    line 2\n    ';
        const { textModel, edits, save, dispose } = createSaveParticipantFixture(original);
        try {
            const enter = { range: new monaco.Range(2, 11, 2, 11), text: '\n    ', isAutoWhitespaceEdit: true };
            textModel.pushEditOperations([], [enter as monaco.editor.IIdentifiedSingleEditOperation], () => []);
            // A final newline, inserted at the end of the new last line.
            edits.push({ range: new monaco.Range(3, 5, 3, 5), text: '\n' });
            await save();
            expect(textModel.getValue()).to.equal(indented + '\n');
        } finally {
            dispose();
        }
    });

    it('replaces a document whose model is disposed and immediately reopened', () => {
        const ext = new EditorsAndDocumentsExtImpl();
        (ext as unknown as Record<string, unknown>).rpc = { getProxy: () => ({}) };
        const errors: unknown[] = [];
        const proxy = {
            $acceptEditorsAndDocumentsDelta: (delta: EditorsAndDocumentsDelta) => {
                try {
                    ext.acceptEditorsAndDocumentsDelta(delta);
                } catch (e) {
                    errors.push(e);
                }
            }
        };

        const models = new Set<MonacoEditorModel>();
        const created = new Emitter<MonacoEditorModel>();
        const closed = new Emitter<MonacoEditorModel>();
        const modelService = new EditorModelService(
            { get models(): MonacoEditorModel[] { return Array.from(models); }, onDidCreate: created.event } as unknown as MonacoTextModelService,
            { onDidCloseTextDocument: closed.event } as unknown as MonacoWorkspace
        );
        const services = new Map<interfaces.ServiceIdentifier, unknown>([
            [EditorManager, { onCreated: new Emitter().event, onCurrentEditorChanged: new Emitter().event, all: [], currentEditor: undefined }],
            [EditorModelService, modelService],
            [SaveableService, {}],
            [EncodingRegistry, { getEncodingForResource: () => 'utf8' }],
            [NotebookCellEditorService, { onDidChangeCellEditors: new Emitter().event, allCellEditors: [], getActiveCell: () => undefined }],
            [NotebookEditorWidgetService, { onDidChangeCurrentEditor: new Emitter().event }]
        ]);
        const container = { get: (id: interfaces.ServiceIdentifier) => services.get(id) } as interfaces.Container;
        const rpc = { getProxy: () => proxy } as unknown as RPCProtocol;
        const main = new EditorsAndDocumentsMain(rpc, container, {} as TabsMainImpl);
        main.listen();

        const first = createModel(uri, 'first');
        models.add(first);
        created.fire(first);

        // Mirrors `MonacoTextModelService`, which drops a model before its close event fires.
        models.delete(first);
        closed.fire(first);
        const second = createModel(uri, 'second');
        models.add(second);
        created.fire(second);

        expect(errors).to.be.empty;
        expect(ext.getDocument(uri.toString())?.document.getText()).to.equal('second');
        main.dispose();
    });
});
