// *****************************************************************************
// Copyright (C) 2026 Junaid Ahamed.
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

import { URI } from '@theia/core';
import { Resource } from '@theia/core/lib/common/resource';
import { MonacoCodeActionService } from '@theia/monaco/lib/browser';
import { MonacoEditSource } from '@theia/monaco/lib/browser/monaco-edit-source';
import { MonacoEditorModel } from '@theia/monaco/lib/browser/monaco-editor-model';
import { MonacoTextModelService } from '@theia/monaco/lib/browser/monaco-text-model-service';
import { MonacoToProtocolConverter } from '@theia/monaco/lib/browser/monaco-to-protocol-converter';
import { MonacoWorkspace } from '@theia/monaco/lib/browser/monaco-workspace';
import { ProtocolToMonacoConverter } from '@theia/monaco/lib/browser/protocol-to-monaco-converter';
import { StandaloneServices } from '@theia/monaco-editor-core/esm/vs/editor/standalone/browser/standaloneServices.js';
import { IInstantiationService } from '@theia/monaco-editor-core/esm/vs/platform/instantiation/common/instantiation.js';
import { strict as assert } from 'assert';
import { expect } from 'chai';
import { stub } from 'sinon';
import { FileReadTracker } from '../common/file-read-tracker.js';
import { ChangeSetFileElement, ChangeSetElementArgs } from './change-set-file-element.js';
import { ChangeSetFileService } from './change-set-file-service.js';

disableJSDOM();

class TestResource implements Resource {
    readonly uri = new URI('file:///workspace/test.txt');

    constructor(private readonly failWrite: boolean, public content = 'original') { }

    async readContents(): Promise<string> {
        return this.content;
    }

    async saveContents(content: string): Promise<void> {
        if (this.failWrite) {
            throw new Error('Test file is unwritable');
        }
        this.content = content;
    }

    dispose(): void { }
}

class TestChangeSetFileElement extends ChangeSetFileElement {
    protected override readonly elementProps: ChangeSetElementArgs;
    protected override readonly monacoTextModelService: MonacoTextModelService;

    releasedReference = false;
    closedDiff = false;
    recordedRead = false;
    readonly editSources: (MonacoEditSource | undefined)[] = [];

    protected override readonly codeActionService = {
        applyOnSaveCodeActions: async () => undefined,
    } as unknown as MonacoCodeActionService;

    protected override readonly changeSetFileService = {
        closeDiff: () => { this.closedDiff = true; },
        write: async (_uri: URI, text: string, source?: MonacoEditSource) => {
            this.editSources.push(source);
            await this.resource.saveContents(text);
        },
    } as unknown as ChangeSetFileService;

    protected override readonly monacoWorkspace = {
        applyBackgroundEdit: async (model: MonacoEditorModel, edits: Parameters<MonacoWorkspace['applyBackgroundEdit']>[1],
            _shouldSave: unknown, source?: MonacoEditSource) => {
            this.editSources.push(source);
            model.textEditorModel.pushEditOperations([], edits, () => []);
        },
    } as unknown as MonacoWorkspace;

    protected override readonly fileReadTracker = {
        recordRead: async () => { this.recordedRead = true; },
    } as unknown as FileReadTracker;

    constructor(private readonly resource: TestResource, model: MonacoEditorModel) {
        super();
        this.elementProps = {
            uri: resource.uri,
            chatSessionId: 'session',
            requestId: 'request',
            state: 'pending',
            type: 'modify',
            targetState: 'updated',
            originalState: resource.content,
        };
        this.monacoTextModelService = {
            createModelReference: async () => ({ object: model, dispose: () => { this.releasedReference = true; } }),
        } as unknown as MonacoTextModelService;
    }

    override get readOnlyUri(): URI {
        return this.uri;
    }

    protected override async applyFormatting(): Promise<void> {
        // No formatting preferences for this test.
    }
}

