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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
const disableJSDOM = enableJSDOM();
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import * as sinon from 'sinon';
import { Container } from '@theia/core/shared/inversify';
import { ChatServiceImpl } from './chat-service.js';
import { bindChatModelPreferencesStub, createChatModelPreferencesStub } from './test/chat-model-preferences-stub.js';
import { ChatAgentService } from './chat-agent-service.js';
import { ChatSessionStore } from './chat-session-store.js';
import { ChatContentDeserializerRegistry } from './chat-content-deserializer.js';
import { ChangeSetElementDeserializerRegistry } from './change-set-element-deserializer.js';
import { ToolInvocationRegistry, AIVariableService } from '@theia/ai-core';
import { ILogger } from '@theia/core';
import { ChatRequestParseOptions, ChatRequestParser } from './chat-request-parser.js';
import { ChatAgent } from './chat-agents.js';
import { MutableChatRequestModel } from './chat-model.js';
import { ParsedChatRequest } from './parsed-chat-request.js';
import { ChatModelPreferences, ChatModelPreferencesFactory } from './chat-model-preferences.js';

disableJSDOM();

describe('ChatServiceImpl', () => {
    let sandbox: sinon.SinonSandbox;
    let chatService: ChatServiceImpl;
    let mockSessionStore: sinon.SinonStubbedInstance<ChatSessionStore>;
    let mockAgentService: sinon.SinonStubbedInstance<ChatAgentService>;
    let mockDeserRegistry: sinon.SinonStubbedInstance<ChatContentDeserializerRegistry>;
    let mockChangeSetDeserRegistry: sinon.SinonStubbedInstance<ChangeSetElementDeserializerRegistry>;
    let mockToolInvocationRegistry: sinon.SinonStubbedInstance<ToolInvocationRegistry>;
    let mockVariableService: sinon.SinonStubbedInstance<AIVariableService>;
    let mockRequestParser: sinon.SinonStubbedInstance<ChatRequestParser>;
    let mockLogger: sinon.SinonStubbedInstance<ILogger>;
    let container: Container;

    beforeEach(() => {
        sandbox = sinon.createSandbox();

        mockSessionStore = {
            storeSessions: sandbox.stub().resolves(),
            readSession: sandbox.stub().resolves(undefined) as never,
            deleteSession: sandbox.stub().resolves() as never,
            clearAllSessions: sandbox.stub().resolves() as never,
            getSessionIndex: sandbox.stub().resolves({}) as never,
            hasPersistedSessions: sandbox.stub().resolves(false) as never
        };

        mockAgentService = {
            getAgent: sandbox.stub().returns(undefined),
            getAgents: sandbox.stub().returns([]),
            resolveAgent: sandbox.stub().returns(undefined)
        } as sinon.SinonStubbedInstance<ChatAgentService>;

        mockDeserRegistry = {
            deserialize: sandbox.stub().resolves([])
        } as sinon.SinonStubbedInstance<ChatContentDeserializerRegistry>;

        mockChangeSetDeserRegistry = {
            deserialize: sandbox.stub().resolves([])
        } as sinon.SinonStubbedInstance<ChangeSetElementDeserializerRegistry>;

        mockToolInvocationRegistry = {
            getFunction: sandbox.stub().returns(undefined)
        } as sinon.SinonStubbedInstance<ToolInvocationRegistry>;

        mockVariableService = {
            resolveVariable: sandbox.stub().resolves(undefined)
        } as sinon.SinonStubbedInstance<AIVariableService>;

        mockRequestParser = {
            parseChatRequest: sandbox.stub().resolves({ parts: [], toolRequests: [], variables: [] })
        } as sinon.SinonStubbedInstance<ChatRequestParser>;

        mockLogger = {
            debug: sandbox.stub(),
            info: sandbox.stub(),
            warn: sandbox.stub(),
            error: sandbox.stub()
        } as sinon.SinonStubbedInstance<ILogger>;

        container = new Container();
        container.bind(ChatServiceImpl).toSelf().inSingletonScope();
        bindChatModelPreferencesStub(container.bind.bind(container));
        container.bind(ChatAgentService).toConstantValue(mockAgentService);
        container.bind(ChatSessionStore).toConstantValue(mockSessionStore);
        container.bind(ChatContentDeserializerRegistry).toConstantValue(mockDeserRegistry);
        container.bind(ChangeSetElementDeserializerRegistry).toConstantValue(mockChangeSetDeserRegistry);
        container.bind(ToolInvocationRegistry).toConstantValue(mockToolInvocationRegistry);
        container.bind(ChatRequestParser).toConstantValue(mockRequestParser);
        container.bind(AIVariableService).toConstantValue(mockVariableService);
        container.bind(ILogger).toConstantValue(mockLogger);

        chatService = container.get(ChatServiceImpl);
    });

    afterEach(() => {
        sandbox.restore();
    });

    describe('sendRequest', () => {
        const parsedRequest: ParsedChatRequest = { request: { text: '/compact' }, parts: [], toolRequests: new Map(), variables: [] };
        let calls: string[];

        function createAgent(handleCommand?: (request: MutableChatRequestModel) => Promise<boolean>): ChatAgent {
            return {
                id: 'TestAgent', name: 'Test Agent', description: '', locations: [], tags: [], variables: [], prompts: [], languageModelRequirements: [],
                agentSpecificVariables: [], functions: [],
                invoke: async (request: MutableChatRequestModel) => {
                    calls.push('invoke');
                    request.response.complete();
                },
                handleCommand: handleCommand && (async (request: MutableChatRequestModel) => {
                    calls.push('handleCommand');
                    return handleCommand(request);
                })
            } as ChatAgent;
        }

        async function send(agent: ChatAgent): Promise<void> {
            mockAgentService.resolveAgent.returns(agent);
            mockRequestParser.parseChatRequest.resolves(parsedRequest);
            const session = chatService.createSession();
            const invocation = await chatService.sendRequest(session.id, { text: '/compact' });
            await invocation?.responseCompleted;
        }

        beforeEach(() => calls = []);

        it('does not call invoke if the agent handles the command', async () => {
            await send(createAgent(async request => {
                request.response.complete();
                return true;
            }));

            expect(calls).to.deep.equal(['handleCommand']);
        });

        it('calls invoke if the agent does not handle the command', async () => {
            await send(createAgent(async () => false));

            expect(calls).to.deep.equal(['handleCommand', 'invoke']);
        });

        it('calls invoke for an agent without handleCommand', async () => {
            await send(createAgent());

            expect(calls).to.deep.equal(['invoke']);
        });

        it('lets the parser resolve commands for the agent that gets the request', async () => {
            const agent = createAgent();

            await send(agent);

            const options = mockRequestParser.parseChatRequest.firstCall.args[3] as ChatRequestParseOptions;
            expect(options.selectAgentId?.(parsedRequest)).to.equal(agent.id);
        });
    });

    describe('deleteSession', () => {
        it('should delete child sessions when deleting a parent session', async () => {
            // Create a parent session
            const parentSession = chatService.createSession();

            // Create a child session by directly setting rootSessionId
            const childSession = chatService.createSession();
            childSession.rootSessionId = parentSession.id;

            // Delete the parent session
            await chatService.deleteSession(parentSession.id);

            // Verify parent session was deleted
            expect(chatService.getSession(parentSession.id)).to.be.undefined;

            // Verify child session was also deleted (cascade delete)
            expect(chatService.getSession(childSession.id)).to.be.undefined;

            // Verify deleteSession was called for both sessions
            expect(mockSessionStore.deleteSession.callCount).to.equal(2);
            expect(mockSessionStore.deleteSession.calledWith(parentSession.id)).to.be.true;
            expect(mockSessionStore.deleteSession.calledWith(childSession.id)).to.be.true;
        });

        it('should handle multiple child sessions', async () => {
            // Create a parent session
            const parentSession = chatService.createSession();

            // Create multiple child sessions
            const child1 = chatService.createSession();
            child1.rootSessionId = parentSession.id;
            const child2 = chatService.createSession();
            child2.rootSessionId = parentSession.id;
            const child3 = chatService.createSession();
            child3.rootSessionId = parentSession.id;

            // Delete the parent session
            await chatService.deleteSession(parentSession.id);

            // Verify all sessions were deleted
            expect(chatService.getSession(parentSession.id)).to.be.undefined;
            expect(chatService.getSession(child1.id)).to.be.undefined;
            expect(chatService.getSession(child2.id)).to.be.undefined;
            expect(chatService.getSession(child3.id)).to.be.undefined;

            // Verify deleteSession was called for all sessions
            expect(mockSessionStore.deleteSession.callCount).to.equal(4);
        });

        it('should not delete sessions without rootSessionId', async () => {
            // Create a standalone session
            const standaloneSession = chatService.createSession();

            // Delete it
            await chatService.deleteSession(standaloneSession.id);

            // Verify only that session was deleted
            expect(chatService.getSession(standaloneSession.id)).to.be.undefined;
            expect(mockSessionStore.deleteSession.callCount).to.equal(1);
        });

        it('should delete persisted-only child sessions that are not loaded in memory', async () => {
            // Parent is in memory; the child exists only in the persisted index (e.g. after a reload).
            const parentSession = chatService.createSession();
            const persistedChildId = 'persisted-child-id';
            mockSessionStore.getSessionIndex.resolves({
                [persistedChildId]: {
                    sessionId: persistedChildId,
                    title: 'Persisted child',
                    saveDate: 0,
                    location: parentSession.model.location,
                    rootSessionId: parentSession.id
                }
            });

            await chatService.deleteSession(parentSession.id);

            // Both the in-memory parent and the persisted-only child are removed from storage.
            expect(mockSessionStore.deleteSession.calledWith(parentSession.id)).to.be.true;
            expect(mockSessionStore.deleteSession.calledWith(persistedChildId)).to.be.true;
        });

        it('should not delete sessions with different rootSessionId', async () => {
            // Create two independent sessions
            const session1 = chatService.createSession();
            const session2 = chatService.createSession();

            // Set session2 as a child of a non-existent session
            session2.rootSessionId = 'non-existent-session-id';

            // Delete session1
            await chatService.deleteSession(session1.id);

            // Verify only session1 was deleted
            expect(chatService.getSession(session1.id)).to.be.undefined;
            expect(chatService.getSession(session2.id)).to.not.be.undefined;
            expect(mockSessionStore.deleteSession.callCount).to.equal(1);
            expect(mockSessionStore.deleteSession.calledWith(session1.id)).to.be.true;
        });
    });

    describe('session preferences', () => {
        let service: ChatServiceImpl;
        let created: ChatModelPreferences[];

        beforeEach(() => {
            created = [];
            const child = container.createChild();
            child.bind(ChatModelPreferencesFactory).toConstantValue(() => {
                const preferences = createChatModelPreferencesStub();
                created.push(preferences);
                return preferences;
            });
            child.bind(ChatServiceImpl).toSelf().inSingletonScope();
            service = child.get(ChatServiceImpl);
        });

        it('gives each new session preferences of its own', () => {
            const session1 = service.createSession();
            const session2 = service.createSession();
            expect(created).to.have.length(2);
            expect(session1.model.preferences).to.equal(created[0]);
            expect(session2.model.preferences).to.equal(created[1]);
        });

        it('disposes the preferences with the session', async () => {
            const session = service.createSession();
            const serviceDispose = sandbox.spy(session.model.preferences.service, 'dispose');
            const layerDispose = sandbox.spy(session.model.preferences.layer, 'dispose');
            await service.deleteSession(session.id);
            expect(serviceDispose.calledOnce).to.be.true;
            expect(layerDispose.calledOnce).to.be.true;
        });
    });
});
