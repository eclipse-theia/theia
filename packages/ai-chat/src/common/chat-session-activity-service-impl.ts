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

import { ToolInvocationRegistry } from '@theia/ai-core/lib/common/tool-invocation-registry';
import { ContributionProvider, Disposable, DisposableCollection, Emitter, Event, ILogger } from '@theia/core';
import { nls } from '@theia/core/lib/common/nls';
import { inject, injectable, named, postConstruct } from '@theia/core/shared/inversify';
import {
    ChatChangeEvent,
    ChatRequestModel,
    ChatSessionStatus,
    CodeChatResponseContent,
    MarkdownChatResponseContent,
    ProgressChatResponseContent,
    QuestionResponseContent,
    ServerToolCallChatResponseContent,
    TextChatResponseContent,
    ThinkingChatResponseContent,
    ToolCallChatResponseContent
} from './chat-model.js';
import { ChatService, ChatSession } from './chat-service.js';
import {
    ChatSessionActivity,
    ChatSessionActivityChangeEvent,
    ChatSessionActivityKind,
    ChatSessionActivityService,
    ChatToolCallActivityContext,
    ChatToolCallActivityContribution,
    ChatToolCallActivityDescription
} from './chat-session-activity.js';

/** An activity before it is timestamped. */
type DerivedActivity = Omit<ChatSessionActivity, 'since'>;

interface SessionActivityState {
    readonly session: ChatSession;
    activity: ChatSessionActivity | undefined;
    timer: ReturnType<typeof setTimeout> | undefined;
    readonly toDispose: DisposableCollection;
}

/**
 * Default {@link ChatSessionActivityService}. It follows all sessions of the {@link ChatService} and derives the activity
 * from the last request of a session, with this precedence:
 *
 * 1. a tool call that waits for the user's approval,
 * 2. a question that waits for the user's answer (or a tool approval asked as a question),
 * 3. a tool that waits for the user's input in its own UI,
 * 4. the compaction of the conversation,
 * 5. the latest unfinished tool call,
 * 6. thinking or writing, if the last part of the response is thinking or text,
 * 7. working, otherwise.
 */
@injectable()
export class ChatSessionActivityServiceImpl implements ChatSessionActivityService, Disposable {

    /** Minimum time between two updates of an activity while a response streams, in milliseconds. */
    protected readonly throttleDelay: number = 300;

    @inject(ChatService)
    protected readonly chatService: ChatService;

    @inject(ToolInvocationRegistry)
    protected readonly toolInvocationRegistry: ToolInvocationRegistry;

    @inject(ContributionProvider) @named(ChatToolCallActivityContribution)
    protected readonly contributionProvider: ContributionProvider<ChatToolCallActivityContribution>;

    @inject(ILogger) @named('ai-chat:ChatSessionActivityServiceImpl')
    protected readonly logger: ILogger;

    protected readonly onDidChangeActivityEmitter = new Emitter<ChatSessionActivityChangeEvent>();
    readonly onDidChangeActivity: Event<ChatSessionActivityChangeEvent> = this.onDidChangeActivityEmitter.event;

    protected readonly sessions = new Map<string, SessionActivityState>();
    /** The contributions by descending priority, sorted on first use. */
    protected prioritizedContributions: ChatToolCallActivityContribution[] | undefined;
    protected readonly toDispose = new DisposableCollection(this.onDidChangeActivityEmitter);

    @postConstruct()
    protected init(): void {
        this.toDispose.push(this.chatService.onSessionEvent(event => {
            if (event.type === 'created') {
                const session = this.chatService.getSession(event.sessionId);
                if (session) {
                    this.track(session);
                }
            } else if (event.type === 'deleted') {
                this.untrack(event.sessionId);
            }
        }));
        this.chatService.getSessions().forEach(session => this.track(session));
    }

    dispose(): void {
        [...this.sessions.keys()].forEach(sessionId => this.untrack(sessionId));
        this.toDispose.dispose();
    }

    getActivity(sessionId: string): ChatSessionActivity | undefined {
        return this.sessions.get(sessionId)?.activity;
    }

    /**
     * Describes a tool call with the {@link ChatToolCallActivityContribution} of the highest priority that knows the tool,
     * falling back to a generic description based on the tool name and arguments.
     */
    protected describeToolCall(context: ChatToolCallActivityContext): ChatToolCallActivityDescription {
        for (const contribution of this.getPrioritizedContributions()) {
            try {
                const description = contribution.describe(context);
                if (description) {
                    return description;
                }
            } catch (error) {
                this.logger.debug(`Could not describe the call of tool '${context.name}' as an activity.`, error);
            }
        }
        return this.describeToolCallGenerically(context);
    }

