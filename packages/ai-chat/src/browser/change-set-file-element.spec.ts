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

import { ConfigurableInMemoryResources } from '@theia/ai-core';
import { ILogger, URI } from '@theia/core';
import { Resource } from '@theia/core/lib/common/resource';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { Container } from '@theia/core/shared/inversify';
import { EditorPreferences } from '@theia/editor/lib/common/editor-preferences';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { FileSystemPreferences } from '@theia/filesystem/lib/common';
import { MonacoCodeActionService } from '@theia/monaco/lib/browser';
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
import { createChangeSetFileUri } from './change-set-file-resource.js';
import { ChangeSetFileElement, ChangeSetElementArgs } from './change-set-file-element.js';
import { ChangeSetFileService } from './change-set-file-service.js';

disableJSDOM();

class TestResource implements Resource {
    readonly uri = new URI('file:///workspace/test.txt');
    content = 'original';

    constructor(private readonly failWrite: boolean) { }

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

    protected override readonly codeActionService = {
        applyOnSaveCodeActions: async () => undefined,
    } as unknown as MonacoCodeActionService;

    protected override readonly changeSetFileService = {
        closeDiff: () => { this.closedDiff = true; },
    } as unknown as ChangeSetFileService;

    protected override readonly fileReadTracker = {
        recordRead: async () => { this.recordedRead = true; },
    } as unknown as FileReadTracker;

