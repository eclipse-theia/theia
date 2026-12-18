// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH.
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

import 'reflect-metadata';

import { expect } from 'chai';
import {
    getTextOfResponse, LanguageModel, LanguageModelMessage, LanguageModelRegistry, LanguageModelRequirement, LanguageModelResponse,
    LanguageModelSelector, LanguageModelService, LanguageModelStreamResponsePart, ServerToolDescriptor, UserRequest
} from '@theia/ai-core';
import { AbstractChatAgent, AbstractStreamParsingChatAgent, ChatAgentLocation } from './chat-agents.js';
import {
    ChatResponseContent,
    ErrorChatResponseContent,
    CompactionChatResponseContent,
    MutableChatModel,
    MutableChatRequestModel,
    ChatModel,
    ChatRequest,
    TextChatResponseContentImpl,
    ThinkingChatResponseContentImpl,
} from './chat-model.js';
import { ParsedChatRequest, ParsedChatRequestTextPart } from './parsed-chat-request.js';
import { FileReadTracker } from './file-read-tracker.js';
import { ChatToolRequestService } from './chat-tool-request-service.js';
import { ILogger } from '@theia/core';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';

class TestChatAgent extends AbstractChatAgent {
    readonly id = 'test-agent';
    readonly name = 'Test Agent';
    readonly languageModelRequirements: LanguageModelRequirement[] = [];
    protected readonly defaultLanguageModelPurpose = 'chat';
    protected override logger: ILogger = new MockLogger();

    protected addContentsToResponse(_response: LanguageModelResponse, _request: MutableChatRequestModel): Promise<void> {
        return Promise.resolve();
    }

    public async exposeGetMessages(model: ChatModel, includeResponseInProgress = false): Promise<LanguageModelMessage[]> {
        return this.getMessages(model, includeResponseInProgress);
    }

    public exposeSendLlmRequest(request: MutableChatRequestModel, languageModel: LanguageModel): Promise<LanguageModelResponse> {
        return this.sendLlmRequest(request, [], [], undefined, languageModel);
    }

    public exposeGetLanguageModelForRequest(request: MutableChatRequestModel, purpose = 'chat'): Promise<LanguageModel> {
        return this.getLanguageModelForRequest(request, purpose);
    }

    public setLanguageModelRegistry(registry: LanguageModelRegistry): void {
        this.languageModelRegistry = registry;
    }

    public exposeAppendExternalFileChangeNotice(request: MutableChatRequestModel, messages: LanguageModelMessage[]): Promise<void> {
        return this.appendExternalFileChangeNotice(request, messages);
    }

    public setFileReadTracker(tracker: FileReadTracker): void {
        this.fileReadTracker = tracker;
    }

}

function createParsedRequest(text: string, request?: Partial<ChatRequest>): ParsedChatRequest {
    return {
        request: { text, ...request },
        parts: [
            new ParsedChatRequestTextPart({ start: 0, endExclusive: text.length }, text)
        ],
        toolRequests: new Map(),
        variables: []
    };
}

