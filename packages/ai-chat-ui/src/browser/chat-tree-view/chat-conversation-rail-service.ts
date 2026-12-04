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
import { ChatModel, ChatResponseContent, ChatResponseModel, InteractiveContent, QuestionResponseContent, ToolCallChatResponseContent } from '@theia/ai-chat';
import { injectable } from '@theia/core/shared/inversify';

export interface ChatConversationRailMarker {
    /** Unique id of the marker. */
    id: string;
    kind: ChatConversationRailMarkerKind;
    /** Id of the tree node (row) that is revealed when the marker is clicked. */
    nodeId: string;
    /** Id of the request the marker belongs to, also for markers of the response. */
    requestId: string;
}

export type ChatConversationRailMarkerKind = 'request' | 'decision' | 'waiting' | 'error';

export const ChatConversationRailService = Symbol('ChatConversationRailService');
export interface ChatConversationRailService {
    /** Returns the markers of the active branch of the given conversation, in order. */
    getMarkers(model: ChatModel): ChatConversationRailMarker[];
    /** Merges the markers to one per request when they do not fit into a rail of the given height. */
    fitMarkers(markers: ChatConversationRailMarker[], railHeight: number): ChatConversationRailMarker[];
}

@injectable()
export class ChatConversationRailServiceImpl implements ChatConversationRailService {

    /** Minimum height of a marker in pixels. Keep in sync with `--chat-conversation-rail-marker-spacing`. */
    static readonly MARKER_MIN_SPACING = 18;

    getMarkers(model: ChatModel): ChatConversationRailMarker[] {
        return model.getBranches().flatMap(branch => {
            const request = branch.get();
            return [
                { id: request.id, kind: 'request', nodeId: request.id, requestId: request.id },
                ...this.getResponseMarkers(request.response)
            ];
        });
    }

    fitMarkers(markers: ChatConversationRailMarker[], railHeight: number): ChatConversationRailMarker[] {
        const capacity = Math.floor(railHeight / ChatConversationRailServiceImpl.MARKER_MIN_SPACING);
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
                markers.push({ id: `${response.id}:${index}`, kind, nodeId: response.id, requestId: response.requestId });
            }
        });
        if (response.isError) {
            markers.push({ id: `${response.id}:error`, kind: 'error', nodeId: response.id, requestId: response.requestId });
        }
        return markers;
    }

    /** The kind of marker a part of a response gets, or `undefined` if it gets none. */
    protected getContentKind(content: ChatResponseContent, inProgress: boolean): ChatConversationRailMarkerKind | undefined {
        if (inProgress && this.isAwaitingInteraction(content)) {
            return 'waiting';
        }
        if (ToolCallChatResponseContent.is(content)) {
            if (ToolCallChatResponseContent.isDenialResult(content.result)) {
                return 'decision';
            }
            return content.finished && ToolCallChatResponseContent.isErrorResult(content.result) ? 'error' : undefined;
        }
        if (QuestionResponseContent.is(content)) {
            return content.selectedOption || content.selectedOptions?.length ? 'decision' : undefined;
        }
        return undefined;
    }

    /** Whether a part of a response requires an action of the user right now. */
    protected isAwaitingInteraction(content: ChatResponseContent): boolean {
        return InteractiveContent.is(content) && (content.isAwaitingInteraction ?? !content.isResolved);
    }
}
