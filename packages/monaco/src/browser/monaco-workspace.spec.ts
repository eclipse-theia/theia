// *****************************************************************************
// Copyright (C) 2026 Miragon GmbH and others.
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
import { expect } from 'chai';
import type * as monaco from '@theia/monaco-editor-core';
import type { ResourceTextEdit } from '@theia/monaco-editor-core/esm/vs/editor/browser/services/bulkEditService.js';
import type { MonacoWorkspace } from './monaco-workspace.js';

describe('MonacoWorkspace#applyBulkEdit', () => {

    // Loaded only once this suite runs, see monaco-outline-decorator.spec.ts.
    let monacoApi: typeof monaco;
    let BulkTextEdit: typeof ResourceTextEdit;
    let Workspace: typeof MonacoWorkspace;
    let disableJSDOM: () => void;
    let restoreEditorWorker: () => void;

    let models: monaco.editor.ITextModel[];
    let openReferences: number;
    let appliedSnippets: string[];
    let workspace: MonacoWorkspace;

    before(async () => {
        disableJSDOM = enableJSDOM();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const globals = global as any;
        globals.DragEvent ??= class DragEvent extends globals.Event { };
        monacoApi = await import('@theia/monaco-editor-core');
        ({ ResourceTextEdit: BulkTextEdit } = await import('@theia/monaco-editor-core/esm/vs/editor/browser/services/bulkEditService.js'));
        ({ MonacoWorkspace: Workspace } = await import('./monaco-workspace.js'));
        const { StandaloneServices } = await import('@theia/monaco-editor-core/esm/vs/editor/standalone/browser/standaloneServices.js');
        const { IEditorWorkerService } = await import('@theia/monaco-editor-core/esm/vs/editor/common/services/editorWorker.js');
        const editorWorker = StandaloneServices.get(IEditorWorkerService);
        const computeMoreMinimalEdits = editorWorker.computeMoreMinimalEdits;
        editorWorker.computeMoreMinimalEdits = async (_resource, edits) => edits ?? undefined;
        restoreEditorWorker = () => editorWorker.computeMoreMinimalEdits = computeMoreMinimalEdits;
    });
    after(() => {
        restoreEditorWorker();
        disableJSDOM();
    });

    beforeEach(() => {
        models = [];
        openReferences = 0;
        appliedSnippets = [];
        workspace = new Workspace();
        const find = (uri: string) => models.find(model => model.uri.toString() === uri);
        Object.assign(workspace, {
            logger: { error: () => { } },
            textModelService: {
                get: (uri: string) => find(uri) && { uri, textEditorModel: find(uri) },
                createModelReference: async (uri: monaco.Uri) => {
                    const textEditorModel = find(uri.toString());
                    if (!textEditorModel) {
                        throw new Error(`${uri} not found`);
                    }
                    openReferences++;
                    return { object: { uri: uri.toString(), textEditorModel }, dispose: () => openReferences-- };
                }
            },
            editorManager: { all: [], activeEditor: undefined }
        });
        workspace['performSnippetEdits'] = async edits => {
            appliedSnippets.push(...edits.map(edit => edit.textEdit.text));
        };
    });
    afterEach(() => models.forEach(model => model.dispose()));

    function open(name: string, text: string): monaco.editor.ITextModel {
        const model = monacoApi.editor.createModel(text, 'plaintext', monacoApi.Uri.file(`/${name}`));
        models.push(model);
        return model;
    }

    function insert(model: monaco.editor.ITextModel, text: string, versionId: number | undefined = model.getVersionId(), insertAsSnippet = false): ResourceTextEdit {
        const range = new monacoApi.Range(1, 1, 1, 1);
        return new BulkTextEdit(model.uri, { range, text, insertAsSnippet }, versionId);
    }

    function activate(model: monaco.editor.ITextModel): void {
        Object.assign(workspace['editorManager'], { activeEditor: { getResourceUri: () => model.uri } });
    }

    it('applies an edit built on the current version', async () => {
        const model = open('a.txt', 'text');

        const { isApplied } = await workspace.applyBulkEdit([insert(model, 'new ')]);

        expect(isApplied).to.be.true;
        expect(model.getValue()).to.equal('new text');
        expect(openReferences).to.equal(0);
    });

    it('applies only the first of two edits built on the same version', async () => {
        const model = open('a.txt', 'text');

        const results = await Promise.all([
            workspace.applyBulkEdit([insert(model, 'first ')]),
            workspace.applyBulkEdit([insert(model, 'second ')])
        ]);

        expect(results.map(result => result.isApplied)).to.deep.equal([true, false]);
        expect(model.getValue()).to.equal('first text');
        expect(openReferences).to.equal(0);
    });

    it('changes no file when one of them is stale', async () => {
        const current = open('a.txt', 'current');
        const stale = open('b.txt', 'stale');
        const edits = [insert(current, 'new '), insert(stale, 'new ')];

        const applying = workspace.applyBulkEdit(edits);
        stale.setValue('typed');

        expect((await applying).isApplied).to.be.false;
        expect(current.getValue()).to.equal('current');
        expect(stale.getValue()).to.equal('typed');
        expect(openReferences).to.equal(0);
    });

    it('changes no file and keeps no reference when one of them cannot be opened', async () => {
        const model = open('a.txt', 'text');
        const missing = new BulkTextEdit(monacoApi.Uri.file('/missing.txt'), { range: new monacoApi.Range(1, 1, 1, 1), text: 'new ' });

        const { isApplied } = await workspace.applyBulkEdit([missing, insert(model, 'new ')]);

        expect(isApplied).to.be.false;
        expect(model.getValue()).to.equal('text');
        expect(openReferences).to.equal(0);
    });

    it('refuses a stale snippet edit', async () => {
        const model = open('a.txt', 'text');
        activate(model);
        const edit = insert(model, 'snippet', model.getVersionId(), true);
        model.setValue('typed');

        const { isApplied } = await workspace.applyBulkEdit([edit]);

        expect(isApplied).to.be.false;
        expect(appliedSnippets).to.be.empty;
    });

    it('applies text and snippet edits built on the same version together', async () => {
        const model = open('a.txt', 'text');
        activate(model);
        const version = model.getVersionId();

        const { isApplied } = await workspace.applyBulkEdit([insert(model, 'new ', version), insert(model, 'snippet', version, true)]);

        expect(isApplied).to.be.true;
        expect(model.getValue()).to.equal('new text');
        expect(appliedSnippets).to.deep.equal(['snippet']);
    });
});
