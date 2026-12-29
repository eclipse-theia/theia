// *****************************************************************************
// Copyright (C) 2025 EclipseSource GmbH.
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
import { CancellationTokenSource, PreferenceService, ILogger } from '@theia/core';
import {
    SuggestFileContent,
    WriteFileContent,
    SuggestFileReplacements,
    SuggestFileReplacements_Simple,
    WriteFileReplacements,
    WriteFileReplacements_Simple,
    ClearFileChanges,
    GetProposedFileState,
    ReplaceContentInFileFunctionHelper,
    FileChangeSetTitleProvider,
    DefaultFileChangeSetTitleProvider,
    ReplaceContentInFileFunctionHelperV2
} from './file-changeset-functions.js';
import { ChatToolContext, FileReadTracker, MutableChatRequestModel, MutableChatResponseModel, MutableChatModel } from '@theia/ai-chat';
import { ChangeSet, ChangeSetElement } from '@theia/ai-chat/lib/common/change-set';
import { Container } from '@theia/core/shared/inversify';
import { AccessibleRootContribution, WorkspaceFunctionScope } from './workspace-functions.js';
import { bindRootContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { AiConfigurationService } from '@theia/ai-core';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { ChangeSetElementArgs, ChangeSetFileElementFactory, ChangeSetFileElement } from '@theia/ai-chat/lib/browser/change-set-file-element';
import { MonacoWorkspace } from '@theia/monaco/lib/browser/monaco-workspace';
import { URI } from '@theia/core/lib/common/uri';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { withWorkspaceServiceDefaults } from '@theia/workspace/lib/browser/test/with-workspace-service-defaults';
import { WRITE_CONTENT_MAX_SIZE_KB_PREF } from '../common/workspace-preferences.js';
import { bindPreferenceConfigurations } from '@theia/core/lib/common/preferences/preference-configurations';
import { WorkspaceFileService } from '@theia/workspace/lib/common/workspace-file-service';
import { ExecutableWorkspaceConfiguration } from './executable-workspace-configuration.js';

disableJSDOM();

describe('File Changeset Functions Cancellation Tests', () => {
    let cancellationTokenSource: CancellationTokenSource;
    let mockCtx: ChatToolContext;
    let container: Container;
    let preferenceValues: Record<string, unknown>;
    let createdElements: ChangeSetElementArgs[];
    before(() => {
        disableJSDOM = enableJSDOM();
    });
    after(() => {
        // Disable JSDOM after all tests
        disableJSDOM();
    });
    beforeEach(() => {
        cancellationTokenSource = new CancellationTokenSource();
        preferenceValues = {};
        createdElements = [];

        // Create a mock change set that doesn't do anything
        const mockChangeSet: Partial<ChangeSet> = {
            addElements: (...elements: ChangeSetElement[]) => true,
            setTitle: () => { },
            removeElements: () => true,
            getElementByURI: () => undefined
        };

        // Setup mock context
        const mockRequest = {
            id: 'test-request-id',
            session: {
                id: 'test-session-id',
                changeSet: mockChangeSet as ChangeSet
            } as MutableChatModel
        } as MutableChatRequestModel;
        mockCtx = {
            cancellationToken: cancellationTokenSource.token,
            request: mockRequest,
            response: {} as MutableChatResponseModel
        };

        // Create a new container for each test
        container = new Container();

        // Mock dependencies
        const mockWorkspaceScope = {
            resolveAccessiblePath: async () => new URI('file:///workspace/test.txt')
        } as unknown as WorkspaceFunctionScope;

        const mockFileService = {
            exists: async () => true,
            read: async () => ({ value: { toString: () => 'test content' } })
        } as unknown as FileService;

        const mockFileChangeFactory: ChangeSetFileElementFactory = (elementArgs: ChangeSetElementArgs) => {
            createdElements.push(elementArgs);
            return {
                uri: new URI('file:///workspace/test.txt'),
                type: 'modify',
                state: 'pending',
                targetState: 'new content',
                apply: async () => { },
            } as ChangeSetFileElement;
        };

        // Register mocks in the container
        container.bind(WorkspaceFunctionScope).toConstantValue(mockWorkspaceScope);
        container.bind(ILogger).to(MockLogger).inSingletonScope();
        container.bind(PreferenceService).toConstantValue({
            get: <T>(preferenceName: string, defaultValue: T) => (preferenceValues[preferenceName] ?? defaultValue) as T
        } as unknown as PreferenceService);
        container.bind(FileService).toConstantValue(mockFileService);
        container.bind(MonacoWorkspace).toConstantValue({ getTextDocument: () => undefined } as unknown as MonacoWorkspace);
        container.bind(ChangeSetFileElementFactory).toConstantValue(mockFileChangeFactory);
        container.bind(FileChangeSetTitleProvider).to(DefaultFileChangeSetTitleProvider).inSingletonScope();
        bindPreferenceConfigurations(container.bind.bind(container));
        container.bind(WorkspaceFileService).toSelf().inSingletonScope();
        container.bind(ExecutableWorkspaceConfiguration).toSelf().inSingletonScope();
        container.bind(ReplaceContentInFileFunctionHelper).toSelf();
        container.bind(SuggestFileContent).toSelf();
        container.bind(WriteFileContent).toSelf();
        container.bind(SuggestFileReplacements_Simple).toSelf();
        container.bind(SuggestFileReplacements).toSelf();
        container.bind(WriteFileReplacements_Simple).toSelf();
        container.bind(WriteFileReplacements).toSelf();
        container.bind(ClearFileChanges).toSelf();
        container.bind(GetProposedFileState).toSelf();
        container.bind(ReplaceContentInFileFunctionHelperV2).toSelf();
    });

    afterEach(() => {
        cancellationTokenSource.dispose();
    });

    it('SuggestFileContent should respect cancellation token', async () => {
        const suggestFileContent = container.get(SuggestFileContent);
        cancellationTokenSource.cancel();

        const handler = suggestFileContent.getTool().handler;
        const result = await handler(JSON.stringify({ path: 'test.txt', content: 'test content' }), mockCtx);

        const jsonResponse = typeof result === 'string' ? JSON.parse(result) : result;
        expect(jsonResponse.error).to.equal('Operation cancelled by user');
    });

    it('WriteFileContent should respect cancellation token', async () => {
        const writeFileContent = container.get(WriteFileContent);
        cancellationTokenSource.cancel();

        const handler = writeFileContent.getTool().handler;
        const result = await handler(JSON.stringify({ path: 'test.txt', content: 'test content' }), mockCtx);

        const jsonResponse = typeof result === 'string' ? JSON.parse(result) : result;
        expect(jsonResponse.error).to.equal('Operation cancelled by user');
    });

    it('SuggestFileReplacements_Simple should respect cancellation token', async () => {
        const suggestFileReplacementsSimple = container.get(SuggestFileReplacements_Simple);
        cancellationTokenSource.cancel();

        const handler = suggestFileReplacementsSimple.getTool().handler;
        const result = await handler(
            JSON.stringify({
                path: 'test.txt',
                replacements: [{ oldContent: 'old', newContent: 'new' }]
            }),
            mockCtx
        );

        const jsonResponse = typeof result === 'string' ? JSON.parse(result) : result;
        expect(jsonResponse.error).to.equal('Operation cancelled by user');
    });

    it('WriteFileReplacements_Simple should respect cancellation token', async () => {
        const writeFileReplacementsSimple = container.get(WriteFileReplacements_Simple);
        cancellationTokenSource.cancel();

        const handler = writeFileReplacementsSimple.getTool().handler;
        const result = await handler(
            JSON.stringify({
                path: 'test.txt',
                replacements: [{ oldContent: 'old', newContent: 'new' }]
            }),
            mockCtx
        );

        const jsonResponse = typeof result === 'string' ? JSON.parse(result) : result;
        expect(jsonResponse.error).to.equal('Operation cancelled by user');
    });

    it('WriteFileReplacements should respect cancellation token with V2 implementation', async () => {
        const writeFileReplacements = container.get(WriteFileReplacements);
        cancellationTokenSource.cancel();

        const handler = writeFileReplacements.getTool().handler;
        const result = await handler(
            JSON.stringify({
                path: 'test.txt',
                replacements: [{ oldContent: 'old', newContent: 'new', multiple: true }]
            }),
            mockCtx
        );

        const jsonResponse = typeof result === 'string' ? JSON.parse(result) : result;
        expect(jsonResponse.error).to.equal('Operation cancelled by user');
    });

    it('WriteFileReplacements should have correct ID', () => {
        const writeFileReplacements = container.get(WriteFileReplacements);
        expect(WriteFileReplacements.ID).to.equal('writeFileReplacements');
        expect(writeFileReplacements.getTool().id).to.equal('writeFileReplacements');
    });

    it('ClearFileChanges should respect cancellation token', async () => {
        const clearFileChanges = container.get(ClearFileChanges);
        cancellationTokenSource.cancel();

        const handler = clearFileChanges.getTool().handler;
        const result = await handler(JSON.stringify({ path: 'test.txt' }), mockCtx);

        const jsonResponse = typeof result === 'string' ? JSON.parse(result) : result;
        expect(jsonResponse.error).to.equal('Operation cancelled by user');
    });

    it('GetProposedFileState should respect cancellation token', async () => {
        const getProposedFileState = container.get(GetProposedFileState);
        cancellationTokenSource.cancel();

        const handler = getProposedFileState.getTool().handler;
        const result = await handler(JSON.stringify({ path: 'test.txt' }), mockCtx);

        const jsonResponse = typeof result === 'string' ? JSON.parse(result) : result;
        expect(jsonResponse.error).to.equal('Operation cancelled by user');
    });

    it('ReplaceContentInFileFunctionHelper should handle cancellation in common processing', async () => {
        const helper = container.get(ReplaceContentInFileFunctionHelper);
        cancellationTokenSource.cancel();

        // Test the underlying helper method through the public methods

        const result = await helper.createChangesetFromToolCall(
            JSON.stringify({
                path: 'test.txt',
                replacements: [{ oldContent: 'old', newContent: 'new' }]
            }),
            mockCtx
        );
        const jsonResponse = typeof result === 'string' ? JSON.parse(result) : result;
        expect(jsonResponse.error).to.equal('Operation cancelled by user');

    });

    it('SuggestFileReplacements should respect cancellation token with V2 implementation', async () => {
        const suggestFileReplacements = container.get(SuggestFileReplacements);
        cancellationTokenSource.cancel();

        const handler = suggestFileReplacements.getTool().handler;
        const result = await handler(
            JSON.stringify({
                path: 'test.txt',
                replacements: [{ oldContent: 'old', newContent: 'new', multiple: true }]
            }),
            mockCtx
        );

        const jsonResponse = typeof result === 'string' ? JSON.parse(result) : result;
        expect(jsonResponse.error).to.equal('Operation cancelled by user');
    });

    it('SuggestFileReplacements should have correct ID', () => {
        const suggestFileReplacements = container.get(SuggestFileReplacements);
        expect(SuggestFileReplacements.ID).to.equal('suggestFileReplacements');
        expect(suggestFileReplacements.getTool().id).to.equal('suggestFileReplacements');
    });

    describe('stale file guard', () => {
        /** Stands in for the tracker: the file counts as changed until the agent reads it again. */
        function bindTracker(): FileReadTracker & { stale: boolean } {
            const tracker: FileReadTracker & { stale: boolean } = {
                stale: true,
                recordRead: async () => { tracker.stale = false; },
                isStale: async () => tracker.stale,
                getChangedFiles: async () => [],
                forceRefresh: async () => { tracker.stale = false; return []; }
            };
            container.bind(FileReadTracker).toConstantValue(tracker);
            return tracker;
        }

        it('WriteFileContent refuses to overwrite a file that changed since it was read', async () => {
            bindTracker();
            const handler = container.get(WriteFileContent).getTool().handler;

            const result = await handler(JSON.stringify({ path: 'test.txt', content: 'new content' }), mockCtx);

            const jsonResponse = typeof result === 'string' ? JSON.parse(result) : result;
            expect(jsonResponse.error).to.match(/changed since you last read it/);
        });

        it('SuggestFileContent refuses to propose overwriting a file that changed since it was read', async () => {
            bindTracker();
            const handler = container.get(SuggestFileContent).getTool().handler;

            const result = await handler(JSON.stringify({ path: 'test.txt', content: 'new content' }), mockCtx);

            const jsonResponse = typeof result === 'string' ? JSON.parse(result) : result;
            expect(jsonResponse.error).to.match(/changed since you last read it/);
        });

        it('WriteFileContent writes once the agent has read the file again', async () => {
            const tracker = bindTracker();
            const handler = container.get(WriteFileContent).getTool().handler;
            await handler(JSON.stringify({ path: 'test.txt', content: 'new content' }), mockCtx);

            await tracker.recordRead(mockCtx.request.session.id, new URI('file:///workspace/test.txt'));

            const result = await handler(JSON.stringify({ path: 'test.txt', content: 'new content' }), mockCtx);
            expect(result).to.equal('Successfully wrote content to file test.txt.');
        });
    });

    describe('write content size guard', () => {
        it('WriteFileContent rejects content exceeding the maximum write size', async () => {
            preferenceValues[WRITE_CONTENT_MAX_SIZE_KB_PREF] = 1;
            const handler = container.get(WriteFileContent).getTool().handler;

            const result = await handler(JSON.stringify({ path: 'test.txt', content: 'x'.repeat(2048) }), mockCtx);

            const jsonResponse = typeof result === 'string' ? JSON.parse(result) : result;
            expect(jsonResponse.error).to.match(/maximum write size/);
            expect(jsonResponse.error).to.include('writeFileReplacements');
            expect(createdElements).to.be.empty;
        });

        it('SuggestFileContent rejects content exceeding the maximum write size', async () => {
            preferenceValues[WRITE_CONTENT_MAX_SIZE_KB_PREF] = 1;
            const handler = container.get(SuggestFileContent).getTool().handler;

            const result = await handler(JSON.stringify({ path: 'test.txt', content: 'x'.repeat(2048) }), mockCtx);

            const jsonResponse = typeof result === 'string' ? JSON.parse(result) : result;
            expect(jsonResponse.error).to.match(/maximum write size/);
            expect(jsonResponse.error).to.include('suggestFileReplacements');
            expect(createdElements).to.be.empty;
        });

        it('WriteFileContent steers an oversized new file to creating it smaller first', async () => {
            preferenceValues[WRITE_CONTENT_MAX_SIZE_KB_PREF] = 1;
            container.rebind(FileService).toConstantValue({ exists: async () => false } as unknown as FileService);
            const handler = container.get(WriteFileContent).getTool().handler;

            const result = await handler(JSON.stringify({ path: 'test.txt', content: 'x'.repeat(2048) }), mockCtx);

            const jsonResponse = typeof result === 'string' ? JSON.parse(result) : result;
            expect(jsonResponse.error).to.include('Create the file with a smaller initial part, then add the rest with writeFileReplacements');
            expect(createdElements).to.be.empty;
        });

        it('tool descriptions state the current maximum write size', () => {
            const writeTool = container.get(WriteFileContent).getTool();
            const suggestTool = container.get(SuggestFileContent).getTool();
            expect(writeTool.description).to.include('larger than 256KB');

            preferenceValues[WRITE_CONTENT_MAX_SIZE_KB_PREF] = 64;

            expect(writeTool.description).to.include('larger than 64KB');
            expect(suggestTool.description).to.include('larger than 64KB');
        });

        it('WriteFileContent accepts content within the limit', async () => {
            preferenceValues[WRITE_CONTENT_MAX_SIZE_KB_PREF] = 1;
            const handler = container.get(WriteFileContent).getTool().handler;

            const result = await handler(JSON.stringify({ path: 'test.txt', content: 'small content' }), mockCtx);

            expect(result).to.equal('Successfully wrote content to file test.txt.');
            expect(createdElements).to.have.length(1);
        });

        it('WriteFileContent still allows deleting a file (empty content)', async () => {
            preferenceValues[WRITE_CONTENT_MAX_SIZE_KB_PREF] = 1;
            const handler = container.get(WriteFileContent).getTool().handler;

            const result = await handler(JSON.stringify({ path: 'test.txt', content: '' }), mockCtx);

            expect(result).to.equal('Successfully wrote content to file test.txt.');
            expect(createdElements).to.have.length(1);
            expect(createdElements[0].type).to.equal('delete');
        });
    });
});

describe('File Changeset Functions with an existing change set element', () => {
    const fileUri = new URI('file:///workspace/a.txt');
    let container: Container;
    let ctx: ChatToolContext;
    let fileContent: string;
    let editorContent: string | undefined;
    let editorDirty: boolean;
    let existingElement: ChangeSetFileElement | undefined;
    let createdElements: ChangeSetElementArgs[];
    let written: string[];

    before(() => { disableJSDOM = enableJSDOM(); });
    after(() => { disableJSDOM(); });

    function setExistingElement(state: ChangeSetElement['state'], targetState: string): void {
        existingElement = Object.create(ChangeSetFileElement.prototype, {
            uri: { value: fileUri },
            state: { value: state },
            targetState: { value: targetState }
        });
    }

    beforeEach(() => {
        existingElement = undefined;
        editorContent = undefined;
        editorDirty = true;
        createdElements = [];
        written = [];
        const changeSet: Partial<ChangeSet> = {
            addElements: () => true,
            setTitle: () => { },
            removeElements: () => true,
            getElementByURI: () => existingElement
        };
        ctx = {
            request: {
                id: 'request-id',
                session: { id: 'session-id', changeSet: changeSet as ChangeSet } as MutableChatModel
            } as MutableChatRequestModel,
            response: {} as MutableChatResponseModel
        };

        container = new Container();
        container.bind(ILogger).to(MockLogger).inSingletonScope();
        container.bind(WorkspaceFunctionScope).toConstantValue({
            resolveAccessiblePath: async () => fileUri
        } as unknown as WorkspaceFunctionScope);
        container.bind(FileService).toConstantValue({
            exists: async () => true,
            read: async () => ({ value: { toString: () => fileContent } })
        } as unknown as FileService);
        // the text of the file's open editor (undefined: not open)
        container.bind(MonacoWorkspace).toConstantValue({
            getTextDocument: () => editorContent === undefined ? undefined : { dirty: editorDirty, getText: () => editorContent }
        } as unknown as MonacoWorkspace);
        container.bind(ChangeSetFileElementFactory).toConstantValue((args: ChangeSetElementArgs) => {
            createdElements.push(args);
            return {
                uri: args.uri,
                apply: async () => { written.push(args.targetState ?? ''); }
            } as ChangeSetFileElement;
        });
        container.bind(FileChangeSetTitleProvider).to(DefaultFileChangeSetTitleProvider).inSingletonScope();
        container.bind(ReplaceContentInFileFunctionHelper).toSelf();
        container.bind(ReplaceContentInFileFunctionHelperV2).toSelf();
        container.bind(WriteFileReplacements).toSelf();
        container.bind(SuggestFileReplacements).toSelf();
        container.bind(GetProposedFileState).toSelf();
    });

    const replaceGamma = JSON.stringify({ path: 'a.txt', replacements: [{ oldContent: 'gamma', newContent: 'GAMMA' }] });

    it('writeFileReplacements keeps changes made to the file after an earlier write', async () => {
        setExistingElement('stale', 'ALPHA\nbeta\ngamma\n');
        fileContent = 'ALPHA\nBETA\ngamma\n';

        const result = await container.get(WriteFileReplacements).getTool().handler(replaceGamma, ctx);

        expect(result).to.include('Successfully');
        expect(written).to.deep.equal(['ALPHA\nBETA\nGAMMA\n']);
    });

    it('writeFileReplacements does not bring back a reverted change', async () => {
        // After a Revert the element is pending again, but the file holds the original content.
        setExistingElement('pending', 'ALPHA\nbeta\ngamma\n');
        fileContent = 'alpha\nbeta\ngamma\n';

        await container.get(WriteFileReplacements).getTool().handler(replaceGamma, ctx);

        expect(written).to.deep.equal(['alpha\nbeta\nGAMMA\n']);
    });

    it('writeFileReplacements keeps unsaved changes in the open editor', async () => {
        fileContent = 'alpha\nbeta\ngamma\n';
        editorContent = 'alpha\nBETA\ngamma\n';

        await container.get(WriteFileReplacements).getTool().handler(replaceGamma, ctx);

        expect(written).to.deep.equal(['alpha\nBETA\nGAMMA\n']);
    });

    it('writeFileReplacements keeps a change on disk that the open editor has not picked up yet', async () => {
        fileContent = 'alpha\nbeta\ngamma\nadded outside\n';
        editorContent = 'alpha\nbeta\ngamma\n';
        editorDirty = false;

        await container.get(WriteFileReplacements).getTool().handler(replaceGamma, ctx);

        expect(written).to.deep.equal(['alpha\nbeta\nGAMMA\nadded outside\n']);
    });

    it('writeFileReplacements reads a file that is not open in an editor with its encoding', async () => {
        // A windows-1252 file: FileService.read decodes it with the file's encoding, while readFile's buffer decodes as UTF-8.
        container.rebind(FileService).toConstantValue({
            exists: async () => true,
            read: async () => ({ value: 'café\nbeta\ngamma\n' }),
            readFile: async () => ({ value: { toString: () => 'caf�\nbeta\ngamma\n' } })
        } as unknown as FileService);

        await container.get(WriteFileReplacements).getTool().handler(replaceGamma, ctx);

        expect(written).to.deep.equal(['café\nbeta\nGAMMA\n']);
    });

    it('suggestFileReplacements builds on a pending suggestion', async () => {
        setExistingElement('pending', 'ALPHA\nbeta\ngamma\n');
        fileContent = 'alpha\nbeta\ngamma\n';

        const result = await container.get(SuggestFileReplacements).getTool().handler(replaceGamma, ctx);

        expect(createdElements.map(e => e.targetState)).to.deep.equal(['ALPHA\nbeta\nGAMMA\n']);
        expect(result).to.not.include('removed from the change set');
    });

    it('suggestFileReplacements starts from the file once the earlier suggestion is no longer pending', async () => {
        setExistingElement('stale', 'ALPHA\nbeta\ngamma\n');
        fileContent = 'ALPHA\nBETA\ngamma\n';

        await container.get(SuggestFileReplacements).getTool().handler(replaceGamma, ctx);

        expect(createdElements.map(e => e.targetState)).to.deep.equal(['ALPHA\nBETA\nGAMMA\n']);
    });

    it('suggestFileReplacements tells the agent that it replaced a suggestion the file has moved away from', async () => {
        setExistingElement('stale', 'ALPHA\nbeta\ngamma\n');
        fileContent = 'alpha\nBETA\ngamma\n';

        const result = await container.get(SuggestFileReplacements).getTool().handler(replaceGamma, ctx);

        expect(result).to.include('The earlier suggestion for this file was removed from the change set');
        expect(result).to.include('suggest again any earlier changes that are still missing');
    });

    it('suggestFileReplacements does not report an applied suggestion as removed', async () => {
        setExistingElement('applied', 'ALPHA\nbeta\ngamma\n');
        fileContent = 'ALPHA\nbeta\ngamma\n';

        const result = await container.get(SuggestFileReplacements).getTool().handler(replaceGamma, ctx);

        expect(createdElements.map(e => e.targetState)).to.deep.equal(['ALPHA\nbeta\nGAMMA\n']);
        expect(result).to.not.include('removed from the change set');
    });

    it('only the suggestion tools offer the reset parameter', () => {
        const write = container.get(WriteFileReplacements).getTool();
        const suggest = container.get(SuggestFileReplacements).getTool();

        expect(write.parameters.properties).to.not.have.property('reset');
        expect(write.description).to.not.include('reset');
        expect(suggest.parameters.properties).to.have.property('reset');
    });

    it('getProposedFileState does not report an applied change as pending', async () => {
        setExistingElement('applied', 'ALPHA\nbeta\ngamma\n');
        fileContent = 'ALPHA\nbeta\ngamma\n';

        const result = await container.get(GetProposedFileState).getTool().handler(JSON.stringify({ path: 'a.txt' }), ctx);

        expect(result).to.include('has no pending changes');
    });
});

describe('File Changeset Functions access control', () => {
    let container: Container;
    let ctx: ChatToolContext;
    let written: Array<{ uri: URI; content: string }>;
    let pending: ChangeSetElement[];
    let contributedRoots: URI[];

    before(() => { disableJSDOM = enableJSDOM(); });
    after(() => { disableJSDOM(); });

    beforeEach(() => {
        written = [];
        pending = [];
        contributedRoots = [];

        const changeSet: Partial<ChangeSet> = {
            addElements: (...elements: ChangeSetElement[]) => {
                pending.push(...elements);
                return true;
            },
            setTitle: () => { },
            removeElements: () => true,
            getElementByURI: () => undefined
        };
        ctx = {
            request: {
                id: 'request-id',
                session: { id: 'session-id', changeSet: changeSet as ChangeSet } as MutableChatModel
            } as MutableChatRequestModel,
            response: {} as MutableChatResponseModel
        };

        container = new Container();
        container.bind(ILogger).to(MockLogger).inSingletonScope();
        container.bind(WorkspaceService).toConstantValue(withWorkspaceServiceDefaults({
            roots: [{ resource: new URI('file:///workspace') }],
            tryGetRoots: () => [{ resource: new URI('file:///workspace') }],
            onWorkspaceChanged: () => ({ dispose: () => { } })
        } as unknown as WorkspaceService));
        container.bind(FileService).toConstantValue({
            exists: async () => true,
            read: async () => ({ value: { toString: () => 'old content' } }),
            watch: () => ({ dispose: () => { } }),
            onDidFilesChange: () => ({ dispose: () => { } })
        } as unknown as FileService);
        container.bind(MonacoWorkspace).toConstantValue({ getTextDocument: () => undefined } as unknown as MonacoWorkspace);
        container.bind(PreferenceService).toConstantValue({ get: <T>(_path: string, defaultValue: T) => defaultValue });
        container.bind(AiConfigurationService).toConstantValue({
            get: <T>(_name: string, fallback?: T) => fallback,
            ready: Promise.resolve(),
            onDidChangeTrust: () => ({ dispose: () => { } })
        } as unknown as AiConfigurationService);
        container.bind(EnvVariablesServer).toConstantValue({
            getHomeDirUri: async () => 'file:///home/test',
            getConfigDirUri: async () => 'file:///home/test/.theia'
        } as unknown as EnvVariablesServer);
        bindRootContributionProvider(container, AccessibleRootContribution);
        container.bind(AccessibleRootContribution).toConstantValue({ getRoots: async () => contributedRoots });
        container.bind(WorkspaceFunctionScope).toSelf();
        container.bind(ChangeSetFileElementFactory).toConstantValue((args: ChangeSetElementArgs) => ({
            uri: args.uri,
            apply: async () => {
                written.push({ uri: args.uri, content: args.targetState ?? '' });
            }
        } as ChangeSetFileElement));
        container.bind(FileChangeSetTitleProvider).to(DefaultFileChangeSetTitleProvider).inSingletonScope();
        container.bind(ReplaceContentInFileFunctionHelperV2).toSelf();
        bindPreferenceConfigurations(container.bind.bind(container));
        container.bind(WorkspaceFileService).toSelf().inSingletonScope();
        container.bind(ExecutableWorkspaceConfiguration).toSelf().inSingletonScope();
        container.bind(WriteFileContent).toSelf();
        container.bind(WriteFileReplacements).toSelf();
    });

    const writeContent = (path: string) =>
        container.get(WriteFileContent).getTool().handler(JSON.stringify({ path, content: 'new content' }), ctx) as Promise<string>;
    const writeReplacements = (path: string) =>
        container.get(WriteFileReplacements).getTool().handler(
            JSON.stringify({ path, replacements: [{ oldContent: 'old content', newContent: 'new content' }] }), ctx
        ) as Promise<string>;

    it('refuses to write through a .. traversal instead of escaping the workspace', async () => {
        expect(JSON.parse(await writeContent('../../etc/passwd')).error).to.include('Invalid path');
        expect(JSON.parse(await writeReplacements('../../etc/passwd')).error).to.include('Invalid path');
        expect(written).to.be.empty;
    });

    it('refuses to write to an absolute path outside the workspace', async () => {
        expect(JSON.parse(await writeContent('/etc/passwd')).error).to.include('not allowed');
        expect(JSON.parse(await writeReplacements('/etc/passwd')).error).to.include('not allowed');
        expect(written).to.be.empty;
    });

    it('refuses to write to the user home directory', async () => {
        expect(JSON.parse(await writeContent('~/.ssh/authorized_keys')).error).to.include('not allowed');
        expect(written).to.be.empty;
    });

    it('writes inside the workspace', async () => {
        expect(await writeContent('src/index.ts')).to.include('Successfully');
        expect(written.map(w => w.uri.toString())).to.deep.equal(['file:///workspace/src/index.ts']);
    });

    it('writes to a contributed root such as the memory directory', async () => {
        contributedRoots = [new URI('file:///home/test/.theia/workspace-metadata/uuid/memory')];
        const result = await writeContent('/home/test/.theia/workspace-metadata/uuid/memory/wiki/index.md');
        expect(result).to.include('Successfully');
        expect(written.map(w => w.uri.toString())).to.deep.equal(['file:///home/test/.theia/workspace-metadata/uuid/memory/wiki/index.md']);
    });

    describe('executable workspace configuration', () => {
        it('leaves a written task definition pending for the user to review instead of applying it', async () => {
            const result = await writeContent('.vscode/tasks.json');

            expect(written).to.be.empty;
            expect(pending.map(element => element.uri.toString())).to.deep.equal(['file:///workspace/.vscode/tasks.json']);
            expect(result).to.include('not applied');
        });

        it('leaves replacements in a launch configuration pending for the user to review instead of applying them', async () => {
            const result = await writeReplacements('.vscode/launch.json');

            expect(written).to.be.empty;
            expect(pending.map(element => element.uri.toString())).to.deep.equal(['file:///workspace/.vscode/launch.json']);
            expect(result).to.include('not applied');
        });
    });
});
