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

import { inject, injectable, named } from '@theia/core/shared/inversify';
import { AGENT_DELEGATION_FUNCTION_ID, AISettingsService, ToolInvocationContext, ToolProvider, ToolRequest } from '@theia/ai-core';
import { Disposable, ILogger } from '@theia/core';
import {
    assertChatContext,
    ChatAgentService,
    ChatAgentServiceFactory,
    ChatChangeEvent,
    ChatRequest,
    ChatResponseContent,
    ChatContextManager,
    ChatService,
    ChatServiceFactory,
    ChatSession,
    ChatSessionStatus,
    ChatToolContext,
    MutableChatModel,
    MutableChatRequestModel,
    MutableChatResponseModel,
    ChatRequestInvocation,
    ThinkingChatResponseContent,
    ToolCallChatResponseContent,
} from '../common/index.js';
import { TASK_CONTEXT_VARIABLE } from './task-context-variable.js';

@injectable()
export class AgentDelegationTool implements ToolProvider {
    static ID = AGENT_DELEGATION_FUNCTION_ID;

    protected readonly pendingDelegations = new Map<string, { prompt: string; invocation: ChatRequestInvocation }>();

    @inject(ChatAgentServiceFactory)
    protected readonly getChatAgentService: () => ChatAgentService;

    @inject(ChatServiceFactory)
    protected readonly getChatService: () => ChatService;

    @inject(AISettingsService)
    protected readonly aiSettingsService: AISettingsService;

    @inject(ILogger) @named('ai-chat:AgentDelegationTool')
    protected readonly logger: ILogger;

    getTool(): ToolRequest {
        return {
            id: AgentDelegationTool.ID,
            name: AgentDelegationTool.ID,
            description:
                'Delegate a task or question to a specific AI agent. IMPORTANT: When you delegate a task or question to a specific AI agent using this tool, ' +
                'remember that each sub-agent operates solely within its specialized capabilities and tools and, unless you resume a previous delegation via sessionId, ' +
                'does not have access to previous conversation context or external systems. Therefore, it is crucial to provide all necessary context and detailed ' +
                'information directly within your request to ensure accurate and effective task completion. ' +
                'Each result ends with a "[delegation sessionId: <id>]" line. To send a follow-up request to the same agent with its previous conversation retained ' +
                '(e.g. to request fixes after reviewing its result), pass that id as sessionId. Prefer resuming for follow-ups on the same task; ' +
                'start a fresh session (omit sessionId) for unrelated tasks, as a resumed session grows with every round. ' +
                'You may optionally pass a taskContextId to attach a specific task context (e.g. a plan) to the delegated session.',
            parameters: {
                type: 'object',
                properties: {
                    agentId: {
                        type: 'string',
                        description:
                            'The ID of the AI agent to delegate the task to.',
                    },
                    prompt: {
                        type: 'string',
                        description:
                            'The task, question, or prompt to pass to the specified agent. Include the overall goal, the specific question, ' +
                            'and relevant file paths. Keep the question narrow (e.g. "list every call site of X with surrounding lines"); ' +
                            'vague prompts produce slow, generic reports. ' +
                            'To pass a skill, include /<qualified-skill-name> so the delegated agent can load it. ' +
                            'To invoke a registered slash command in the delegated request, include /command arguments. ' +
                            'Put each on its own line, separate from the task instructions.',
                    },
                    taskContextId: {
                        type: 'string',
                        description: 'Optional ID of a task context to attach to the delegated session. The agent may read it through its prompt or its context tools.',
                    },
                    sessionId: {
                        type: 'string',
                        description: 'Optional ID of a previous delegation session to continue, as reported in the "[delegation sessionId: <id>]" line of an earlier result. ' +
                            'The delegated agent keeps its previous conversation context, so you do not need to repeat context you already sent it. ' +
                            'Only a session that you delegated yourself can be resumed, and the agentId must match the original delegation.',
                    },
                },
                required: ['agentId', 'prompt'],
            },
            handler: (arg_string: string, ctx?: ToolInvocationContext) => {
                assertChatContext(ctx);
                return this.delegateToAgent(arg_string, ctx);
            },
        };
    }

