// *****************************************************************************
// Copyright (C) 2024 EclipseSource GmbH.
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
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Partially copied from https://github.com/microsoft/vscode/blob/a2cab7255c0df424027be05d58e1b7b941f4ea60/src/vs/workbench/contrib/chat/common/chatService.ts

import { AIVariableResolutionRequest, AIVariableService, ResolvedAIContextVariable, ToolInvocationRegistry, ToolRequest } from '@theia/ai-core';
import { Emitter, Event, ILogger, URI, generateUuid } from '@theia/core';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { inject, injectable, optional, named } from '@theia/core/shared/inversify';
import { ChatAgentService, DefaultChatAgentId, FallbackChatAgentId } from './chat-agent-service.js';
import { ChatAgent, ChatAgentLocation, ChatSessionContext } from './chat-agents.js';
import {
    ChangeSetElement,
    ChangeSetImpl,
    ChatContext,
    ChatModel,
    ChatRequest,
    ChatRequestModel,
    ChatResponseModel,
    ErrorChatResponseModel,
    MutableChatModel,
    MutableChatRequestModel,
} from './chat-model.js';
import { ChatRequestParser } from './chat-request-parser.js';
import { ChatSessionNamingService } from './chat-session-naming-service.js';
import { ParsedChatRequest, ParsedChatRequestAgentPart } from './parsed-chat-request.js';
import { ChatModelWithMetadata, ChatSessionIndex, ChatSessionStore } from './chat-session-store.js';
import { ChatContentDeserializerRegistry } from './chat-content-deserializer.js';
import { ChangeSetDeserializationContext, ChangeSetElementDeserializerRegistry } from './change-set-element-deserializer.js';
import {
    CHAT_DATA_VERSION, ChatSessionImportInfo, SerializableChangeSetElement, SerializedChatData, SerializedChatModel, SerializableParsedRequest
} from './chat-model-serialization.js';
import debounce from '@theia/core/shared/lodash.debounce';

// Re-export for backward compatibility
export { DefaultChatAgentId, FallbackChatAgentId };

/**
 * Error with which {@link ChatRequestInvocation.requestCompleted} and
 * {@link ChatRequestInvocation.responseCreated} are rejected when no chat agent is available
 * to handle the request.
 */
export class NoChatAgentError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'NoChatAgentError';
    }

    static is(error: unknown): error is NoChatAgentError {
        return error instanceof Error && error.name === 'NoChatAgentError';
    }
}

export interface ChatRequestInvocation {
    /**
     * Promise which completes once the request preprocessing is complete.
     * Rejected with a {@link NoChatAgentError} when no agent is available to handle the request.
     */
    requestCompleted: Promise<ChatRequestModel>;
    /**
     * Promise which completes once a response is expected to arrive.
     * Rejected with a {@link NoChatAgentError} when no agent is available to handle the request.
     */
    responseCreated: Promise<ChatResponseModel>;
    /**
     * Promise which completes once the response is complete.
     * In the no-agent case it resolves with the error response model instead of rejecting.
     */
    responseCompleted: Promise<ChatResponseModel>;
}

export interface ChatSession {
    id: string;
    title?: string;
    lastInteraction?: Date;
    model: ChatModel;
    isActive: boolean;
    pinnedAgent?: ChatAgent;
    /** ID of the root session in the delegation chain. For delegated sessions, this points to the topmost session where task contexts are stored. */
    rootSessionId?: string;
    /** ID of the immediate parent session that delegated this one. Undefined for top-level sessions. */
    parentSessionId?: string;
    /** Set when the session was imported from an exported archive. */
    importedFrom?: ChatSessionImportInfo;
}

export interface ActiveSessionChangedEvent {
    type: 'activeChange';
    sessionId: string | undefined;
    focus?: boolean;
}

export function isActiveSessionChangedEvent(obj: unknown): obj is ActiveSessionChangedEvent {
    // eslint-disable-next-line no-null/no-null
    return typeof obj === 'object' && obj !== null && 'type' in obj && obj.type === 'activeChange';
}

export interface SessionCreatedEvent {
    type: 'created';
    sessionId: string;
}

export function isSessionCreatedEvent(obj: unknown): obj is SessionCreatedEvent {
    // eslint-disable-next-line no-null/no-null
    return typeof obj === 'object' && obj !== null && 'type' in obj && obj.type === 'created';
}