describe('ChangeSetFileElement', () => {
    const originalCSS = Object.getOwnPropertyDescriptor(globalThis, 'CSS');

    before(() => {
        disableJSDOM = enableJSDOM();
        if (!globalThis.CSS) {
            Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (value: string) => value } });
        }
        StandaloneServices.get(IInstantiationService);
    });

    after(() => {
        if (originalCSS) {
            Object.defineProperty(globalThis, 'CSS', originalCSS);
        } else {
            Reflect.deleteProperty(globalThis, 'CSS');
        }
        disableJSDOM();
    });

    async function createFixture(failWrite: boolean, suggestionInEditor = true, originalContent = 'original'): Promise<{
        resource: TestResource, model: MonacoEditorModel, element: TestChangeSetFileElement
    }> {
        const resource = new TestResource(failWrite, originalContent);
        const model = new MonacoEditorModel(resource, new MonacoToProtocolConverter(), new ProtocolToMonacoConverter());
        await model.load();
        const element = new TestChangeSetFileElement(resource, model);
        if (suggestionInEditor) {
            // The suggested text is present in the editor, but not yet on disk.
            model.textEditorModel.applyEdits([{ range: model.textEditorModel.getFullModelRange(), text: element.targetState }]);
        }
        return { resource, model, element };
    }

    it('leaves changes pending when Monaco returns from a failed write with unsaved edits', async () => {
        const { resource, model, element } = await createFixture(true);
        const loggedError = stub(console, 'error');
        try {
            await assert.rejects(element.apply(), /still has unsaved changes/);
            expect(loggedError.callCount).to.equal(2);
            expect(loggedError.firstCall?.args[0]).to.be.instanceOf(Error).with.property('message', 'Test file is unwritable');
            expect(resource.content).to.equal('original');
            expect(model.dirty).to.be.true;
            expect(element.state).to.equal('pending');
            expect(element.releasedReference).to.be.true;
            expect(element.closedDiff).to.be.false;
            expect(element.recordedRead).to.be.false;
        } finally {
            loggedError.restore();
            element.dispose();
            model.dispose();
        }
    });

    it('applies changes when a competing save cancels the initial save', async () => {
        const { resource, model, element } = await createFixture(false);
        let competingSave: Promise<void> | undefined;
        const listener = model.onModelWillSaveModel(async () => {
            // Schedule a competing save without awaiting it from inside the save queue.
            competingSave ??= model.save();
        });
        try {
            await element.apply();
            expect(competingSave).not.to.be.undefined;
            expect(resource.content).to.equal('updated');
            expect(model.dirty).to.be.false;
            expect(element.state).to.equal('applied');
            expect(element.releasedReference).to.be.true;
            expect(element.closedDiff).to.be.true;
            expect(element.recordedRead).to.be.true;
        } finally {
            listener.dispose();
            await competingSave;
            element.dispose();
            model.dispose();
        }
    });

    it('applies changes and refreshes the read snapshot on a successful save', async () => {
        const { resource, model, element } = await createFixture(false);
        try {
            await element.apply();
            expect(resource.content).to.equal('updated');
            expect(model.dirty).to.be.false;
            expect(element.state).to.equal('applied');
            expect(element.releasedReference).to.be.true;
            expect(element.closedDiff).to.be.true;
            expect(element.recordedRead).to.be.true;
        } finally {
            element.dispose();
            model.dispose();
        }
    });

    it('tags the edits that apply changes with the chat session and request', async () => {
        const { resource, model, element } = await createFixture(false, false);
        try {
            await element.apply();
            expect(resource.content).to.equal('updated');
            expect(element.editSources).to.deep.equal([{ kind: 'chatApplyEdits', sessionId: 'session', requestId: 'request' }]);
        } finally {
            element.dispose();
            model.dispose();
        }
    });

    for (const originalContent of ['original', '']) {
        it(`restores ${JSON.stringify(originalContent)} with a chat undo edit on revert`, async () => {
            const { resource, model, element } = await createFixture(false, true, originalContent);
            try {
                element.init();
                await element.apply();
                expect(resource.content).to.equal('updated');
                await element.revert();
                expect(resource.content).to.equal(originalContent);
                expect(element.editSources).to.deep.equal([{ kind: 'chatUndoEdits' }]);
            } finally {
                element.dispose();
                model.dispose();
            }
        });
    }
});