    getDelegation(toolCallId: string): { prompt: string; invocation: ChatRequestInvocation } | undefined {
        return this.pendingDelegations.get(toolCallId);
    }

    cancelDelegation(toolCallId: string): void {
        const delegation = this.pendingDelegations.get(toolCallId);
        if (delegation) {
            delegation.invocation.requestCompleted.then(request =>
                this.getChatService().cancelRequest(request.session.id, request.id)
            ).catch(error => this.logger.error('Failed to cancel delegation', error));
        }
    }

    private async delegateToAgent(
        arg_string: string,
        ctx: ChatToolContext
    ): Promise<string> {
        if (ctx.cancellationToken?.isCancellationRequested) {
            return 'Operation cancelled by user';
        }

        try {
            const args = JSON.parse(arg_string);
            const { agentId, prompt, taskContextId, sessionId } = args;

            if (!agentId || !prompt) {
                const errorMsg = 'Both agentId and prompt parameters are required.';
                this.logger.error(errorMsg, { agentId, prompt });
                return errorMsg;
            }

            // Check if the specified agent exists
            const agent = this.getChatAgentService().getAgent(agentId, true);
            if (!agent) {
                const availableAgents = this.getChatAgentService()
                    .getAgents(true)
                    .map(a => a.id);
                const errorMsg = `Agent '${agentId}' not found or not enabled. Available agents: ${availableAgents.join(', ')}`;
                this.logger.error(errorMsg);
                return errorMsg;
            }

            let session: ChatSession;
            let childModelDisposable: Disposable | undefined;
            if (sessionId) {
                const chatService = this.getChatService();
                // Restore from storage if necessary: delegated sessions are auto-saved, so after a reload the
                // delegating session's history still carries the id while the session itself is no longer in memory.
                const existingSession = await chatService.getOrRestoreSession(sessionId);
                if (!existingSession) {
                    const errorMsg = `Delegation session '${sessionId}' not found. It may have been deleted. ` +
                        'Send the request again without sessionId to start a fresh session — the agent will not have any prior context.';
                    // warn, not error: a stale session id is expected in a normal agentic loop (e.g. the user deleted the session)
                    this.logger.warn(errorMsg);
                    return errorMsg;
                }
                if (existingSession.parentSessionId !== ctx.request.session.id) {
                    // Without this, any session id would be accepted, including an unrelated top-level user chat,
                    // and the delegated request would be injected into it.
                    const errorMsg = `Delegation session '${sessionId}' was not delegated by this session and cannot be resumed here. ` +
                        'Only pass a sessionId reported by one of your own earlier delegations, or omit it to start a fresh session.';
                    this.logger.error(errorMsg);
                    return errorMsg;
                }
                if (ChatSessionStatus.isInProgress(existingSession.model.status)) {
                    const errorMsg = `Delegation session '${sessionId}' is still processing a previous request. ` +
                        'Wait for its result before sending a follow-up, or omit sessionId to start a fresh session.';
                    // warn, not error: expected when the caller issues parallel requests against the same session
                    this.logger.warn(errorMsg);
                    return errorMsg;
                }
                if (existingSession.pinnedAgent && existingSession.pinnedAgent.id !== agentId) {
                    const errorMsg = `Delegation session '${sessionId}' belongs to agent '${existingSession.pinnedAgent.id}', not '${agentId}'. ` +
                        'Pass the matching agentId, or omit sessionId to start a fresh session.';
                    this.logger.error(errorMsg);
                    return errorMsg;
                }

                // Deliberately keep rootSessionId/parentSessionId as set at creation time; a resumed
                // session stays attached to its original delegation hierarchy.
                if (taskContextId) {
                    this.setTaskContext(existingSession.model.context, taskContextId);
                }

                session = existingSession;
                // Re-establish bubbling for this request; the previous disposable was disposed when the
                // original delegation completed, and the parent request/response are new objects now.
                childModelDisposable = this.setupChildSessionBubbling(existingSession.model as MutableChatModel, ctx.request.session, ctx.response);
            } else {
                try {
                    const chatService = this.getChatService();

                    // Store the current active session to restore it after delegation
                    const currentActiveSession = chatService.getActiveSession();

                    const newSession = chatService.createSession(
                        undefined,
                        { focus: false },
                        agent
                    );

                    // Set root session ID to enable task context sharing across delegation chains
                    // Root is either the current root (for nested delegation) or current session (for first-level delegation)
                    const rootId = ctx.rootSessionId || ctx.request.session.id;
                    newSession.rootSessionId = rootId;
                    newSession.model.rootSessionId = rootId;

                    // Track the immediate parent (the delegating session) so the UI can render the full
                    // delegation hierarchy, not just a flat list under the root.
                    const parentId = ctx.request.session.id;
                    newSession.parentSessionId = parentId;
                    newSession.model.parentSessionId = parentId;

                    if (taskContextId) {
                        newSession.model.context.addVariables({
                            variable: TASK_CONTEXT_VARIABLE,
                            arg: taskContextId
                        });
                    }

                    // Immediately restore the original active session to avoid confusing the user
                    if (currentActiveSession) {
                        chatService.setActiveSession(currentActiveSession.id, { focus: false });
                    }

                    // Setup bubbling of child session events to parent session
                    childModelDisposable = this.setupChildSessionBubbling(newSession.model as MutableChatModel, ctx.request.session, ctx.response);
                    session = newSession;
                } catch (sessionError) {
                    const errorMsg = `Failed to create chat session for agent '${agentId}': ${sessionError instanceof Error ? sessionError.message : sessionError}`;
                    this.logger.error(errorMsg, sessionError);
                    return errorMsg;
                }
            }

            const sessionIdSuffix = `[delegation sessionId: ${session.id}]`;

            // Send the request. The `finally` releases the event bubbling on every outcome: a resumed
            // session is long-lived, so leaking a listener per failed round would forward its events
            // into stale parent responses.
            try {
                // In a direct chat the chat input adds the agent's saved capability settings to the request.
                // Delegated requests bypass it, so add the settings of the delegated agent here.
                const agentSettings = await this.aiSettingsService.getAgentSettings(agentId);
                const chatRequest: ChatRequest = {
                    text: `@${agentId} ${prompt}`,
                    capabilityOverrides: agentSettings?.capabilityOverrides,
                    genericCapabilitySelections: agentSettings?.genericCapabilitySelections,
                    serverToolSelections: agentSettings?.serverToolSelections,
                };

                let response: ChatRequestInvocation | undefined;
                try {
                    if (ctx.cancellationToken?.isCancellationRequested) {
                        return `Operation cancelled by user\n\n${sessionIdSuffix}`;
                    }

                    const chatService = this.getChatService();
                    response = await chatService.sendRequest(
                        session.id,
                        chatRequest
                    );

                    if (ctx.cancellationToken) {
                        ctx.cancellationToken.onCancellationRequested(
                            async () => {
                                if (response) {
                                    ((await response?.requestCompleted) as MutableChatRequestModel).cancel();
                                }
                            }
                        );
                    }
                } catch (sendError) {
                    const errorMsg = `Failed to send request to agent '${agentId}': ${sendError instanceof Error ? sendError.message : sendError}`;
                    this.logger.error(errorMsg, sendError);
                    return errorMsg;
                }

                if (response) {
                    // Store the invocation in the registry so the renderer can access it
                    if (ctx.toolCallId) {
                        this.pendingDelegations.set(ctx.toolCallId, {
                            prompt,
                            invocation: response
                        });
                        // Clean up when the delegated session is deleted
                        const chatService = this.getChatService();
                        const toolCallId = ctx.toolCallId;
                        const sessionEventListener = chatService.onSessionEvent(event => {
                            if (event.type === 'deleted' && event.sessionId === session.id) {
                                this.pendingDelegations.delete(toolCallId);
                                sessionEventListener.dispose();
                            }
                        });
                    }

                    try {
                        // Wait for completion to return the final result as tool output
                        const result = await response.responseCompleted;
                        const filteredContent = result.response.content.filter(c => !ThinkingChatResponseContent.is(c) && !ToolCallChatResponseContent.is(c));
                        const stringResult = filteredContent
                            .map(c => ChatResponseContent.hasAsString(c) ? c.asString() : undefined)
                            .filter((text): text is string => text !== undefined && text !== '')
                            .join('\n\n');

                        // Return the raw text to the top-level Agent, as a tool result. The session id
                        // allows the caller to send follow-up requests into the same session.
                        const cancellationNotice = result.isCanceled ? `Delegation to agent '${agentId}' was cancelled by the user.` : '';
                        return [stringResult, cancellationNotice, sessionIdSuffix].filter(text => text !== '').join('\n\n');
                    } catch (completionError) {
                        if (
                            completionError instanceof Error &&
                            completionError.message.includes('cancelled')
                        ) {
                            return `Operation cancelled by user\n\n${sessionIdSuffix}`;
                        }
                        const errorMsg = `Failed to complete response from agent '${agentId}': ${completionError instanceof Error ? completionError.message : completionError}`;
                        this.logger.error(errorMsg, completionError);
                        return errorMsg;
                    }
                } else {
                    const errorMsg = `Delegation to agent '${agentId}' has failed: no response returned.`;
                    this.logger.error(errorMsg);
                    return errorMsg;
                }
            } finally {
                childModelDisposable?.dispose();
            }
        } catch (error) {
            this.logger.error('Failed to delegate to agent', error);
            return JSON.stringify({
                error: `Failed to parse arguments or delegate to agent: ${error instanceof Error ? error.message : 'Unknown error'}`,
            });
        }
    }

