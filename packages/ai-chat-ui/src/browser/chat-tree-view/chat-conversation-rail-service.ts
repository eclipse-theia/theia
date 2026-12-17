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
    ChatModel, ChatResponseContent, ChatResponseModel, ErrorChatResponseContent, InteractiveContent, QuestionResponseContent, ToolCallChatResponseContent
} from '@theia/ai-chat';
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { inject, injectable, named } from '@theia/core/shared/inversify';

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

export type ChatConversationRailMarkerKind = 'request' | 'decision' | 'waiting' | 'error';

export const ChatConversationRailService = Symbol('ChatConversationRailService');
export interface ChatConversationRailService {
    /** Returns the markers of the active branch of the given conversation, in order. */
    getMarkers(model: ChatModel): ChatConversationRailMarker[];
    /** Merges the markers to one per request when the rail has room for fewer markers than given. */
    fitMarkers(markers: ChatConversationRailMarker[], capacity: number): ChatConversationRailMarker[];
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
}

@injectable()
export class ChatConversationRailServiceImpl implements ChatConversationRailService {

    @inject(ContributionProvider) @named(ChatConversationRailContribution)
    protected readonly contributions: ContributionProvider<ChatConversationRailContribution>;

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

    protected getResponseMarkers(response: ChatResponseModel): ChatConversationRailMarker[] {
        const inProgress = !response.isComplete && !response.isCanceled;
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
            if (ToolCallChatResponseContent.isErrorResult(content.result)) {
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