describe('AbstractChatAgent.getMessages', () => {

    let agent: TestChatAgent;

    beforeEach(() => {
        agent = new TestChatAgent();
    });

    function addThinkingResponse(request: MutableChatRequestModel, content: string, signature: string): void {
        request.response.response.addContent(new ThinkingChatResponseContentImpl(content, signature));
    }

    function addTextResponse(request: MutableChatRequestModel, text: string): void {
        request.response.response.addContent(new TextChatResponseContentImpl(text));
    }

    it('filters out incomplete thinking blocks (empty signature) from a cancelled stream', async () => {
        const model = new MutableChatModel(ChatAgentLocation.Panel);
        const request = model.addRequest(createParsedRequest('Hello'));

        addThinkingResponse(request, 'Some thinking that was cancelled', '');
        request.response.cancel();

        const messages = await agent.exposeGetMessages(model);

        expect(messages.filter(LanguageModelMessage.isThinkingMessage)).to.have.lengthOf(0);
        // The user text message should still be included
        const userTextMessages = messages
            .filter(LanguageModelMessage.isTextMessage)
            .filter(m => m.actor === 'user');
        expect(userTextMessages).to.have.lengthOf(1);
    });

    it('keeps thinking blocks with a valid signature', async () => {
        const model = new MutableChatModel(ChatAgentLocation.Panel);
        const request = model.addRequest(createParsedRequest('Hello'));

        addThinkingResponse(request, 'Complete thought', 'sig-abc');
        addTextResponse(request, 'Hi there');
        request.response.complete();

        const messages = await agent.exposeGetMessages(model);

        const thinkingMessages = messages.filter(LanguageModelMessage.isThinkingMessage);
        expect(thinkingMessages).to.have.lengthOf(1);
        expect(thinkingMessages[0].thinking).to.equal('Complete thought');
        expect(thinkingMessages[0].signature).to.equal('sig-abc');
    });

    it('filters incomplete thinking but preserves following text content from the same response', async () => {
        const model = new MutableChatModel(ChatAgentLocation.Panel);
        const request = model.addRequest(createParsedRequest('Hello'));

        addThinkingResponse(request, 'Cancelled thought', '');
        addTextResponse(request, 'Partial reply before cancel');
        request.response.cancel();

        const messages = await agent.exposeGetMessages(model);

        expect(messages.filter(LanguageModelMessage.isThinkingMessage)).to.have.lengthOf(0);

        const aiTextMessages = messages
            .filter(LanguageModelMessage.isTextMessage)
            .filter(m => m.actor === 'ai');
        expect(aiTextMessages).to.have.lengthOf(1);
        expect(aiTextMessages[0].text).to.equal('Partial reply before cancel');
    });
});

describe('AbstractChatAgent.invoke reasoning error recovery', () => {
    it('continues the same chat with updated reasoning after an HTTP 400 without replaying the error content', async () => {
        const capturedRequests: UserRequest[] = [];
        const providerError = Object.assign(new Error('HTTP 400: Unsupported reasoning effort: xhigh. Supported values: high.'), { status: 400 });
        const languageModel = { id: 'test-reasoning-model' } as LanguageModel;
        const agent = new class extends TestChatAgent {
            protected override languageModelService = {
                async sendRequest(_model: LanguageModel, request: UserRequest): Promise<LanguageModelResponse> {
                    capturedRequests.push(request);
                    if (request.reasoning?.level === 'xhigh') {
                        throw providerError;
                    }
                    return { text: 'Continued successfully' };
                }
            } as unknown as LanguageModelService;

            protected override chatToolRequestService = {
                getChatToolRequests: () => [],
                toChatToolRequests: () => []
            } as unknown as ChatToolRequestService;

            protected override async addContentsToResponse(response: LanguageModelResponse, request: MutableChatRequestModel): Promise<void> {
                request.response.response.addContent(new TextChatResponseContentImpl(await getTextOfResponse(response)));
            }
        }();
        agent.setLanguageModelRegistry({
            selectLanguageModel: async () => languageModel
        } as unknown as LanguageModelRegistry);
        const model = new MutableChatModel(ChatAgentLocation.Panel);
        try {
            model.setSettings({ commonSettings: { reasoning: { level: 'xhigh' } } });
            const first = model.addRequest(createParsedRequest('First question'));

            await agent.invoke(first);

            expect(first.response.isError).to.equal(true);
            expect(first.response.isComplete).to.equal(true);
            expect(first.response.errorObject).to.equal(providerError);
            expect(first.response.response.content.filter(ErrorChatResponseContent.is)).to.have.lengthOf(1);
            expect(first.response.response.asDisplayString()).to.equal(providerError.message);
            expect(model.status).to.equal('failed');

            model.setSettings({ commonSettings: { reasoning: { level: 'high' } } });
            const second = model.addRequest(createParsedRequest('Continue with supported reasoning'));

            await agent.invoke(second);

            expect(second.response.isError).to.equal(false);
            expect(second.response.isComplete).to.equal(true);
            expect(second.response.response.asString()).to.equal('Continued successfully');
            expect(model.status).to.equal('idle');
            expect(model.getRequests()).to.deep.equal([first, second]);
            expect(capturedRequests).to.have.lengthOf(2);
            expect(capturedRequests.map(request => request.reasoning)).to.deep.equal([{ level: 'xhigh' }, { level: 'high' }]);
            expect(capturedRequests.map(request => request.sessionId)).to.deep.equal([model.id, model.id]);
            expect(capturedRequests.map(request => request.requestId)).to.deep.equal([first.id, second.id]);
            expect(capturedRequests[0].messages).to.deep.equal([{ actor: 'user', type: 'text', text: 'First question' }]);
            expect(capturedRequests[1].messages).to.deep.equal([
                { actor: 'user', type: 'text', text: 'First question' },
                { actor: 'user', type: 'text', text: 'Continue with supported reasoning' }
            ]);
        } finally {
            model.dispose();
        }
    });
});

