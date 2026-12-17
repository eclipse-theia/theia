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
import { ChatRequest, CommonChatSessionSettings, MutableChatModel, MutableChatRequestModel } from './chat-model.js';

describe('ChatService request queue', () => {
    let chatService: ChatServiceImpl;
    let session: ChatSession;
    /** The requests the agent was invoked with, in order. */
    let invoked: MutableChatRequestModel[];
    /** The common session settings at the time the agent was invoked, in order. */
    let invokedSettings: (CommonChatSessionSettings | undefined)[];

    function createAgent(id: string): ChatAgent {
        return {
            id,
            name: id,
            description: id,
            locations: [ChatAgentLocation.Panel],
            invoke: async (request: MutableChatRequestModel) => {
                invoked.push(request);
                invokedSettings.push(request.session.settings?.commonSettings);
            },
            languageModelRequirements: [],
            tags: [],
            variables: [],
            agentSpecificVariables: [],
            functions: [],
            prompts: []
        };
    }

    const defaultAgent = createAgent('default-agent');
    const otherAgent = createAgent('other-agent');

    beforeEach(() => {
        invoked = [];
        invokedSettings = [];
        const agents = new Map([[defaultAgent.id, defaultAgent], [otherAgent.id, otherAgent]]);
        const container = new Container();
        container.bind(ChatAgentService).toConstantValue({
            getAgent: (id: string) => agents.get(id),
            resolveAgent: () => defaultAgent
        } as unknown as ChatAgentService);
        container.bind(ChatRequestParser).toConstantValue({
            parseChatRequest: async (request: ChatRequest): Promise<ParsedChatRequest> => ({
                request,
                parts: [new ParsedChatRequestTextPart({ start: 0, endExclusive: request.text.length }, request.text)],
                toolRequests: new Map(),
                variables: []
            })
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

    it('drops the queued requests when an edited request is sent', async () => {
        chatService.enqueueRequest(session.id, { text: 'first' });
        chatService.enqueueRequest(session.id, { text: 'second' });
        await settle();

        await chatService.sendRequest(session.id, { text: 'edited', referencedRequestId: invoked[0].id });
        await settle();

        expect(queuedTexts()).to.be.empty;
        expect(invoked[0].response.isCanceled).to.be.true;
        invoked[1].response.complete();
        await settle();
        expect(sentTexts()).to.deep.equal(['first', 'edited']);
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
        model.setSettings({ temperature: 0, commonSettings: { modelId: 'model-a', reasoning: { level: 'high' }, confirmationTimeout: 5 } });
        chatService.enqueueRequest(session.id, { text: 'first' });
        chatService.enqueueRequest(session.id, { text: 'second' });
        model.setSettings({ temperature: 1, commonSettings: { confirmationTimeout: 10 } });
        chatService.enqueueRequest(session.id, { text: 'third' });
        // The other settings are not captured and apply as they are when the request is sent
        model.setSettings({ temperature: 1, commonSettings: { modelId: 'model-b', confirmationTimeout: 10 } });
        await settle();
        invoked[0].response.complete();
        await settle();
        invoked[1].response.complete();
        await settle();

        expect(invokedSettings).to.deep.equal([
            { modelId: 'model-a', reasoning: { level: 'high' }, confirmationTimeout: 10 },
            { modelId: 'model-a', reasoning: { level: 'high' }, confirmationTimeout: 10 },
            { confirmationTimeout: 10 }
        ]);
        expect(session.model.settings).to.deep.equal({ temperature: 1, commonSettings: { confirmationTimeout: 10 } });
    });
});