    /**
     * The contributions by descending priority. The sort is stable, so contributions of the same priority keep the order in
     * which they are bound. The cached array of the contribution provider is left as is, as others may read it.
     */
    protected getPrioritizedContributions(): ChatToolCallActivityContribution[] {
        if (!this.prioritizedContributions) {
            this.prioritizedContributions = [...this.contributionProvider.getContributions()]
                .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
        }
        return this.prioritizedContributions;
    }

    protected track(session: ChatSession): void {
        if (this.sessions.has(session.id)) {
            return;
        }
        const state: SessionActivityState = { session, activity: undefined, timer: undefined, toDispose: new DisposableCollection() };
        this.sessions.set(session.id, state);
        state.toDispose.push(session.model.onDidChange(event => this.handleModelChange(state, event)));
        state.toDispose.push(Disposable.create(() => clearTimeout(state.timer)));
        this.update(state);
    }

    protected untrack(sessionId: string): void {
        const state = this.sessions.get(sessionId);
        if (!state) {
            return;
        }
        this.sessions.delete(sessionId);
        state.toDispose.dispose();
        if (state.activity) {
            this.onDidChangeActivityEmitter.fire({ sessionId, activity: undefined });
        }
    }

    /**
     * Updates right away when a request starts or ends and when the session starts or stops waiting for the user, so that
     * e.g. a new approval shows without delay. Other changes are throttled, including the status changes between running
     * and executing a tool, so that short tool calls don't make the activity flicker.
     */
    protected handleModelChange(state: SessionActivityState, event: ChatChangeEvent): void {
        if (!state.activity || (ChatChangeEvent.isStatusChangedEvent(event) && this.isSignificantStatusChange(state.activity, event.status))) {
            this.update(state);
        } else if (state.timer === undefined) {
            state.timer = setTimeout(() => this.update(state), this.throttleDelay);
        }
    }

    protected isSignificantStatusChange(activity: ChatSessionActivity, status: ChatSessionStatus): boolean {
        return !ChatSessionStatus.isInProgress(status)
            || ChatSessionStatus.requiresUserAction(status) !== ChatSessionActivityKind.isWaitingForUser(activity.kind);
    }

    protected update(state: SessionActivityState): void {
        clearTimeout(state.timer);
        state.timer = undefined;
        const derived = this.deriveActivity(state.session);
        const previous = state.activity;
        const activity = derived && { ...derived, since: this.getStart(state, derived) };
        if (!this.isUnchanged(previous, activity)) {
            state.activity = activity;
            this.onDidChangeActivityEmitter.fire({ sessionId: state.session.id, activity });
        }
    }

    /**
     * When the derived activity started. An activity that continues the previous one keeps its start time, any other starts
     * anew, e.g. a tool call runs from its approval on.
     */
    protected getStart(state: SessionActivityState, derived: DerivedActivity): number {
        return this.isSameActivity(state.activity, derived) ? state.activity!.since : Date.now();
    }

    /**
     * Whether the derived activity continues the previous one, so that it keeps its start time. A tool call stays the same
     * activity while its label changes with the streaming arguments.
     */
    protected isSameActivity(previous: ChatSessionActivity | undefined, derived: DerivedActivity): boolean {
        return !!previous
            && previous.kind === derived.kind
            && previous.toolCallId === derived.toolCallId
            && (derived.toolCallId !== undefined || previous.label === derived.label);
    }

    protected isUnchanged(previous: ChatSessionActivity | undefined, next: ChatSessionActivity | undefined): boolean {
        if (!previous || !next) {
            return previous === next;
        }
        return previous.kind === next.kind
            && previous.label === next.label
            && previous.detail === next.detail
            && previous.iconClass === next.iconClass
            && previous.toolCallId === next.toolCallId;
    }

    protected deriveActivity(session: ChatSession): DerivedActivity | undefined {
        const request = session.model.getRequests().at(-1);
        if (!request || !ChatRequestModel.isInProgress(request)) {
            return undefined;
        }
        const status = session.model.status;
        if (status === 'awaitingApproval') {
            return this.deriveApprovalActivity(request);
        }
        if (status === 'awaitingInput') {
            return this.deriveInputActivity(request);
        }
        if (request.isCompactionRequest) {
            return { kind: 'compacting', label: nls.localizeByDefault('Compacting conversation') };
        }
        return this.deriveToolActivity(request) ?? this.deriveResponseActivity(request);
    }

    /**
     * Describes the tool call whose confirmation times out first, as its countdown is shown with the session, or the newest
     * one if no confirmation times out.
     */
    protected deriveApprovalActivity(request: ChatRequestModel): DerivedActivity | undefined {
        const awaitingConfirmation = request.response.response.content.filter(
            (part): part is ToolCallChatResponseContent => ToolCallChatResponseContent.is(part) && part.isAwaitingUserConfirmation
        );
        const toolCall = awaitingConfirmation
            .filter(part => part.confirmationDeadline !== undefined)
            .sort((a, b) => a.confirmationDeadline! - b.confirmationDeadline!)[0] ?? awaitingConfirmation.at(-1);
        if (!toolCall) {
            return undefined;
        }
        return { ...this.toApproval(this.describeToolCall(this.createContext(request, toolCall))), toolCallId: toolCall.id };
    }