export interface SessionDeletedEvent {
    type: 'deleted';
    sessionId: string;
}

export function isSessionDeletedEvent(obj: unknown): obj is SessionDeletedEvent {
    // eslint-disable-next-line no-null/no-null
    return typeof obj === 'object' && obj !== null && 'type' in obj && obj.type === 'deleted';
}

export interface SessionRenamedEvent {
    type: 'renamed';
    sessionId: string;
}

export interface SessionOptions {
    focus?: boolean;
}

export const PinChatAgent = Symbol('PinChatAgent');
export type PinChatAgent = boolean;

export const ChatService = Symbol('ChatService');
export const ChatServiceFactory = Symbol('ChatServiceFactory');
export interface ChatService {
    onSessionEvent: Event<ActiveSessionChangedEvent | SessionCreatedEvent | SessionDeletedEvent | SessionRenamedEvent>

    getSession(id: string): ChatSession | undefined;
    getSessions(): ChatSession[];
    createSession(location?: ChatAgentLocation, options?: SessionOptions, pinnedAgent?: ChatAgent): ChatSession;
    deleteSession(sessionId: string): Promise<void>;
    renameSession(sessionId: string, title: string): Promise<void>;
    getActiveSession(): ChatSession | undefined;
    setActiveSession(sessionId: string, options?: SessionOptions): void;

    sendRequest(
        sessionId: string,
        request: ChatRequest
    ): Promise<ChatRequestInvocation | undefined>;

    deleteChangeSet(sessionId: string): void;
    deleteChangeSetElement(sessionId: string, uri: URI): void;

    cancelRequest(sessionId: string, requestId: string): Promise<void>;

    getAgent(parsedRequest: ParsedChatRequest, session: ChatSession): ChatAgent | undefined;

    /**
     * Get an existing session or restore from storage
     */
    getOrRestoreSession(sessionId: string): Promise<ChatSession | undefined>;
    /**
     * Get all persisted session metadata.
     * Note: This may trigger storage initialization if not already initialized.
     */
    getPersistedSessions(): Promise<ChatSessionIndex>;
    /**
     * Check if there are persisted sessions available.
     */
    hasPersistedSessions(): Promise<boolean>;
    /**
     * Serialized data of the given session followed by all sessions below it in the delegation chain.
     * Loaded sessions are serialized from their current state, others are read from the session store.
     * Rejects if the session does not exist.
     */
    getSerializedSessionTree(sessionId: string): Promise<SerializedChatData[]>;
    /**
     * Registers the given sessions as new sessions and stores them. The data must already carry the
     * session IDs to use; a session ID that is already known is rejected. Either all sessions are
     * registered or none; rejects if storing fails.
     */
    importSessions(sessions: SerializedChatData[]): Promise<ChatSession[]>;
}

interface ChatSessionInternal extends ChatSession {
    model: MutableChatModel;
}

@injectable()
export class ChatServiceImpl implements ChatService {
    protected readonly onSessionEventEmitter = new Emitter<ActiveSessionChangedEvent | SessionCreatedEvent | SessionDeletedEvent | SessionRenamedEvent>();
    onSessionEvent = this.onSessionEventEmitter.event;

    @inject(ChatAgentService)
    protected chatAgentService: ChatAgentService;

    @inject(ChatSessionNamingService) @optional()
    protected chatSessionNamingService: ChatSessionNamingService | undefined;

    @inject(PinChatAgent) @optional()
    protected pinChatAgent: boolean | undefined;

    @inject(ChatRequestParser)
    protected chatRequestParser: ChatRequestParser;

    @inject(AIVariableService)
    protected variableService: AIVariableService;

    @inject(ILogger) @named('ai-chat:ChatServiceImpl')
    protected readonly logger: ILogger;

    @inject(ChatSessionStore) @optional()
    protected sessionStore: ChatSessionStore | undefined;

    @inject(ChatContentDeserializerRegistry)
    protected deserializerRegistry: ChatContentDeserializerRegistry;

    @inject(ChangeSetElementDeserializerRegistry)
    protected changeSetElementDeserializerRegistry: ChangeSetElementDeserializerRegistry;

    @inject(ToolInvocationRegistry)
    protected toolInvocationRegistry: ToolInvocationRegistry;

    protected _sessions: ChatSessionInternal[] = [];