describe('AbstractChatAgent.sendLlmRequest session metadata', () => {
    for (const parentSessionId of [undefined, 'parent-session']) {
        it(`forwards session metadata for ${parentSessionId ? 'a delegated' : 'a standalone'} chat`, async () => {
            let capturedRequest: UserRequest | undefined;
            const agent = new class extends TestChatAgent {
                protected override languageModelService = {
                    async sendRequest(_model: LanguageModel, request: UserRequest): Promise<LanguageModelResponse> {
                        capturedRequest = request;
                        return { text: '' };
                    }
                } as unknown as LanguageModelService;
            }();
            const model = new MutableChatModel(ChatAgentLocation.Panel);
            model.parentSessionId = parentSessionId;
            try {
                const request = model.addRequest(createParsedRequest('Hello'));
                await agent.exposeSendLlmRequest(request, { id: 'test-model' } as LanguageModel);
                expect(capturedRequest).to.include({ sessionId: model.id, requestId: request.id });
                expect(capturedRequest!.parentSessionId).to.equal(parentSessionId);
            } finally {
                model.dispose();
            }
        });
    }
});

describe('AbstractChatAgent.sendLlmRequest reasoning', () => {
    async function sentReasoning(requestSettings?: ChatRequest['settings']): Promise<UserRequest['reasoning']> {
        let capturedRequest: UserRequest | undefined;
        const agent = new class extends TestChatAgent {
            protected override languageModelService = {
                async sendRequest(_model: LanguageModel, request: UserRequest): Promise<LanguageModelResponse> {
                    capturedRequest = request;
                    return { text: '' };
                }
            } as unknown as LanguageModelService;
        }();
        const model = new MutableChatModel(ChatAgentLocation.Panel);
        try {
            model.setSettings({ commonSettings: { reasoning: { level: 'high' } } });
            const request = model.addRequest(createParsedRequest('Hello', { settings: requestSettings }));
            await agent.exposeSendLlmRequest(request, { id: 'test-model' } as LanguageModel);
            return capturedRequest!.reasoning;
        } finally {
            model.dispose();
        }
    }

    it('sends the reasoning level of the session', async () => {
        expect(await sentReasoning()).to.deep.equal({ level: 'high' });
    });

    it('prefers the reasoning level of the request', async () => {
        expect(await sentReasoning({ reasoning: { level: 'low' } })).to.deep.equal({ level: 'low' });
    });

    it('sends no reasoning level when the request was submitted without one', async () => {
        expect(await sentReasoning({})).to.equal(undefined);
    });
});

