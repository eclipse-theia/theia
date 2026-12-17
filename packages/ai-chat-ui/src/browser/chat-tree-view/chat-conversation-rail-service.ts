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
import {
    ChatAgentService, ChatModel, ChatResponseContent, ChatResponseModel, ErrorChatResponseContent, InteractiveContent, QuestionResponseContent, ToolCallChatResponseContent
} from '@theia/ai-chat';
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { nls } from '@theia/core/lib/common/nls';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { condenseArguments } from '../chat-response-renderer/toolcall-utils.js';

export interface ChatConversationRailMarker {
    /** Unique id of the marker. */
    id: string;
    kind: ChatConversationRailMarkerKind;
    /** Id of the tree node (row) that is revealed when the marker is clicked. */
    nodeId: string;
    /** Id of the request the marker belongs to, also for markers of the response. */
    requestId: string;
    /** Index of the part of the response that is revealed. Without it, the start of the row is revealed. */
    contentIndex?: number;
}

/** What the hover of a marker shows. */
export interface ChatConversationRailPreview {
    /** Identifies the item: the text of the request, the command, the question or the error. */
    title: string;
    /** What happened to it, e.g. the summary of the response or the exit code. */
    detail?: string;
}

export type ChatConversationRailMarkerKind = 'request' | 'decision' | 'waiting' | 'error';

export const ChatConversationRailService = Symbol('ChatConversationRailService');
export interface ChatConversationRailService {
    /** Returns the markers of the active branch of the given conversation, in order. */
    getMarkers(model: ChatModel): ChatConversationRailMarker[];
    /** Merges the markers to one per request when the rail has room for fewer markers than given. */
    fitMarkers(markers: ChatConversationRailMarker[], capacity: number): ChatConversationRailMarker[];
    /** Returns the preview that is shown when the given marker is hovered, or `undefined` if there is nothing to show. */
    getPreview(model: ChatModel, marker: ChatConversationRailMarker): ChatConversationRailPreview | undefined;
}

/**
 * Contributes the meaning of parts of a response to the conversation rail, e.g. for a tool
 * whose result has a format of its own.
 */
export const ChatConversationRailContribution = Symbol('ChatConversationRailContribution');
export interface ChatConversationRailContribution {
    /**
     * Returns the kind of marker the given part of a response gets, or `undefined` to leave it to the rail.
     * Not asked for a part that waits for the user, which is always marked as waiting.
     */
    getContentKind(content: ChatResponseContent): ChatConversationRailMarkerKind | undefined;
    /**
     * Returns what the preview of the given part of a response shows, or `undefined` to leave it to the rail.
     * A line that is left out is taken from the rail, e.g. that the user allowed a tool call.
     */
    getContentPreview?(content: ChatResponseContent): Partial<ChatConversationRailPreview> | undefined;
}

@injectable()
export class ChatConversationRailServiceImpl implements ChatConversationRailService {

    /** Maximum number of characters of a line of a preview. */
    protected static readonly PREVIEW_MAX_LENGTH = 120;

    @inject(ContributionProvider) @named(ChatConversationRailContribution)
    protected readonly contributions: ContributionProvider<ChatConversationRailContribution>;

    @inject(ChatAgentService)
    protected readonly chatAgentService: ChatAgentService;

    getMarkers(model: ChatModel): ChatConversationRailMarker[] {
        return model.getBranches().flatMap(branch => {
            const request = branch.get();
            return [
                { id: request.id, kind: 'request', nodeId: request.id, requestId: request.id },
                ...this.getResponseMarkers(request.response)
            ];
        });
    }

    fitMarkers(markers: ChatConversationRailMarker[], capacity: number): ChatConversationRailMarker[] {
        if (markers.length <= capacity) {
            return markers;
        }
        const combined = new Map<string, ChatConversationRailMarker>();
        for (const marker of markers) {
            const current = combined.get(marker.requestId);
            if (!current) {
                combined.set(marker.requestId, { id: marker.requestId, kind: 'request', nodeId: marker.requestId, requestId: marker.requestId });
            }
            if (marker.kind === 'waiting' || (marker.kind === 'error' && current?.kind !== 'waiting')) {
                combined.get(marker.requestId)!.kind = marker.kind;
            }
        }
        return [...combined.values()];
    }

