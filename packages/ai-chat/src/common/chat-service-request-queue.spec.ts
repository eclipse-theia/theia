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

import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { AIVariableService, ToolInvocationRegistry } from '@theia/ai-core';
import { ILogger } from '@theia/core';
import { ChatServiceImpl, ChatSession, DefaultChatAgentId, PinChatAgent } from './chat-service.js';
import { ChatAgentService } from './chat-agent-service.js';
import { ChatRequestParser } from './chat-request-parser.js';
import { ChatContentDeserializerRegistry, ChatContentDeserializerRegistryImpl, DefaultChatContentDeserializerContribution } from './chat-content-deserializer.js';
import { ChangeSetElementDeserializerRegistry, ChangeSetElementDeserializerRegistryImpl } from './change-set-element-deserializer.js';
import { ChatAgent, ChatAgentLocation } from './chat-agents.js';
import { ParsedChatRequest, ParsedChatRequestTextPart } from './parsed-chat-request.js';
import { ChatRequest, MutableChatModel, MutableChatRequestModel } from './chat-model.js';

describe('ChatService request queue', () => {
    let chatService: ChatServiceImpl;
    let session: ChatSession;
    /** The requests the agent was invoked with, in order. */
    let invoked: MutableChatRequestModel[];

    function createAgent(id: string): ChatAgent {
        return {
            id,
            name: id,
            description: id,
            locations: [ChatAgentLocation.Panel],
            invoke: async (request: MutableChatRequestModel) => { invoked.push(request); },
            languageModelRequirements: [],
            tags: [],
            variables: [],
            agentSpecificVariables: [],
            functions: [],
            prompts: []
        };
    }

    /** A request with this text fails to be sent. */
    const UNPARSABLE = 'unparsable';

    function createParsedRequest(request: ChatRequest): ParsedChatRequest {
        return {
            request,
            parts: [new ParsedChatRequestTextPart({ start: 0, endExclusive: request.text.length }, request.text)],
            toolRequests: new Map(),
            variables: []
        };
    }

    const defaultAgent = createAgent('default-agent');
    const otherAgent = createAgent('other-agent');

    beforeEach(() => {
        invoked = [];
        const agents = new Map([[defaultAgent.id, defaultAgent], [otherAgent.id, otherAgent]]);
        const container = new Container();
        container.bind(ChatAgentService).toConstantValue({
            getAgent: (id: string) => agents.get(id),
            resolveAgent: () => defaultAgent
        } as unknown as ChatAgentService);
        container.bind(ChatRequestParser).toConstantValue({
            parseChatRequest: async (request: ChatRequest): Promise<ParsedChatRequest> => {
                if (request.text === UNPARSABLE) {
                    throw new Error('Cannot parse');
                }
                return createParsedRequest(request);
            }
        } as unknown as ChatRequestParser);
        container.bind(AIVariableService).toConstantValue({ resolveVariable: async () => undefined } as unknown as AIVariableService);
        container.bind(ToolInvocationRegistry).toConstantValue({});
        container.bind(ILogger).toConstantValue({ error: () => { }, warn: () => { }, info: () => { }, debug: () => { } } as unknown as ILogger);
        container.bind(DefaultChatAgentId).toConstantValue({ id: defaultAgent.id });
        container.bind(PinChatAgent).toConstantValue(true);
        const contentRegistry = new ChatContentDeserializerRegistryImpl();
        new DefaultChatContentDeserializerContribution().registerDeserializers(contentRegistry);
        container.bind(ChatContentDeserializerRegistry).toConstantValue(contentRegistry);
        container.bind(ChangeSetElementDeserializerRegistry).toConstantValue(new ChangeSetElementDeserializerRegistryImpl());
        container.bind(ChatServiceImpl).toSelf().inSingletonScope();

        chatService = container.get(ChatServiceImpl);
        session = chatService.createSession(ChatAgentLocation.Panel);
    });

    /** Lets the background dispatching run. */
    async function settle(): Promise<void> {
        for (let i = 0; i < 10; i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }

    function sentTexts(): string[] {
        return invoked.map(request => request.request.text);
    }

    function queuedTexts(): string[] {
        return chatService.getRequestQueue(session.id)!.items.map(item => item.request.text);
    }

    it('sends a queued request right away if the session is free', async () => {
        chatService.enqueueRequest(session.id, { text: 'first' });
        await settle();

        expect(sentTexts()).to.deep.equal(['first']);
        expect(queuedTexts()).to.be.empty;
    });

    it('sends the queued requests one after the other once the running one has completed', async () => {
        chatService.enqueueRequest(session.id, { text: 'first' });
        chatService.enqueueRequest(session.id, { text: 'second' });
        chatService.enqueueRequest(session.id, { text: 'third' });
        await settle();
        expect(sentTexts()).to.deep.equal(['first']);
        expect(queuedTexts()).to.deep.equal(['second', 'third']);

        invoked[0].response.complete();
        await settle();
        expect(sentTexts()).to.deep.equal(['first', 'second']);

        invoked[1].response.complete();
        await settle();
        expect(sentTexts()).to.deep.equal(['first', 'second', 'third']);
    });

    it('pauses the queue when the running request is canceled and resumes it with the next message', async () => {
        chatService.enqueueRequest(session.id, { text: 'first' });
        chatService.enqueueRequest(session.id, { text: 'second' });
        await settle();

        invoked[0].cancel();
        await settle();
        expect(chatService.getRequestQueue(session.id)!.paused).to.be.true;
        expect(sentTexts()).to.deep.equal(['first']);

        chatService.enqueueRequest(session.id, { text: 'third' });
        await settle();
        expect(sentTexts()).to.deep.equal(['first', 'second']);
        expect(queuedTexts()).to.deep.equal(['third']);
    });

    it('keeps the queue when a failed request is retried and continues after it', async () => {
        chatService.enqueueRequest(session.id, { text: 'first' });
        chatService.enqueueRequest(session.id, { text: 'second' });
        await settle();

        invoked[0].response.error(new Error('failed'));
        await settle();
        expect(chatService.getRequestQueue(session.id)!.paused).to.be.true;

        await chatService.sendRequest(session.id, { text: 'first' });
        await settle();
        expect(sentTexts()).to.deep.equal(['first', 'first']);
        expect(queuedTexts()).to.deep.equal(['second']);

        invoked[1].response.complete();
        await settle();
        expect(sentTexts()).to.deep.equal(['first', 'first', 'second']);
    });

    it('keeps the queue when a failed edited request is retried', async () => {
        chatService.enqueueRequest(session.id, { text: 'first' });
        await settle();
        invoked[0].response.complete();
        const edited: ChatRequest = { text: 'edited', referencedRequestId: invoked[0].id };
        await chatService.sendRequest(session.id, edited);
        chatService.enqueueRequest(session.id, { text: 'second' });
        await settle();

        invoked[1].response.error(new Error('failed'));
        await settle();
        // The retried request still refers to the request it was an edit of
        await chatService.sendRequest(session.id, edited);
        await settle();
        expect(queuedTexts()).to.deep.equal(['second']);

        invoked[2].response.complete();
        await settle();
        expect(sentTexts()).to.deep.equal(['first', 'edited', 'edited', 'second']);
    });

    it('does not run a queued request alongside a request sent while it was being sent', async () => {
        chatService.enqueueRequest(session.id, { text: 'queued' });
        // Sent before the queued request has been added to the session
        const direct = chatService.sendRequest(session.id, { text: 'direct' });
        await direct;
        await settle();

        expect(sentTexts()).to.deep.equal(['queued', 'direct']);
        expect(invoked[0].response.isCanceled).to.be.true;
        expect(invoked[1].response.isComplete).to.be.false;
    });

    it('sends a queued request to the agent pinned when it was queued', async () => {
        session.pinnedAgent = otherAgent;
        chatService.enqueueRequest(session.id, { text: 'first' });
        session.pinnedAgent = defaultAgent;
        chatService.enqueueRequest(session.id, { text: 'second' });
        await settle();
        invoked[0].response.complete();
        await settle();

        expect(invoked.map(request => request.agentId)).to.deep.equal([otherAgent.id, defaultAgent.id]);
    });

    it('sends a queued request with the model and reasoning level selected when it was queued', async () => {
        const model = session.model as MutableChatModel;
        model.setSettings({ commonSettings: { modelId: 'model-a', reasoning: { level: 'high' } } });
        chatService.enqueueRequest(session.id, { text: 'first' });
        model.setSettings({ commonSettings: {} });
        chatService.enqueueRequest(session.id, { text: 'second' });
        const selectedLater = { commonSettings: { modelId: 'model-b' } };
        model.setSettings(selectedLater);
        await settle();
        invoked[0].response.complete();
        await settle();

        expect(invoked.map(request => request.request.settings)).to.deep.equal([
            { modelId: 'model-a', reasoning: { level: 'high' } },
            { modelId: undefined, reasoning: undefined }
        ]);
        // The selection of the session is left alone
        expect(session.model.settings).to.equal(selectedLater);
    });

    it('keeps the model and reasoning level a queued request brings along', async () => {
        (session.model as MutableChatModel).setSettings({ commonSettings: { modelId: 'model-a' } });
        chatService.enqueueRequest(session.id, { text: 'first', settings: { modelId: 'model-b' } });
        await settle();

        expect(invoked[0].request.settings).to.deep.equal({ modelId: 'model-b' });
    });

    it('tells whoever queued a request once it has been sent', async () => {
        const first = chatService.enqueueRequest(session.id, { text: 'first' });
        const second = chatService.enqueueRequest(session.id, { text: 'second' });
        let secondSent = false;
        second.then(() => secondSent = true);
        await settle();

        expect(await (await first)?.requestCompleted).to.equal(invoked[0]);
        expect(secondSent).to.be.false;

        invoked[0].response.complete();
        await settle();

        expect(await (await second)?.requestCompleted).to.equal(invoked[1]);
    });

    it('resolves without an invocation for a request removed from the queue', async () => {
        chatService.enqueueRequest(session.id, { text: 'first' });
        const removed = chatService.enqueueRequest(session.id, { text: 'removed' });
        const cleared = chatService.enqueueRequest(session.id, { text: 'cleared' });
        await settle();
        const queue = chatService.getRequestQueue(session.id)!;
        queue.remove(queue.items[0].id);
        queue.clear();

        expect(await removed).to.be.undefined;
        expect(await cleared).to.be.undefined;
    });

    it('rejects for a request that could not be sent and continues with the next one', async () => {
        chatService.enqueueRequest(session.id, { text: 'first' });
        const failing = chatService.enqueueRequest(session.id, { text: UNPARSABLE });
        chatService.enqueueRequest(session.id, { text: 'third' });
        await settle();
        invoked[0].response.complete();
        await settle();

        let error: Error | undefined;
        await failing.catch(e => error = e);
        expect(error?.message).to.equal('Cannot parse');
        expect(sentTexts()).to.deep.equal(['first', 'third']);
    });
});