describe('AbstractChatAgent.sendLlmRequest server tools', () => {

    const ANTHROPIC_SERVER_TOOLS: ServerToolDescriptor[] = [
        { id: 'web_fetch', name: 'Web Fetch' },
        { id: 'web_search', name: 'Web Search' }
    ];

    function createModel(vendor: string, serverTools?: ServerToolDescriptor[]): LanguageModel {
        return {
            id: `${vendor}/model`,
            vendor,
            status: { status: 'ready' as const },
            serverTools,
            async request(): Promise<LanguageModelResponse> { return { text: '' }; }
        } as unknown as LanguageModel;
    }

    function setup(languageModel: LanguageModel, serverToolSelections?: Record<string, string[]>): { agent: TestChatAgent; captured: () => UserRequest | undefined } {
        const agent = new TestChatAgent();
        let capturedRequest: UserRequest | undefined;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (agent as any).languageModelService = {
            sessions: [],
            onSessionChanged: () => ({ dispose: () => { } }),
            async sendRequest(_model: LanguageModel, sentRequest: UserRequest): Promise<LanguageModelResponse> {
                capturedRequest = sentRequest;
                return { text: '' };
            }
        } as unknown as LanguageModelService;

        const chatModel = new MutableChatModel(ChatAgentLocation.Panel);
        const request = chatModel.addRequest(createParsedRequest('Hello', { serverToolSelections }));
        agent.exposeSendLlmRequest(request, languageModel);
        return { agent, captured: () => capturedRequest };
    }

    it('sends server tools for the selected model vendor, intersected with the model\'s declared tools', () => {
        const model = createModel('anthropic', ANTHROPIC_SERVER_TOOLS);
        const { captured } = setup(model, { anthropic: ['web_fetch', 'unknown_tool'] });
        expect(captured()!.serverTools).to.deep.equal(['web_fetch']);
    });

    it('does not send selections stored for a different vendor', () => {
        const model = createModel('google', [{ id: 'url_context', name: 'URL Context' }]);
        const { captured } = setup(model, { anthropic: ['web_fetch'] });
        expect(captured()!.serverTools).to.equal(undefined);
    });

    it('leaves serverTools undefined when there are no selections', () => {
        const model = createModel('anthropic', ANTHROPIC_SERVER_TOOLS);
        const { captured } = setup(model, undefined);
        expect(captured()!.serverTools).to.equal(undefined);
    });
});

class StreamParsingTestChatAgent extends AbstractStreamParsingChatAgent {
    readonly id = 'stream-test-agent';
    readonly name = 'Stream Test Agent';
    readonly languageModelRequirements: LanguageModelRequirement[] = [];
    protected readonly defaultLanguageModelPurpose = 'chat';
    protected override logger: ILogger = new MockLogger();

    exposeParse(token: LanguageModelStreamResponsePart): ChatResponseContent | ChatResponseContent[] {
        return this.parse(token, undefined as never);
    }
}

describe('AbstractChatAgent.parse compaction', () => {
    it('creates compaction content from a compaction response part', () => {
        const agent = new StreamParsingTestChatAgent();
        const content = agent.exposeParse({ compaction: { provider: 'anthropic', data: { b: 1 }, summary: 's' } });
        expect(ChatResponseContent.is(content)).to.equal(true);
        expect(CompactionChatResponseContent.is(content)).to.equal(true);
        const compaction = content as CompactionChatResponseContent;
        expect(compaction.provider).to.equal('anthropic');
        expect(compaction.data).to.deep.equal({ b: 1 });
        expect(compaction.summary).to.equal('s');
    });
});