    /** In-flight session restores by id, so concurrent requests for the same session share one restore. */
    protected readonly pendingSessionRestores = new Map<string, Promise<ChatSession | undefined>>();

    getSessions(): ChatSessionInternal[] {
        return [...this._sessions];
    }

    getSession(id: string): ChatSessionInternal | undefined {
        return this._sessions.find(session => session.id === id);
    }

    createSession(location = ChatAgentLocation.Panel, options?: SessionOptions, pinnedAgent?: ChatAgent): ChatSession {
        const model = new MutableChatModel(location);
        const session: ChatSessionInternal = {
            id: model.id,
            lastInteraction: new Date(),
            model,
            isActive: true,
            pinnedAgent
        };
        this._sessions.push(session);
        this.setupAutoSaveForSession(session);
        this.setActiveSession(session.id, options);
        this.onSessionEventEmitter.fire({ type: 'created', sessionId: session.id });
        return session;
    }

    async deleteSession(sessionId: string): Promise<void> {
        await this.deleteSessionAndChildren(sessionId, new Set<string>());
    }

    protected async deleteSessionAndChildren(sessionId: string, visited: Set<string>): Promise<void> {
        if (visited.has(sessionId)) {
            return;
        }
        visited.add(sessionId);

        // Delete children first. A child is any session whose immediate parent (parentSessionId) or root
        // (rootSessionId) points to this session. Matching parentSessionId is what lets us cascade through
        // intermediate levels: deleting B in A -> B -> C reaches C via its parentSessionId even though C's
        // rootSessionId still points at A. Children may live only in memory, only in persisted storage
        // (e.g. after a reload, not yet restored), or both, so collect ids from both sources. The visited
        // set guards against cycles and re-deleting a child reachable from more than one ancestor.
        const childIds = new Set<string>();
        for (const s of this._sessions) {
            if (s.parentSessionId === sessionId || s.rootSessionId === sessionId) {
                childIds.add(s.id);
            }
        }
        if (this.sessionStore) {
            try {
                const index = await this.sessionStore.getSessionIndex();
                for (const metadata of Object.values(index)) {
                    if (metadata.parentSessionId === sessionId || metadata.rootSessionId === sessionId) {
                        childIds.add(metadata.sessionId);
                    }
                }
            } catch (error) {
                this.logger.error('Failed to read session index for cascade delete', { sessionId, error });
            }
        }
        for (const childId of childIds) {
            await this.deleteSessionAndChildren(childId, visited);
        }

        const sessionIndex = this._sessions.findIndex(candidate => candidate.id === sessionId);

        // If session is in memory, remove it
        if (sessionIndex !== -1) {
            const session = this._sessions[sessionIndex];
            // If the removed session is the active one, set the newest one as active
            if (session.isActive) {
                this.setActiveSession(this._sessions[this._sessions.length - 1]?.id);
            }
            session.model.dispose();
            this._sessions.splice(sessionIndex, 1);
        }

        // Always delete from persistent storage first, then fire the event so that
        // listeners (e.g. the welcome screen) read an already-updated session index.
        if (this.sessionStore) {
            try {
                await this.sessionStore.deleteSession(sessionId);
            } catch (error) {
                this.logger.error('Failed to delete session from storage', { sessionId, error });
            }
        }

        this.onSessionEventEmitter.fire({ type: 'deleted', sessionId });
    }

    async renameSession(sessionId: string, title: string): Promise<void> {
        let session: ChatSession | undefined = this.getSession(sessionId);
        if (!session) {
            session = await this.getOrRestoreSession(sessionId);
        }
        if (!session) {
            this.logger.warn('Session not found for rename', { sessionId });
            return;
        }
        session.title = title;
        await this.saveSession(sessionId);
        this.onSessionEventEmitter.fire({ type: 'renamed', sessionId });
    }

    getActiveSession(): ChatSession | undefined {
        const activeSessions = this._sessions.filter(candidate => candidate.isActive);
        if (activeSessions.length > 1) { throw new Error('More than one session marked as active. This indicates an error in ChatService.'); }
        return activeSessions.at(0);
    }

    setActiveSession(sessionId: string | undefined, options?: SessionOptions): void {
        this._sessions.forEach(session => {
            session.isActive = session.id === sessionId;
        });
        this.onSessionEventEmitter.fire({ type: 'activeChange', sessionId: sessionId, ...options });
    }