    protected deriveInputActivity(request: ChatRequestModel): DerivedActivity {
        const content = request.response.response.content;
        const question = content.findLast(
            (part): part is QuestionResponseContent => QuestionResponseContent.is(part) && (part.isAwaitingInteraction ?? !part.isResolved)
        );
        if (question?.toolApproval) {
            const { name, arguments: args } = question.toolApproval;
            return this.toApproval(this.describeToolCall({
                name,
                arguments: args ?? '',
                toolRequest: this.toolInvocationRegistry.getFunction(name),
                serverTool: false,
                agentId: this.getAgentId(request)
            }));
        }
        if (question) {
            const text = question.header ? `${question.header}: ${question.question}` : question.question;
            return { kind: 'question', label: ChatSessionActivity.shorten(text), detail: question.question };
        }
        const toolCall = content.findLast(
            (part): part is ToolCallChatResponseContent => ToolCallChatResponseContent.is(part) && part.isAwaitingUserInput
        );
        if (toolCall) {
            const description = this.describeToolCall(this.createContext(request, toolCall));
            return { kind: 'review', label: description.label, detail: description.detail, toolCallId: toolCall.id };
        }
        return { kind: 'question', label: nls.localizeByDefault('Waiting for your input') };
    }

    protected toApproval(description: ChatToolCallActivityDescription): DerivedActivity {
        if (description.waitsForUser) {
            return { kind: 'approval', label: description.label, detail: description.detail };
        }
        return {
            kind: 'approval',
            label: nls.localize('theia/ai/chat/activity/approve', 'Approve: {0}', description.label),
            detail: description.detail
        };
    }

    /**
     * The latest unfinished tool call that is not running in the background. With several calls running in parallel,
     * the newest one wins. A call that only asks the user, e.g. whether to continue a failing tool, is skipped: once the
     * session no longer waits, it was answered and only remains to be completed.
     */
    protected deriveToolActivity(request: ChatRequestModel): DerivedActivity | undefined {
        const content = request.response.response.content;
        for (let index = content.length - 1; index >= 0; index--) {
            const part = content[index];
            if ((ToolCallChatResponseContent.is(part) || ServerToolCallChatResponseContent.is(part)) && !part.finished && part.name) {
                const description = this.describeToolCall(this.createContext(request, part));
                if (!description.background && !description.waitsForUser) {
                    return {
                        kind: description.kind, label: description.label, detail: description.detail, iconClass: description.iconClass, toolCallId: part.id
                    };
                }
            }
        }
        return undefined;
    }

    protected deriveResponseActivity(request: ChatRequestModel): DerivedActivity {
        const content = request.response.response.content;
        const last = content.at(-1);
        if (ThinkingChatResponseContent.is(last)) {
            return { kind: 'thinking', label: nls.localizeByDefault('Thinking') };
        }
        // a code block in the response is split off into its own part while it streams
        if (TextChatResponseContent.is(last) || MarkdownChatResponseContent.is(last) || CodeChatResponseContent.is(last)) {
            return { kind: 'writing', label: nls.localize('theia/ai/chat/activity/writing', 'Writing response') };
        }
        const progress = ProgressChatResponseContent.is(last)
            ? last.message
            : request.response.progressMessages.findLast(message => message.status === 'inProgress')?.content;
        if (progress) {
            return { kind: 'working', label: ChatSessionActivity.shorten(progress), detail: progress };
        }
        return { kind: 'working', label: nls.localizeByDefault('Working') };
    }

    protected createContext(
        request: ChatRequestModel, toolCall: ToolCallChatResponseContent | ServerToolCallChatResponseContent
    ): ChatToolCallActivityContext {
        const serverTool = ServerToolCallChatResponseContent.is(toolCall);
        const name = toolCall.name ?? '';
        return {
            name,
            arguments: toolCall.arguments ?? '',
            toolRequest: serverTool || !name ? undefined : this.toolInvocationRegistry.getFunction(name),
            serverTool,
            agentId: this.getAgentId(request)
        };
    }

    /** The agent that handles the request, e.g. the agent the orchestrator handed the request to rather than the orchestrator. */
    protected getAgentId(request: ChatRequestModel): string | undefined {
        return request.response.agentId ?? request.agentId;
    }

    /**
     * Describes a tool call that no contribution knows by its name and arguments, e.g. `getWorkspaceFileList(src)`.
     */
    protected describeToolCallGenerically(context: ChatToolCallActivityContext): ChatToolCallActivityDescription {
        return ChatToolCallActivityDescription.withNameAndArguments('tool', context);
    }
}