describe('AbstractChatAgent.getLanguageModelForRequest', () => {

    const DEFAULT_MODEL = 'default-model';
    const OVERRIDE_MODEL = 'override-model';

    let agent: TestChatAgent;
    let requestedIdentifiers: (string | undefined)[];

    function fakeModel(id: string): LanguageModel {
        return { id } as LanguageModel;
    }

    beforeEach(() => {
        agent = new TestChatAgent();
        agent.languageModelRequirements.push({ purpose: 'chat', identifier: DEFAULT_MODEL });
        requestedIdentifiers = [];
        // Resolve any of the known model ids; anything else (e.g. an unavailable override) resolves to undefined.
        const known = new Set([DEFAULT_MODEL, OVERRIDE_MODEL]);
        agent.setLanguageModelRegistry({
            // Settings-aware selection used for the agent default (fallback) path.
            async selectLanguageModel(request: LanguageModelSelector): Promise<LanguageModel | undefined> {
                requestedIdentifiers.push(request.identifier);
                return request.identifier && known.has(request.identifier) ? fakeModel(request.identifier) : undefined;
            },
            // Direct resolution used for the per-session override path (bypasses agent settings).
            async getReadyLanguageModel(idOrAlias: string): Promise<LanguageModel | undefined> {
                requestedIdentifiers.push(idOrAlias);
                return known.has(idOrAlias) ? fakeModel(idOrAlias) : undefined;
            }
        } as unknown as LanguageModelRegistry);
    });

    function createRequest(modelOverride?: string, requestSettings?: ChatRequest['settings']): MutableChatRequestModel {
        const model = new MutableChatModel(ChatAgentLocation.Panel);
        const request = model.addRequest(createParsedRequest('Hello', { settings: requestSettings }));
        if (modelOverride !== undefined) {
            model.setSettings({ commonSettings: { modelId: modelOverride } });
        }
        return request;
    }

    it('uses the agent default when no session override is set', async () => {
        const resolved = await agent.exposeGetLanguageModelForRequest(createRequest());
        expect(resolved.id).to.equal(DEFAULT_MODEL);
    });

    it('honors the session model override when it resolves', async () => {
        const resolved = await agent.exposeGetLanguageModelForRequest(createRequest(OVERRIDE_MODEL));
        expect(resolved.id).to.equal(OVERRIDE_MODEL);
        // The override id must be the first thing tried.
        expect(requestedIdentifiers[0]).to.equal(OVERRIDE_MODEL);
    });

    it('prefers the model of the request over the session model override', async () => {
        const resolved = await agent.exposeGetLanguageModelForRequest(createRequest('no-such-model', { modelId: OVERRIDE_MODEL }));
        expect(resolved.id).to.equal(OVERRIDE_MODEL);
        expect(requestedIdentifiers[0]).to.equal(OVERRIDE_MODEL);
    });

    it('uses the agent default when the request was submitted without a model override', async () => {
        const resolved = await agent.exposeGetLanguageModelForRequest(createRequest(OVERRIDE_MODEL, {}));
        expect(resolved.id).to.equal(DEFAULT_MODEL);
    });

    it('falls back to the agent default when the session override does not resolve', async () => {
        const resolved = await agent.exposeGetLanguageModelForRequest(createRequest('no-such-model'));
        expect(resolved.id).to.equal(DEFAULT_MODEL);
        // First the unavailable override is attempted, then the agent default.
        expect(requestedIdentifiers).to.deep.equal(['no-such-model', DEFAULT_MODEL]);
    });

    it('throws when neither the override nor the default resolves', async () => {
        agent.languageModelRequirements.length = 0;
        agent.languageModelRequirements.push({ purpose: 'chat', identifier: 'missing-default' });
        let error: Error | undefined;
        try {
            await agent.exposeGetLanguageModelForRequest(createRequest('also-missing'));
        } catch (e) {
            error = e as Error;
        }
        expect(error).to.be.an('error');
    });
});

describe('AbstractChatAgent.appendExternalFileChangeNotice', () => {

    function createAgent(getChangedFiles: () => Promise<string[]>): TestChatAgent {
        const agent = new TestChatAgent();
        agent.setFileReadTracker({
            recordRead: async () => { },
            isStale: async () => false,
            getChangedFiles,
            forceRefresh: async () => []
        });
        return agent;
    }

    function createRequest(): MutableChatRequestModel {
        return new MutableChatModel(ChatAgentLocation.Panel).addRequest(createParsedRequest('Hello'));
    }

    function textsOf(messages: LanguageModelMessage[]): string[] {
        return messages.flatMap(message => message.type === 'text' ? [message.text] : []);
    }

    it('appends a trailing user message listing the changed files', async () => {
        const agent = createAgent(async () => ['/workspace/a.ts', '/workspace/b.ts']);
        const messages: LanguageModelMessage[] = [];

        await agent.exposeAppendExternalFileChangeNotice(createRequest(), messages);

        expect(messages).to.have.lengthOf(1);
        expect(messages[0].actor).to.equal('user');
        expect(textsOf(messages)[0]).to.contain('/workspace/a.ts').and.to.contain('/workspace/b.ts');
    });

    it('appends nothing when no file changed', async () => {
        const agent = createAgent(async () => []);
        const messages: LanguageModelMessage[] = [];

        await agent.exposeAppendExternalFileChangeNotice(createRequest(), messages);

        expect(messages).to.be.empty;
    });

    it('appends nothing when no tracker is bound', async () => {
        const messages: LanguageModelMessage[] = [];

        await new TestChatAgent().exposeAppendExternalFileChangeNotice(createRequest(), messages);

        expect(messages).to.be.empty;
    });

    it('does not fail the request when the changed files cannot be determined', async () => {
        const agent = createAgent(async () => { throw new Error('tracker unavailable'); });
        const messages: LanguageModelMessage[] = [];

        await agent.exposeAppendExternalFileChangeNotice(createRequest(), messages);

        expect(messages).to.be.empty;
    });
});