    async sendRequest(
        sessionId: string,
        request: ChatRequest,
    ): Promise<ChatRequestInvocation | undefined> {
        const session = this.getSession(sessionId);
        if (!session) {
            return undefined;
        }

        this.cancelIncompleteRequests(session);

        const resolutionContext: ChatSessionContext = {
            model: session.model,
            capabilityOverrides: request.capabilityOverrides,
            genericCapabilitySelections: request.genericCapabilitySelections
        };
        const resolvedContext = await this.resolveChatContext(request.variables ?? session.model.context.getVariables(), resolutionContext);
        const parsedRequest = await this.chatRequestParser.parseChatRequest(request, session.model.location, resolvedContext, {
            // The same agent as below, so that a slash command resolves to the command for that agent
            selectAgentId: unresolved => this.getAgent(unresolved, session)?.id
        });
        const agent = this.getAgent(parsedRequest, session);
        session.pinnedAgent = agent;

        if (agent === undefined) {
            const error = new NoChatAgentError('No agent was found to handle this request. ' +
                'Please ensure you have configured a default agent in the preferences and that the agent is enabled in the AI Configuration view. ' +
                'Alternatively, mention a specific agent with @AgentName.');
            this.logger.error(error.message);
            const chatResponseModel = new ErrorChatResponseModel(generateUuid(), error);
            // share one handled rejection so that consumers awaiting only one of the
            // promises do not trigger unhandled rejection reports for the other
            const rejected = Promise.reject<never>(error);
            rejected.catch(() => { });
            return {
                requestCompleted: rejected,
                responseCreated: rejected,
                responseCompleted: Promise.resolve(chatResponseModel),
            };
        }

        const requestModel = session.model.addRequest(parsedRequest, agent?.id, resolvedContext);
        this.updateSessionMetadata(session, requestModel);
        resolutionContext.request = requestModel;

        const responseCompletionDeferred = new Deferred<ChatResponseModel>();
        const invocation: ChatRequestInvocation = {
            requestCompleted: Promise.resolve(requestModel),
            responseCreated: Promise.resolve(requestModel.response),
            responseCompleted: responseCompletionDeferred.promise,
        };

        requestModel.response.onDidChange(() => {
            if (requestModel.response.isComplete) {
                responseCompletionDeferred.resolve(requestModel.response);
            }
            if (requestModel.response.isError) {
                responseCompletionDeferred.resolve(requestModel.response);
            }
        });

        this.invokeAgent(agent, requestModel).catch(error => requestModel.response.error(error));

        return invocation;
    }

    protected async invokeAgent(agent: ChatAgent, request: MutableChatRequestModel): Promise<void> {
        if (await agent.handleCommand?.(request)) {
            return;
        }
        await agent.invoke(request);
    }

    protected cancelIncompleteRequests(session: ChatSessionInternal): void {
        for (const pastRequest of session.model.getRequests()) {
            if (!pastRequest.response.isComplete) {
                pastRequest.cancel();
            }
        }
    }

    protected updateSessionMetadata(session: ChatSessionInternal, request: MutableChatRequestModel): void {
        session.lastInteraction = new Date();
        if (session.title) {
            return;
        }
        const requestText = request.request.displayText ?? request.request.text;
        session.title = requestText;
        this.onSessionEventEmitter.fire({ type: 'renamed', sessionId: session.id });
        if (this.chatSessionNamingService) {
            const otherSessionNames = this._sessions.map(s => s.title).filter((title): title is string => title !== undefined);
            const namingService = this.chatSessionNamingService;
            let didGenerateName = false;
            request.response.onDidChange(() => {
                if (request.response.isComplete && !didGenerateName) {
                    namingService.generateChatSessionName(session, otherSessionNames).then(name => {
                        if (name && session.title === requestText) {
                            session.title = name;
                            // Trigger persistence when title changes
                            this.saveSession(session.id);
                            this.onSessionEventEmitter.fire({ type: 'renamed', sessionId: session.id });
                        }
                        didGenerateName = true;
                    }).catch(error => this.logger.error('Failed to generate chat session name', error));
                }
            });
        }
    }

    protected async resolveChatContext(
        resolutionRequests: readonly AIVariableResolutionRequest[],
        context: ChatSessionContext,
    ): Promise<ChatContext> {
        // TODO use a common cache to resolve variables and return recursively resolved variables?
        const resolvedVariables = await Promise.all(resolutionRequests.map(async contextVariable => this.variableService.resolveVariable(contextVariable, context)))
            .then(results => results.filter(ResolvedAIContextVariable.is));
        return { variables: resolvedVariables };
    }