    /**
     * Makes the given task context the session's task context, replacing a previously set one.
     * `addVariables` deduplicates on variable id *and* argument, so adding a different task context
     * id would otherwise leave both attached to the session.
     */
    private setTaskContext(context: ChatContextManager, taskContextId: string): void {
        const staleIndices = context.getVariables().reduce<number[]>((indices, variable, index) => {
            if (variable.variable.id === TASK_CONTEXT_VARIABLE.id && variable.arg !== taskContextId) {
                indices.push(index);
            }
            return indices;
        }, []);
        if (staleIndices.length > 0) {
            context.deleteVariables(...staleIndices);
        }
        context.addVariables({ variable: TASK_CONTEXT_VARIABLE, arg: taskContextId });
    }

    /**
     * Sets up all event bubbling from a delegated child session to the parent session:
     * - Interaction forwarding: child interactionNeeded events are forwarded to the parent response
     * - ChangeSet bubbling: child changeset changes are forwarded to the parent model
     */
    private setupChildSessionBubbling(
        childModel: MutableChatModel,
        parentModel: MutableChatModel,
        parentResponse: MutableChatResponseModel
    ): Disposable {

        // Forward interactionNeeded events to the parent response model
        // so the UI (which subscribes to response.onInteractionNeeded) can display them.
        // Also watch for each forwarded interaction's resolution to trigger cleanup.
        const eventForwarding = childModel.onDidChange(event => {
            if (ChatChangeEvent.isInteractionNeededEvent(event)) {
                parentResponse.fireInteractionNeeded(event.contentPart);
                event.contentPart.whenResolved.then(() => parentResponse.notifyChanged());
                // A tool call's confirmation settles long before the call resolves (the
                // tool may run for minutes after being confirmed); notify the parent at
                // settle time so its UI re-derives pending interactions immediately.
                if (ToolCallChatResponseContent.is(event.contentPart)) {
                    event.contentPart.confirmed.then(
                        () => parentResponse.notifyChanged(),
                        () => parentResponse.notifyChanged()
                    );
                }
            }
        });

        // Bubble ChangeSet changes to the parent model
        const changeSetForwarding = childModel.changeSet.onDidChange(() => {
            const delegatedElements = childModel.changeSet.getElements();
            if (delegatedElements.length > 0) {
                parentModel.changeSet.setTitle(childModel.changeSet.title);
                parentModel.changeSet.addElements(...delegatedElements);
            }
        });

        return {
            dispose: () => {
                eventForwarding.dispose();
                changeSetForwarding.dispose();
            }
        };
    }
}
