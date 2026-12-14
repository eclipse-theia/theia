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

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import URI from '@theia/core/lib/common/uri';
import { Resource } from '@theia/core/lib/common/resource';
import { EditorManager } from '@theia/editor/lib/browser';
import { StandaloneServices } from '@theia/monaco-editor-core/esm/vs/editor/standalone/browser/standaloneServices.js';
import { IInstantiationService } from '@theia/monaco-editor-core/esm/vs/platform/instantiation/common/instantiation.js';
import { IModelContentChangedEvent } from '@theia/monaco-editor-core/esm/vs/editor/common/textModelEvents.js';
import { isAiEdit, TextModelEditSource } from '@theia/monaco-editor-core/esm/vs/editor/common/textModelEditSource.js';
import type { MonacoEditorModel as MonacoEditorModelType } from './monaco-editor-model.js';
import type { MonacoWorkspace as MonacoWorkspaceType } from './monaco-workspace.js';
import type { MonacoEditSource } from './monaco-edit-source.js';

disableJSDOM();

describe('MonacoWorkspace', () => {
    let model: MonacoEditorModelType;
    let workspace: MonacoWorkspaceType;

    before(() => {
        disableJSDOM = enableJSDOM();
        StandaloneServices.get(IInstantiationService);
    });
    after(() => disableJSDOM());

    beforeEach(async () => {
        const { MonacoEditorModel } = await import('./monaco-editor-model.js');
        const { MonacoWorkspace } = await import('./monaco-workspace.js');
        const { MonacoToProtocolConverter } = await import('./monaco-to-protocol-converter.js');
        const { ProtocolToMonacoConverter } = await import('./protocol-to-monaco-converter.js');
        const resource: Resource = {
            uri: new URI('file:///workspace/test.ts'),
            readContents: async () => 'original',
            dispose: () => { }
        };
        model = new MonacoEditorModel(resource, new MonacoToProtocolConverter(), new ProtocolToMonacoConverter());
        await model.load();
        workspace = new MonacoWorkspace();
        (workspace as unknown as { editorManager: Partial<EditorManager> }).editorManager = { all: [] };
    });
    afterEach(() => model.dispose());

    async function applyEdit(source?: MonacoEditSource): Promise<TextModelEditSource[]> {
        const reasons: TextModelEditSource[] = [];
        const listener = model.textEditorModel.onDidChangeContent(event => reasons.push(...(event as IModelContentChangedEvent).detailedReasons));
        try {
            await workspace.applyBackgroundEdit(model, [{ range: model.textEditorModel.getFullModelRange(), text: 'updated' }], false, source);
        } finally {
            listener.dispose();
        }
        expect(model.textEditorModel.getValue()).to.equal('updated');
        return reasons;
    }

    describe('applyBackgroundEdit', () => {
        it('reports chat edits as AI edits with their session and request', async () => {
            const [reason] = await applyEdit({ kind: 'chatApplyEdits', sessionId: 'session', requestId: 'request' });
            expect(isAiEdit(reason)).to.be.true;
            expect(reason.props).to.include({ source: 'Chat.applyEdits', $$sessionId: 'session', $$requestId: 'request', $$languageId: model.languageId });
        });

        it('reports reverted chat edits as chat undo edits', async () => {
            const [reason] = await applyEdit({ kind: 'chatUndoEdits' });
            expect(isAiEdit(reason)).to.be.false;
            expect(reason.props.source).to.equal('Chat.undoEdits');
        });

        it('reports edits without a source as unknown edits', async () => {
            const [reason] = await applyEdit();
            expect(isAiEdit(reason)).to.be.false;
            expect(reason.props.source).to.equal('unknown');
        });
    });
});