    async cancelRequest(sessionId: string, requestId: string): Promise<void> {
        return this.getSession(sessionId)?.model.getRequest(requestId)?.response.cancel();
    }

    getAgent(parsedRequest: ParsedChatRequest, session: ChatSession): ChatAgent | undefined {
        const agent = this.initialAgentSelection(parsedRequest);
        if (!this.isPinChatAgentEnabled()) {
            return agent;
        }

        return this.getPinnedAgent(parsedRequest, session, agent);
    }

    /**
     * Determines if chat agent pinning is enabled.
     * Can be overridden by subclasses to provide different logic (e.g., using preferences).
     */
    protected isPinChatAgentEnabled(): boolean {
        return this.pinChatAgent !== false;
    }

    /**
     * Check if an agent is pinned, and use it if no other agent is mentioned.
     */
    protected getPinnedAgent(parsedRequest: ParsedChatRequest, session: ChatSession, agent: ChatAgent | undefined): ChatAgent | undefined {
        const mentionedAgentPart = this.getMentionedAgent(parsedRequest);
        const mentionedAgent = mentionedAgentPart ? this.chatAgentService.getAgent(mentionedAgentPart.agentId) : undefined;
        if (mentionedAgent) {
            return mentionedAgent;
        } else if (session.pinnedAgent) {
            // If we have a valid pinned agent, use it (pinned agent may become stale
            // if it was disabled; so we always need to recheck). A pin is an explicit choice —
            // e.g. AgentDelegationTool pins the delegated agent on the session it creates, and
            // worker agents are often hidden (showInChat: false) — so hidden agents are honored
            // here, while plain @-mentions above stay hidden-excluding. Without this, a request
            // in a session pinned to a hidden agent silently falls back to the default agent.
            const pinnedAgent = this.chatAgentService.getAgent(session.pinnedAgent.id, true);
            if (pinnedAgent) {
                return pinnedAgent;
            }
        }
        return agent;
    }

    protected initialAgentSelection(parsedRequest: ParsedChatRequest): ChatAgent | undefined {
        return this.chatAgentService.resolveAgent(parsedRequest);
    }

    protected getMentionedAgent(parsedRequest: ParsedChatRequest): ParsedChatRequestAgentPart | undefined {
        return parsedRequest.parts.find(p => p instanceof ParsedChatRequestAgentPart) as ParsedChatRequestAgentPart | undefined;
    }

    deleteChangeSet(sessionId: string): void {
        const model = this.getSession(sessionId)?.model;
        model?.changeSet.setElements();
    }

    deleteChangeSetElement(sessionId: string, uri: URI): void {
        this.getSession(sessionId)?.model.changeSet.removeElements(uri);
    }

    protected saveSession(sessionId: string): Promise<void> {
        if (!this.sessionStore) {
            this.logger.debug('Session store not available, skipping save');
            return Promise.resolve();
        }

        const session = this.getSession(sessionId);
        if (!session) {
            this.logger.debug('Session not found, skipping save', { sessionId });
            return Promise.resolve();
        }

        // Don't save empty sessions
        if (session.model.isEmpty()) {
            this.logger.debug('Session is empty, skipping save', { sessionId });
            return Promise.resolve();
        }

        // Store session with title, pinned agent info, last interaction timestamp, and error state
        const lastRequest = session.model.getRequests().at(-1);
        const hasError = lastRequest?.response.isComplete === true && lastRequest?.response.isError === true;
        return this.sessionStore.storeSessions({
            model: session.model,
            title: session.title,
            pinnedAgentId: session.pinnedAgent?.id,
            lastInteraction: session.lastInteraction?.getTime(),
            hasError,
            rootSessionId: session.rootSessionId,
            parentSessionId: session.parentSessionId,
            importedFrom: session.importedFrom
        }).catch(error => {
            this.logger.error('Failed to store chat sessions', error);
        });
    }

    /**
     * Set up auto-save for a session by listening to model changes.
     */
    protected setupAutoSaveForSession(session: ChatSessionInternal): void {
        const debouncedSave = debounce(() => this.saveSession(session.id), 500, { maxWait: 5000 });
        session.model.onDidChange(_event => {
            debouncedSave();
        });
    }