    getPreview(model: ChatModel, marker: ChatConversationRailMarker): ChatConversationRailPreview | undefined {
        const requestModel = model.getRequests().find(candidate => candidate.id === marker.requestId);
        if (!requestModel) {
            return undefined;
        }
        const response = requestModel.response;
        // A marker of the request, also one that stands for all markers of the request and its response.
        if (marker.nodeId === requestModel.id) {
            return {
                title: this.shorten(requestModel.request.displayText ?? requestModel.request.text),
                detail: this.getResponseSummary(response)
            };
        }
        if (marker.contentIndex === undefined) {
            // The marker of a response that failed as a whole.
            return response.errorObject ? { title: this.shorten(response.errorObject.message) } : undefined;
        }
        const content = response.response.content[marker.contentIndex];
        return content && this.getContentPreview(content, this.isInProgress(response));
    }

    /** The preview of a part of a response: the lines that a contribution provides, and the ones of the rail for the rest. */
    protected getContentPreview(content: ChatResponseContent, inProgress: boolean): ChatConversationRailPreview | undefined {
        const preview = this.getDefaultContentPreview(content, inProgress);
        for (const contribution of this.contributions.getContributions()) {
            const contributed = contribution.getContentPreview?.(content);
            const title = contributed?.title ?? preview?.title;
            if (contributed && title) {
                return { title: this.shorten(title), detail: contributed.detail ? this.shorten(contributed.detail) : preview?.detail };
            }
        }
        return preview;
    }

    /** The preview of a part of a response as far as the rail knows it, without the contributions. */
    protected getDefaultContentPreview(content: ChatResponseContent, inProgress: boolean): ChatConversationRailPreview | undefined {
        if (ToolCallChatResponseContent.is(content)) {
            const args = content.arguments && condenseArguments(content.arguments);
            const name = content.name ?? nls.localize('theia/ai/chat-ui/conversationOverviewToolCallTitle', 'Tool call');
            return { title: this.shorten(args ? `${name}: ${args}` : name), detail: this.getToolCallState(content, inProgress) };
        }
        if (QuestionResponseContent.is(content)) {
            return { title: this.shorten(content.question), detail: this.getQuestionState(content, inProgress) };
        }
        if (ErrorChatResponseContent.is(content)) {
            return { title: this.shorten(content.error.message) };
        }
        const text = content.asDisplayString?.() ?? content.asString?.();
        return text ? { title: this.shorten(text) } : undefined;
    }

    /** What happened to a tool call, as far as the user is concerned. */
    protected getToolCallState(toolCall: ToolCallChatResponseContent, inProgress: boolean): string | undefined {
        if (inProgress && this.isAwaitingInteraction(toolCall)) {
            return toolCall.isAwaitingUserConfirmation
                ? nls.localize('theia/ai/chat-ui/conversationOverviewAwaitingConfirmation', 'Waiting for your confirmation')
                : nls.localize('theia/ai/chat-ui/conversationOverviewAwaitingInput', 'Waiting for your input');
        }
        if (!toolCall.finished) {
            return undefined;
        }
        if (ToolCallChatResponseContent.isDenialResult(toolCall.result)) {
            return toolCall.result.reason
                ? nls.localize('theia/ai/chat-ui/conversationOverviewDeniedWithReason', 'Denied: {0}', this.shorten(toolCall.result.reason))
                : nls.localize('theia/ai/chat-ui/conversationOverviewDenied', 'Denied');
        }
        const error = this.getToolCallError(toolCall);
        if (error !== undefined) {
            return error ? this.shorten(error) : nls.localize('theia/ai/chat-ui/conversationOverviewToolCallFailed', 'Failed');
        }
        return toolCall.confirmationRequested ? nls.localize('theia/ai/chat-ui/conversationOverviewAllowed', 'Allowed') : undefined;
    }

    /**
     * Returns the message of the error that the result of a tool call reports, an empty string if it reports one without
     * a message, and `undefined` if the tool call did not fail.
     *
     * Besides the error results of the tool call protocol, this recognizes the convention of many tools to return an
     * object with an `error` property, as it is or as its JSON string, e.g. `{ "error": "File not found" }`.
     */
    protected getToolCallError(toolCall: ToolCallChatResponseContent): string | undefined {
        const result = toolCall.result;
        if (ToolCallChatResponseContent.isErrorResult(result)) {
            return ToolCallChatResponseContent.getErrorMessage(result) ?? '';
        }
        let parsed: unknown = result;
        if (typeof result === 'string') {
            try {
                parsed = JSON.parse(result);
            } catch {
                return undefined;
            }
        }
        if (!parsed || typeof parsed !== 'object' || !('error' in parsed)) {
            return undefined;
        }
        return typeof parsed.error === 'string' && parsed.error ? parsed.error : undefined;
    }

