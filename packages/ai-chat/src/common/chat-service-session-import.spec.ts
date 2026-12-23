// *****************************************************************************
// Copyright (C) 2026 Safi Seid-Ahmad, K2view and others.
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
import { ChatServiceImpl, ChatSession } from './chat-service.js';
import { ChatSessionStore, ChatSessionIndex, ChatModelWithMetadata } from './chat-session-store.js';
import { ChatAgentService } from './chat-agent-service.js';
import { ChatRequestParser } from './chat-request-parser.js';
import { AIVariableService, ToolInvocationRegistry } from '@theia/ai-core';
import { ILogger, URI } from '@theia/core';
import { ChatContentDeserializerRegistry, ChatContentDeserializerRegistryImpl, DefaultChatContentDeserializerContribution } from './chat-content-deserializer.js';
import { ChangeSetElementDeserializerRegistry, ChangeSetElementDeserializerRegistryImpl } from './change-set-element-deserializer.js';
import { ParsedChatRequest, ParsedChatRequestTextPart } from './parsed-chat-request.js';
import { ChatAgentLocation } from './chat-agents.js';
import { ChatModel, MutableChatModel, MutableChatRequestModel } from './chat-model.js';
import { ChangeSetElement } from './change-set.js';
import { CHAT_DATA_VERSION, ChatSessionImportInfo, SerializableChangeSetElement, SerializedChatData } from './chat-model-serialization.js';