    async getOrRestoreSession(sessionId: string): Promise<ChatSession | undefined> {
        const existing = this.getSession(sessionId);
        if (existing) {
            this.logger.debug('Session already loaded', { sessionId });
            return existing;
        }
        // Share one in-flight restore per session id: restoring a large session takes long
        // enough that a second request (e.g. a double-click in the session list) can arrive
        // mid-restore. Without this guard both restores register the session, and
        // setActiveSession then marks both copies active, breaking getActiveSession()
        // (and with it e.g. the chat Home button) until the page is reloaded.
        let pending = this.pendingSessionRestores.get(sessionId);
        if (!pending) {
            pending = this.restoreSession(sessionId)
                .finally(() => this.pendingSessionRestores.delete(sessionId));
            this.pendingSessionRestores.set(sessionId, pending);
        }
        return pending;
    }

    protected async restoreSession(sessionId: string): Promise<ChatSession | undefined> {
        if (!this.sessionStore) {
            this.logger.debug('Session store not available, cannot restore', { sessionId });
            return undefined;
        }

        this.logger.debug('Restoring session from storage', { sessionId });

        const serialized = await this.sessionStore.readSession(sessionId);
        if (!serialized) {
            this.logger.warn('Session not found in storage', { sessionId });
            return undefined;
        }

        this.logger.debug('Session loaded from storage', {
            sessionId,
            requestCount: serialized.model.requests.length,
            responseCount: serialized.model.responses.length,
            version: serialized.version
        });

        // The session is registered under the id it was asked for, so that it is found by this id from now on.
        const session = await this.registerSerializedSession(serialized, sessionId);

        this.logger.debug('Session successfully restored and registered', { sessionId, title: session.title });

        return session;
    }

    /**
     * Creates a session from serialized data, registers it, sets up auto-save and fires the `created` event.
     * @param sessionId the id to register the session under, by default the one of the serialized model.
     */
    protected async registerSerializedSession(serialized: SerializedChatData, sessionId: string = serialized.model.sessionId): Promise<ChatSessionInternal> {
        const model = new MutableChatModel(serialized.model);
        try {
            await this.restoreSessionData(model, serialized.model);
        } catch (error) {
            model.dispose();
            throw error;
        }

        // Determine pinned agent (hidden agents included — a restored pin, like a live one,
        // is an explicit choice; see getPinnedAgent)
        const pinnedAgent = serialized.pinnedAgentId
            ? this.chatAgentService.getAgent(serialized.pinnedAgentId, true)
            : undefined;

        const session: ChatSessionInternal = {
            id: sessionId,
            title: serialized.title,
            lastInteraction: new Date(serialized.saveDate),
            model,
            isActive: false,
            pinnedAgent,
            rootSessionId: serialized.rootSessionId,
            parentSessionId: serialized.parentSessionId,
            importedFrom: serialized.importedFrom
        };
        session.model.rootSessionId = serialized.rootSessionId;
        session.model.parentSessionId = serialized.parentSessionId;
        this._sessions.push(session);
        this.setupAutoSaveForSession(session);
        this.onSessionEventEmitter.fire({ type: 'created', sessionId: session.id });
        return session;
    }

    async getSerializedSessionTree(sessionId: string): Promise<SerializedChatData[]> {
        const root = await this.getSerializedSession(sessionId);
        if (!root) {
            throw new Error(`Chat session '${sessionId}' does not exist.`);
        }
        const result: SerializedChatData[] = [root];
        const visited = new Set<string>([sessionId]);
        const queue = [sessionId];
        while (queue.length > 0) {
            const currentId = queue.shift()!;
            for (const childId of await this.collectChildSessionIds(currentId)) {
                if (visited.has(childId)) {
                    continue;
                }
                visited.add(childId);
                queue.push(childId);
                const data = await this.getSerializedSession(childId);
                if (data) {
                    result.push(data);
                }
            }
        }
        return result;
    }

    /**
     * IDs of the sessions whose parent or root session is the given one, from loaded sessions and the persisted index.
     */
    protected async collectChildSessionIds(sessionId: string): Promise<Set<string>> {
        const childIds = new Set<string>();
        for (const s of this._sessions) {
            if (s.parentSessionId === sessionId || s.rootSessionId === sessionId) {
                childIds.add(s.id);
            }
        }
        if (this.sessionStore) {
            const index = await this.sessionStore.getSessionIndex();
            for (const metadata of Object.values(index)) {
                if (metadata.parentSessionId === sessionId || metadata.rootSessionId === sessionId) {
                    childIds.add(metadata.sessionId);
                }
            }
        }
        return childIds;
    }