    /** The answer to a question, or that it still waits for one. */
    protected getQuestionState(question: QuestionResponseContent, inProgress: boolean): string | undefined {
        const selected = question.selectedOptions?.length ? question.selectedOptions : question.selectedOption ? [question.selectedOption] : [];
        if (selected.length) {
            return this.shorten(selected.map(option => option.text).join(', '));
        }
        return inProgress && this.isAwaitingInteraction(question)
            ? nls.localize('theia/ai/chat-ui/conversationOverviewAwaitingAnswer', 'Waiting for your answer')
            : undefined;
    }

    /** Summarizes a response in one line: the agent that answered, the number of its tool calls and how many of its parts failed. */
    protected getResponseSummary(response: ChatResponseModel): string {
        const inProgress = this.isInProgress(response);
        const content = response.response.content;
        const toolCallCount = content.filter(part => ToolCallChatResponseContent.is(part)).length;
        const failedCount = content.filter(part => this.getContentKind(part, inProgress) === 'error').length;
        const agent = response.agentId ? this.chatAgentService.getAgent(response.agentId) : undefined;

        const summary = [agent?.name ?? nls.localize('theia/ai/chat-ui/chat-view-tree-widget/ai', 'AI')];
        if (toolCallCount === 1) {
            summary.push(nls.localize('theia/ai/chat-ui/conversationOverviewToolCall', '1 tool call'));
        } else if (toolCallCount > 1) {
            summary.push(nls.localize('theia/ai/chat-ui/conversationOverviewToolCalls', '{0} tool calls', toolCallCount));
        }
        if (failedCount > 0) {
            summary.push(nls.localize('theia/ai/chat-ui/conversationOverviewFailedCount', '{0} failed', failedCount));
        } else if (response.isError) {
            // The response failed as a whole, without a part that reports the error.
            summary.push(nls.localize('theia/ai/chat-ui/conversationOverviewResponseFailed', 'failed'));
        }
        return summary.join(' \u00B7 ');
    }

    /** Whether the agent still works on the given response. */
    protected isInProgress(response: ChatResponseModel): boolean {
        return !response.isComplete && !response.isCanceled;
    }

    /** Puts the given text on one line and cuts it to the maximum length of a preview. */
    protected shorten(text: string): string {
        const line = text.replace(/\s+/g, ' ').trim();
        const maxLength = ChatConversationRailServiceImpl.PREVIEW_MAX_LENGTH;
        return line.length > maxLength ? `${line.slice(0, maxLength - 1).trimEnd()}\u2026` : line;
    }

    protected getResponseMarkers(response: ChatResponseModel): ChatConversationRailMarker[] {
        const inProgress = this.isInProgress(response);
        const markers: ChatConversationRailMarker[] = [];
        response.response.content.forEach((content, index) => {
            const kind = this.getContentKind(content, inProgress);
            if (kind) {
                markers.push({ id: `${response.id}:${index}`, kind, nodeId: response.id, requestId: response.requestId, contentIndex: index });
            }
        });
        // A failed response usually shows its error as an error part, which has a marker of its own.
        if (response.isError && !response.response.content.some(content => ErrorChatResponseContent.is(content))) {
            markers.push({ id: `${response.id}:error`, kind: 'error', nodeId: response.id, requestId: response.requestId });
        }
        return markers;
    }

    /** The kind of marker a part of a response gets, or `undefined` if it gets none. */
    protected getContentKind(content: ChatResponseContent, inProgress: boolean): ChatConversationRailMarkerKind | undefined {
        if (inProgress && this.isAwaitingInteraction(content)) {
            return 'waiting';
        }
        for (const contribution of this.contributions.getContributions()) {
            const kind = contribution.getContentKind(content);
            if (kind) {
                return kind;
            }
        }
        if (ToolCallChatResponseContent.is(content)) {
            if (!content.finished) {
                return undefined;
            }
            if (this.getToolCallError(content) !== undefined) {
                return 'error';
            }
            // Only a tool call the user was asked about is a decision: one that was allowed or denied automatically is not.
            return content.confirmationRequested ? 'decision' : undefined;
        }
        if (QuestionResponseContent.is(content)) {
            return content.selectedOption || content.selectedOptions?.length ? 'decision' : undefined;
        }
        // Agents also report errors as a part of a response that does not fail as a whole.
        return ErrorChatResponseContent.is(content) ? 'error' : undefined;
    }

    /** Whether a part of a response requires an action of the user right now. */
    protected isAwaitingInteraction(content: ChatResponseContent): boolean {
        return InteractiveContent.is(content) && (content.isAwaitingInteraction ?? !content.isResolved);
    }
}