    constructor(resource: TestResource, model: MonacoEditorModel) {
        super();
        this.elementProps = {
            uri: resource.uri,
            chatSessionId: 'session',
            requestId: 'request',
            state: 'pending',
            type: 'modify',
            targetState: 'updated',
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

    async function createFixture(failWrite: boolean): Promise<{
        resource: TestResource, model: MonacoEditorModel, element: TestChangeSetFileElement
    }> {
        const resource = new TestResource(failWrite);
        const model = new MonacoEditorModel(resource, new MonacoToProtocolConverter(), new ProtocolToMonacoConverter());
        await model.load();
        const element = new TestChangeSetFileElement(resource, model);
        // The suggested text is present in the editor, but not yet on disk.
        model.textEditorModel.applyEdits([{ range: model.textEditorModel.getFullModelRange(), text: element.targetState }]);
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
});

describe('ChangeSetFileElement readOnly', () => {
    const uri = new URI('file:///workspace/secret.txt');
    let calls: string[];
    let inMemoryResources: ConfigurableInMemoryResources;

    const fail = (name: string) => async (): Promise<never> => {
        calls.push(name);
        throw new Error(`${name} must not be called`);
    };

    function createElement(args: Partial<ChangeSetElementArgs>): ChangeSetFileElement {
        const changeSetFileService = {
            read: fail('read'),
            write: fail('write'),
            writeFrom: fail('writeFrom'),
            delete: fail('delete'),
            getName: () => 'secret.txt',
            getIcon: () => undefined,
            getAdditionalInfo: () => undefined,
            closeDiff: () => { }
        };
        const fileService = {
            onDidFilesChange: () => {
                calls.push('onDidFilesChange');
                return { dispose: () => { } };
            }
        };
        const container = new Container();
        container.bind(ChangeSetElementArgs).toConstantValue({ uri, chatSessionId: 'session', requestId: 'request', targetState: 'archived target', ...args });
        container.bind(ChangeSetFileService).toConstantValue(changeSetFileService as unknown as ChangeSetFileService);
        container.bind(FileService).toConstantValue(fileService as unknown as FileService);
        container.bind(ConfigurableInMemoryResources).toConstantValue(inMemoryResources);
        container.bind(MonacoTextModelService).toConstantValue({ createModelReference: fail('createModelReference') } as unknown as MonacoTextModelService);
        container.bind(EditorPreferences).toConstantValue({ get: () => undefined } as unknown as EditorPreferences);
        container.bind(FileSystemPreferences).toConstantValue({ get: () => undefined } as unknown as FileSystemPreferences);
        container.bind(MonacoCodeActionService).toConstantValue({ applyOnSaveCodeActions: fail('applyOnSaveCodeActions') } as unknown as MonacoCodeActionService);
        container.bind(ILogger).to(MockLogger).inSingletonScope();
        container.bind(MonacoWorkspace).toConstantValue({ applyBackgroundEdit: fail('applyBackgroundEdit') } as unknown as MonacoWorkspace);
        container.bind(FileReadTracker).toConstantValue({ recordRead: fail('recordRead') } as unknown as FileReadTracker);
        container.bind(ChangeSetFileElement).toSelf();
        return container.get(ChangeSetFileElement);
    }

    beforeEach(() => {
        calls = [];
        inMemoryResources = new ConfigurableInMemoryResources();
    });

    describe('read-only', () => {
        it('does not read the file or watch it when no original state is given', async () => {
            const element = createElement({ readOnly: true });
            await element.ensureInitialized();
            expect(element.originalContent).to.equal('');
            expect(element.toSerializable().data?.originalState).to.equal('');
            expect(calls).to.deep.equal([]);
        });

        it('uses the given original state without reading the file', async () => {
            const element = createElement({ readOnly: true, originalState: 'archived original' });
            await element.ensureInitialized();
            expect(element.originalContent).to.equal('archived original');
            expect(calls).to.deep.equal([]);
        });

        it('neither writes nor deletes the file on apply, revert or writing the changes', async () => {
            for (const type of ['modify', 'add', 'delete'] as const) {
                for (const state of ['pending', 'applied', 'stale'] as const) {
                    const element = createElement({ readOnly: true, originalState: 'archived original', type, state });
                    await element.ensureInitialized();
                    await element.apply();
                    await element.apply('content');
                    await element.revert();
                    await element.writeChanges('content');
                    await (element as unknown as { applyChangesWithMonaco(contents?: string): Promise<void> }).applyChangesWithMonaco('content');
                }
            }
            expect(calls).to.deep.equal([]);
        });

        it('shows the changed side of the diff read-only and without a save handler', async () => {
            const element = createElement({ readOnly: true, originalState: 'archived original' });
            await element.ensureInitialized();
            element.onShow();
            const changeResource = inMemoryResources.resolve(createChangeSetFileUri('session', uri));
            expect(changeResource.readOnly).to.be.true;
            await changeResource.saveContents('edited');
            expect(calls.filter(call => call !== 'createModelReference')).to.deep.equal([]);
        });
    });

    describe('not read-only', () => {
        it('reads the original content from the file and watches it', async () => {
            const element = createElement({});
            let error: unknown;
            try {
                await element.ensureInitialized();
            } catch (e) {
                error = e;
            }
            expect((error as Error).message).to.equal('read must not be called');
            expect(calls).to.deep.equal(['read']);
        });

        it('makes the shared changed side of the diff editable again after a read-only element of the same file', async () => {
            const readOnlyElement = createElement({ readOnly: true, originalState: 'archived original' });
            await readOnlyElement.ensureInitialized();
            readOnlyElement.onShow();
            const changeResource = inMemoryResources.resolve(createChangeSetFileUri('session', uri));
            expect(changeResource.readOnly).to.be.true;

            const element = createElement({ originalState: 'original' });
            await element.ensureInitialized();
            expect(element.changedUri.toString()).to.equal(changeResource.uri.toString());
            expect(changeResource.readOnly).to.not.equal(true);
            element.onShow();
            expect(changeResource.readOnly).to.not.equal(true);
        });

        it('keeps the changed side of the diff editable', async () => {
            const element = createElement({ originalState: 'original' });
            await element.ensureInitialized();
            element.onShow();
            expect(inMemoryResources.resolve(createChangeSetFileUri('session', uri)).readOnly).to.be.undefined;
            expect(calls).to.deep.equal(['createModelReference']);
        });
    });
});