    protected async getSerializedSession(sessionId: string): Promise<SerializedChatData | undefined> {
        const session = this.getSession(sessionId);
        if (session) {
            return {
                version: CHAT_DATA_VERSION,
                title: session.title,
                pinnedAgentId: session.pinnedAgent?.id,
                saveDate: (session.lastInteraction ?? new Date()).getTime(),
                rootSessionId: session.rootSessionId,
                parentSessionId: session.parentSessionId,
                importedFrom: session.importedFrom,
                model: session.model.toSerializable()
            };
        }
        return this.sessionStore?.readSession(sessionId);
    }

    async importSessions(sessions: SerializedChatData[]): Promise<ChatSession[]> {
        if (sessions.length === 0) {
            return [];
        }
        const ids = new Set<string>();
        const persisted = this.sessionStore ? await this.sessionStore.getSessionIndex() : {};
        for (const serialized of sessions) {
            const id = serialized.model.sessionId;
            if (ids.has(id) || this.getSession(id) || persisted[id]) {
                throw new Error(`Chat session '${id}' already exists.`);
            }
            ids.add(id);
        }

        const registered: ChatSessionInternal[] = [];
        let storing = false;
        try {
            for (const serialized of sessions) {
                registered.push(await this.registerSerializedSession(serialized));
            }
            if (this.sessionStore) {
                storing = true;
                await this.sessionStore.storeSessions(...registered.map((session, i): ChatModelWithMetadata => {
                    const lastRequest = session.model.getRequests().at(-1);
                    return {
                        model: session.model,
                        title: session.title,
                        pinnedAgentId: session.pinnedAgent?.id,
                        lastInteraction: sessions[i].saveDate,
                        hasError: lastRequest?.response.isComplete === true && lastRequest?.response.isError === true,
                        rootSessionId: session.rootSessionId,
                        parentSessionId: session.parentSessionId,
                        importedFrom: session.importedFrom
                    };
                }));
            }
        } catch (error) {
            for (const session of registered) {
                const index = this._sessions.indexOf(session);
                if (index !== -1) {
                    this._sessions.splice(index, 1);
                }
                session.model.dispose();
                this.onSessionEventEmitter.fire({ type: 'deleted', sessionId: session.id });
            }
            if (storing) {
                // The store may have written some of the sessions before it failed.
                await Promise.all(sessions.map(serialized => this.sessionStore?.deleteSession(serialized.model.sessionId).catch(() => undefined)));
            }
            throw error;
        }
        return registered;
    }

    async getPersistedSessions(): Promise<ChatSessionIndex> {
        if (!this.sessionStore) {
            return {};
        }
        return this.sessionStore.getSessionIndex();
    }

    async hasPersistedSessions(): Promise<boolean> {
        if (!this.sessionStore) {
            return false;
        }
        return this.sessionStore.hasPersistedSessions();
    }