describe('ChatService Session Import', () => {

    class MockChatSessionStore implements ChatSessionStore {
        public stored: ChatModelWithMetadata[][] = [];
        public index: ChatSessionIndex = {};
        public sessions: Record<string, SerializedChatData> = {};
        public failStore = false;
        public deleted: string[] = [];

        async storeSessions(...sessions: Array<ChatModel | ChatModelWithMetadata>): Promise<void> {
            if (this.failStore) {
                throw new Error('store failed');
            }
            this.stored.push(sessions as ChatModelWithMetadata[]);
        }

        async readSession(sessionId: string): Promise<SerializedChatData | undefined> {
            return this.sessions[sessionId];
        }

        async deleteSession(sessionId: string): Promise<void> {
            this.deleted.push(sessionId);
        }

        async clearAllSessions(): Promise<void> { }

        async getSessionIndex(): Promise<ChatSessionIndex> {
            return this.index;
        }

        async hasPersistedSessions(): Promise<boolean> {
            return Object.keys(this.index).length > 0;
        }

        async setSessionTitle(sessionId: string, title: string): Promise<void> { }
    }

    class MockChatAgentService {
        private readonly testAgent = {
            id: 'test-agent',
            name: 'Test Agent',
            invoke: (): Promise<void> => Promise.resolve()
        };

        readonly onDidChangeAgents = { dispose: () => { } };
        readonly onDefaultAgentChanged = { dispose: () => { } };

        getAgent(id: string): typeof this.testAgent | undefined {
            return id === 'test-agent' ? this.testAgent : undefined;
        }
        getAgents(): typeof this.testAgent[] {
            return [this.testAgent];
        }
        resolveAgent(): typeof this.testAgent {
            return this.testAgent;
        }
    }

    class MockChatRequestParser {
        parseChatRequest(): Promise<ParsedChatRequest> {
            return Promise.resolve({
                request: { text: 'test' },
                parts: [new ParsedChatRequestTextPart({ start: 0, endExclusive: 4 }, 'test')],
                toolRequests: new Map(),
                variables: []
            });
        }
    }

    class MockAIVariableService {
        resolveVariables(): Promise<unknown[]> {
            return Promise.resolve([]);
        }
    }

    class MockLogger {
        error(): void { }
        warn(): void { }
        info(): void { }
        debug(): void { }
    }

    const mockToolInvocationRegistry: ToolInvocationRegistry = {
        registerTool: () => { },
        unregisterTool: () => { },
        getFunction: () => undefined,
        getFunctions: () => [],
        getAllFunctions: () => [],
        unregisterAllTools: () => { },
        onDidChange: () => ({ dispose: () => { } })
    };

    /** `changeSetElements.deserialize`, if given, deserializes change set elements of the kinds `custom` and `generic`. */
    function createChatService(sessionStore: ChatSessionStore,
        changeSetElements?: { deserialize: (serialized: SerializableChangeSetElement) => ChangeSetElement }): ChatServiceImpl {
        const container = new Container();
        container.bind(ChatSessionStore).toConstantValue(sessionStore);
        container.bind(ChatAgentService).toConstantValue(new MockChatAgentService() as unknown as ChatAgentService);
        container.bind(ChatRequestParser).toConstantValue(new MockChatRequestParser() as unknown as ChatRequestParser);
        container.bind(AIVariableService).toConstantValue(new MockAIVariableService() as unknown as AIVariableService);
        container.bind(ILogger).toConstantValue(new MockLogger() as unknown as ILogger);
        container.bind(ToolInvocationRegistry).toConstantValue(mockToolInvocationRegistry);
        const contentRegistry = new ChatContentDeserializerRegistryImpl();
        new DefaultChatContentDeserializerContribution().registerDeserializers(contentRegistry);
        container.bind(ChatContentDeserializerRegistry).toConstantValue(contentRegistry);
        const changeSetRegistry = new ChangeSetElementDeserializerRegistryImpl();
        if (changeSetElements) {
            changeSetRegistry.register({ kind: 'custom', deserialize: changeSetElements.deserialize });
            changeSetRegistry.register({ kind: 'generic', deserialize: changeSetElements.deserialize });
        }
        container.bind(ChangeSetElementDeserializerRegistry).toConstantValue(changeSetRegistry);
        container.bind(ChatServiceImpl).toSelf().inSingletonScope();
        return container.get(ChatServiceImpl);
    }

    async function expectRejected(promise: Promise<unknown>): Promise<Error> {
        try {
            await promise;
        } catch (error) {
            return error as Error;
        }
        throw new Error('expected the promise to be rejected');
    }

    async function serializeNewSession(): Promise<SerializedChatData> {
        const sourceService = createChatService(new MockChatSessionStore());
        const sourceSession = sourceService.createSession(ChatAgentLocation.Panel);
        await sourceService.sendRequest(sourceSession.id, { text: 'Test' });
        return {
            version: CHAT_DATA_VERSION,
            model: sourceSession.model.toSerializable(),
            saveDate: 1000
        };
    }

    const importedFrom: ChatSessionImportInfo = {
        applicationName: 'Source App',
        applicationVersion: '1.2.3',
        exportDate: '2026-12-02T12:15:30.000Z',
        originalSessionId: 'old-id'
    };

    let store: MockChatSessionStore;
    let chatService: ChatServiceImpl;
    let serialized: SerializedChatData;
    let otherSerialized: SerializedChatData;

    beforeEach(async () => {
        serialized = await serializeNewSession();
        otherSerialized = await serializeNewSession();
        store = new MockChatSessionStore();
        chatService = createChatService(store);
    });

    describe('getSerializedSessionTree', () => {
        it('serializes a loaded session from its current state', async () => {
            const session = chatService.createSession(ChatAgentLocation.Panel);
            await chatService.sendRequest(session.id, { text: 'Test' });
            const [data] = await chatService.getSerializedSessionTree(session.id);
            expect(data.version).to.equal(CHAT_DATA_VERSION);
            expect(data.model.sessionId).to.equal(session.id);
            expect(data.model.requests).to.have.lengthOf(1);
        });

        it('includes delegated sessions that are only persisted, the given session first', async () => {
            const root = chatService.createSession(ChatAgentLocation.Panel);
            await chatService.sendRequest(root.id, { text: 'Test' });
            const child = { ...serialized, parentSessionId: root.id, rootSessionId: root.id, model: { ...serialized.model, sessionId: 'c1' } };
            const grandchild = { ...otherSerialized, parentSessionId: 'c1', rootSessionId: root.id, model: { ...otherSerialized.model, sessionId: 'c2' } };
            store.sessions = { c1: child, c2: grandchild };
            store.index = {
                c1: { sessionId: 'c1', title: 'c1', saveDate: 1, location: ChatAgentLocation.Panel, parentSessionId: root.id, rootSessionId: root.id },
                c2: { sessionId: 'c2', title: 'c2', saveDate: 1, location: ChatAgentLocation.Panel, parentSessionId: 'c1', rootSessionId: root.id }
            };

            const tree = await chatService.getSerializedSessionTree(root.id);
            expect(tree.map(d => d.model.sessionId)).to.have.members([root.id, 'c1', 'c2']);
            expect(tree).to.have.lengthOf(3);
            expect(tree[0].model.sessionId).to.equal(root.id);
        });

        it('rejects for an unknown session', async () => {
            await expectRejected(chatService.getSerializedSessionTree('missing'));
        });
    });

    describe('importSessions', () => {
        it('registers and stores imported sessions without touching existing ones', async () => {
            const existing = chatService.createSession(ChatAgentLocation.Panel);
            const [imported] = await chatService.importSessions([{ ...serialized, importedFrom, pinnedAgentId: 'agent-that-does-not-exist' }]);
            expect(imported.id).to.equal(serialized.model.sessionId);
            expect(imported.importedFrom).to.deep.equal(importedFrom);
            expect(imported.pinnedAgent).to.be.undefined;
            expect(imported.model.getRequests()).to.have.lengthOf(1);
            expect(chatService.getSession(existing.id)).to.equal(existing);
            expect(store.stored.at(-1)!.map(s => s.model.id)).to.deep.equal([imported.id]);
            expect(store.stored.at(-1)![0].importedFrom).to.deep.equal(importedFrom);
            expect(store.stored.at(-1)![0].lastInteraction).to.equal(serialized.saveDate);
        });

        it('rejects a session ID that already exists and registers nothing', async () => {
            const existing = chatService.createSession(ChatAgentLocation.Panel);
            const before = chatService.getSessions().length;
            await expectRejected(chatService.importSessions([otherSerialized, { ...serialized, model: { ...serialized.model, sessionId: existing.id } }]));
            expect(chatService.getSessions()).to.have.lengthOf(before);
            expect(store.stored).to.have.lengthOf(0);
        });

        it('rejects a session ID that is only in the persisted index', async () => {
            store.index = {
                [serialized.model.sessionId]: { sessionId: serialized.model.sessionId, title: 't', saveDate: 1, location: ChatAgentLocation.Panel }
            };
            await expectRejected(chatService.importSessions([serialized]));
            expect(chatService.getSessions()).to.have.lengthOf(0);
        });

        it('rejects duplicate session IDs within the given sessions', async () => {
            await expectRejected(chatService.importSessions([serialized, serialized]));
            expect(chatService.getSessions()).to.have.lengthOf(0);
        });

        it('unregisters the imported sessions when storing fails and rethrows the error', async () => {
            store.failStore = true;
            const events: string[] = [];
            chatService.onSessionEvent(e => events.push(e.type));
            const error = await expectRejected(chatService.importSessions([serialized]));
            expect(error.message).to.equal('store failed');
            expect(chatService.getSession(serialized.model.sessionId)).to.be.undefined;
            expect(events).to.deep.equal(['created', 'deleted']);
        });

        it('deletes every session of the batch from the store when storing fails, and rethrows the original error', async () => {
            const storeError = new Error('store failed after writing one session');
            store.storeSessions = async () => { throw storeError; };
            store.deleteSession = async (id: string) => {
                store.deleted.push(id);
                if (id === serialized.model.sessionId) {
                    throw new Error('delete failed');
                }
            };
            const error = await expectRejected(chatService.importSessions([serialized, otherSerialized]));
            expect(error).to.equal(storeError);
            expect(store.deleted).to.have.members([serialized.model.sessionId, otherSerialized.model.sessionId]);
            expect(chatService.getSessions()).to.have.lengthOf(0);
        });

        it('returns an empty array for no sessions without calling the store', async () => {
            let calls = 0;
            store.getSessionIndex = async () => { calls++; return {}; };
            store.storeSessions = async () => { calls++; };
            expect(await chatService.importSessions([])).to.deep.equal([]);
            expect(calls).to.equal(0);
        });

        it('disposes the model of a session whose restore fails', async () => {
            const disposed: string[] = [];
            const original = MutableChatModel.prototype.dispose;
            MutableChatModel.prototype.dispose = function (this: MutableChatModel): void {
                disposed.push(this.id);
                original.call(this);
            };
            try {
                const failing = createChatService(store, {
                    deserialize: () => { throw new Error('restore failed'); }
                });
                const broken: SerializedChatData = {
                    ...otherSerialized,
                    model: {
                        ...otherSerialized.model,
                        requests: [{ ...otherSerialized.model.requests[0], changeSet: { title: 't', elements: [{ uri: 'file:///a' }] } }]
                    }
                };
                const error = await expectRejected(failing.importSessions([serialized, broken]));
                expect(error.message).to.equal('restore failed');
                expect(disposed).to.have.members([serialized.model.sessionId, otherSerialized.model.sessionId]);
                expect(failing.getSessions()).to.have.lengthOf(0);
                expect(store.stored).to.have.lengthOf(0);
            } finally {
                MutableChatModel.prototype.dispose = original;
            }
        });
    });

    describe('saveSession', () => {
        it('passes the import information to the store', async () => {
            const [imported] = await chatService.importSessions([{ ...serialized, importedFrom }]);
            store.stored = [];
            await (chatService as unknown as { saveSession(id: string): Promise<void> }).saveSession(imported.id);
            expect(store.stored).to.have.lengthOf(1);
            expect(store.stored[0][0].importedFrom).to.deep.equal(importedFrom);
        });
    });

    describe('read-only change set elements', () => {
        const withChangeSet = (data: SerializedChatData, elements: SerializableChangeSetElement[]): SerializedChatData => ({
            ...data,
            model: {
                ...data.model,
                requests: [{ ...data.model.requests[0], changeSet: { title: 'changes', elements } }]
            }
        });

        let applied: string[];

        /** A deserializer of an adopter that ignores the read-only flag. */
        const ignoringDeserializer = (element: SerializableChangeSetElement): ChangeSetElement => ({
            uri: new URI(element.uri),
            name: element.name,
            apply: async () => { applied.push('apply'); },
            revert: async () => { applied.push('revert'); },
            toSerializable: () => ({ kind: 'custom', uri: element.uri, name: element.name })
        });

        beforeEach(() => {
            applied = [];
        });

        const restoredElements = (session: ChatSession): ChangeSetElement[] => (session.model.getRequests()[0] as MutableChatRequestModel).changeSet!.getElements();

        it('makes an element of any kind read-only when the serialized element is read-only', async () => {
            const service = createChatService(store, { deserialize: ignoringDeserializer });
            const [imported] = await service.importSessions([withChangeSet(serialized, [{ kind: 'custom', uri: 'file:///a', name: 'a', readOnly: true }])]);
            const [element] = restoredElements(imported);
            expect(element.readOnly).to.be.true;
            expect(element.apply).to.be.undefined;
            expect(element.revert).to.be.undefined;
            expect(element.name).to.equal('a');
            expect(element.uri.toString()).to.equal('file:///a');
            expect(element.toSerializable?.()).to.deep.equal({ kind: 'custom', uri: 'file:///a', name: 'a', readOnly: true });
            expect(applied).to.be.empty;
        });

        it('leaves an element that is not read-only as it is', async () => {
            const service = createChatService(store, { deserialize: ignoringDeserializer });
            const [imported] = await service.importSessions([withChangeSet(serialized, [{ kind: 'custom', uri: 'file:///a', name: 'a' }])]);
            const [element] = restoredElements(imported);
            expect(element.readOnly).to.be.undefined;
            await element.apply!();
            expect(applied).to.deep.equal(['apply']);
            expect(element.toSerializable?.()).to.deep.equal({ kind: 'custom', uri: 'file:///a', name: 'a' });
        });

        it('keeps the read-only flag on the fallback element of an unknown kind', async () => {
            const [imported] = await chatService.importSessions([withChangeSet(serialized, [{ kind: 'unknown', uri: 'file:///a', readOnly: true }])]);
            const [element] = restoredElements(imported);
            expect(element.readOnly).to.be.true;
            expect(element.toSerializable?.().readOnly).to.be.true;
        });

        it('serializes the fallback element of an unknown kind without the flag when it is not read-only', async () => {
            const [imported] = await chatService.importSessions([withChangeSet(serialized, [{ kind: 'unknown', uri: 'file:///a' }])]);
            const [element] = restoredElements(imported);
            expect(element.readOnly).to.not.equal(true);
            expect(element.toSerializable?.()).to.not.have.property('readOnly');
        });
    });
});