    /**
     * Deserialize response content and restore changesets.
     * Called after basic chat model structure was created.
     */
    protected async restoreSessionData(model: MutableChatModel, data: SerializedChatModel): Promise<void> {
        this.logger.debug('Restoring dynamic session data', { sessionId: data.sessionId, requestCount: data.requests.length });

        // Process each request for response content and changeset restoration
        // IMPORTANT: Use getAllRequests() to include alternatives, not just active requests
        const requests = model.getAllRequests();
        for (let i = 0; i < requests.length; i++) {
            const requestModel = requests[i];

            this.logger.debug('Restore request content', { requestId: requestModel.id, index: i });
            const reqData = data.requests.find(r => r.id === requestModel.id);
            if (reqData?.parsedRequest) {
                const toolRequests = this.restoreToolRequests(reqData.parsedRequest);
                requestModel.restoreToolRequests(toolRequests);
                this.logger.debug('Restored tool requests', { requestId: requestModel.id, toolRequests: Array.from(toolRequests.keys()) });
            }

            this.logger.debug('Restore response content', { requestId: requestModel.id, index: i });

            // Restore response content using deserializer registry
            const respData = data.responses.find(r => r.requestId === requestModel.id);
            if (respData && respData.content.length > 0) {
                const restoredContent = await Promise.all(respData.content.map(contentData =>
                    this.deserializerRegistry.deserialize(contentData)
                ));
                restoredContent.forEach(content => requestModel.response.response.addContent(content));
                this.logger.debug('Restored response content', {
                    requestId: requestModel.id,
                    contentCount: restoredContent.length
                });
            }

            // Restore changeset elements
            const serializedChangeSet = data.requests.find(r => r.id === requestModel.id)?.changeSet;
            if (serializedChangeSet && serializedChangeSet.elements && serializedChangeSet.elements.length > 0) {
                // Create a changeset if one doesn't exist
                if (!requestModel.changeSet) {
                    requestModel.changeSet = new ChangeSetImpl();
                }
                await this.restoreChangeSetElements(requestModel, serializedChangeSet.elements, data.sessionId);

                // Restore changeset title
                if (serializedChangeSet.title) {
                    requestModel.changeSet.setTitle(serializedChangeSet.title);
                }

                this.logger.debug('Restored changeset', {
                    requestId: requestModel.id,
                    elementCount: serializedChangeSet.elements.length
                });
            }
        }

        this.logger.debug('Restoring dynamic session data complete', { sessionId: data.sessionId });
    }

    /**
     * Extracts and resolves tool requests from serialized data.
     * Looks up actual ToolRequest objects from the registry, or creates fallbacks if not found.
     */
    protected restoreToolRequests(data: SerializableParsedRequest): Map<string, ToolRequest> {
        const toolRequests = new Map<string, ToolRequest>();
        for (const toolData of data.toolRequests) {
            toolRequests.set(toolData.id, this.loadToolRequestOrFallback(toolData.id));
        }
        return toolRequests;
    }

    /**
     * Loads a tool request from the registry or creates a fallback if not found.
     */
    protected loadToolRequestOrFallback(toolId: string): ToolRequest {
        const actualTool = this.toolInvocationRegistry.getFunction(toolId);
        if (actualTool) {
            return actualTool;
        }
        this.logger.warn(`Could not restore tool request with id '${toolId}' because it was not found in the registry.`);
        return {
            id: toolId,
            name: toolId,
            parameters: { type: 'object' as const, properties: {} },
            handler: async () => {
                throw new Error('Tool request handler not available because tool could not be found.');
            }
        };
    }

    protected async restoreChangeSetElements(
        requestModel: MutableChatRequestModel,
        elements: SerializableChangeSetElement[],
        sessionId: string
    ): Promise<void> {
        this.logger.debug('Restoring changeset elements', { requestId: requestModel.id, elementCount: elements.length });

        const context: ChangeSetDeserializationContext = {
            chatSessionId: sessionId,
            requestId: requestModel.id
        };

        const restoredElements: ChangeSetElement[] = [];

        for (const elem of elements) {
            const restoredElement = await this.changeSetElementDeserializerRegistry.deserialize(elem, context);
            restoredElements.push(elem.readOnly === true ? this.enforceReadOnly(restoredElement) : restoredElement);
        }

        // Add elements to the request's changeset
        if (requestModel.changeSet) {
            requestModel.changeSet.addElements(...restoredElements);
            this.logger.debug('Changeset elements restored', { requestId: requestModel.id, elementCount: restoredElements.length });
        } else {
            this.logger.warn('Request has no changeset, cannot restore elements', { requestId: requestModel.id });
        }
    }

    /**
     * Makes sure that an element restored from a read-only serialized element can be neither applied nor reverted,
     * whatever its kind: it reports `readOnly`, exposes no `apply` and no `revert`, and serializes with `readOnly: true`.
     * All other members are those of the given element.
     */
    protected enforceReadOnly(element: ChangeSetElement): ChangeSetElement {
        return new Proxy(element, {
            get: (target, property, receiver) => {
                if (property === 'readOnly') {
                    return true;
                }
                if (property === 'apply' || property === 'revert') {
                    return undefined;
                }
                const value = Reflect.get(target, property, receiver);
                if (property === 'toSerializable' && typeof value === 'function') {
                    return (): SerializableChangeSetElement => ({ ...value.call(receiver), readOnly: true });
                }
                return value;
            },
            has: (target, property) => property !== 'apply' && property !== 'revert' && Reflect.has(target, property)
        });
    }
}
