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
import {
    ChatModel,
    ChatResponseContent,
    ErrorChatResponseContentImpl,
    InteractiveContent,
    MarkdownChatResponseContentImpl,
    MutableChatRequestModel,
    QuestionResponseContentImpl,
    ToolCallChatResponseContentImpl
} from '@theia/ai-chat';
import { Container } from '@theia/core/shared/inversify';
import { bindContributionProvider } from '@theia/core/lib/common/contribution-provider';
import {
    ChatConversationRailContribution, ChatConversationRailMarker, ChatConversationRailMarkerKind, ChatConversationRailServiceImpl
} from './chat-conversation-rail-service.js';

interface TestResponseState {
    content?: ChatResponseContent[];
    isComplete?: boolean;
    isCanceled?: boolean;
    isError?: boolean;
}

describe('ChatConversationRailServiceImpl', () => {

    let service: ChatConversationRailServiceImpl;

    beforeEach(() => {
        service = createService();
    });

    /** Creates a model with one request per given response state. The ids are `request-<n>` and `response-<n>`. */
    function createModel(...responses: TestResponseState[]): ChatModel {
        const branches = responses.map((state, index) => ({
            get: () => ({
                id: `request-${index}`,
                response: {
                    id: `response-${index}`,
                    requestId: `request-${index}`,
                    isComplete: state.isComplete ?? true,
                    isCanceled: state.isCanceled ?? false,
                    isError: state.isError ?? false,
                    response: { content: state.content ?? [] }
                }
            })
        }));
        return { getBranches: () => branches } as unknown as ChatModel;
    }

    function createService(...contributions: ChatConversationRailContribution[]): ChatConversationRailServiceImpl {
        const container = new Container();
        bindContributionProvider(container, ChatConversationRailContribution);
        contributions.forEach(contribution => container.bind(ChatConversationRailContribution).toConstantValue(contribution));
        container.bind(ChatConversationRailServiceImpl).toSelf();
        return container.get(ChatConversationRailServiceImpl);
    }

    function createToolCall(): ToolCallChatResponseContentImpl {
        return new ToolCallChatResponseContentImpl('tool-call', 'tool', '{}');
    }

    /** Creates a question that can be answered, as it has a request and a handler. */
    function createQuestion(selectedOption?: { text: string }): QuestionResponseContentImpl {
        // The type guard of the question requires an instance of the request model.
        const request: MutableChatRequestModel = Object.create(MutableChatRequestModel.prototype);
        Object.defineProperty(request, 'response', {
            value: {
                fireInteractionNeeded: () => { },
                response: { responseContentChanged: () => { } }
            }
        });
        return new QuestionResponseContentImpl('Which one?', [{ text: 'a' }, { text: 'b' }], request, () => { }, { selectedOption });
    }

    function kinds(markers: ChatConversationRailMarker[]): ChatConversationRailMarkerKind[] {
        return markers.map(marker => marker.kind);
    }

    function createMarker(requestId: string, kind: ChatConversationRailMarkerKind, suffix = ''): ChatConversationRailMarker {
        const isRequest = kind === 'request';
        return {
            id: isRequest ? requestId : `${requestId}-response:${suffix}`,
            kind,
            nodeId: isRequest ? requestId : `${requestId}-response`,
            requestId
        };
    }

    describe('getMarkers', () => {

        it('returns no markers for an empty conversation', () => {
            expect(service.getMarkers(createModel())).to.deep.equal([]);
        });

        it('returns one request marker per request, in order', () => {
            const markers = service.getMarkers(createModel({}, {}));
            expect(markers).to.deep.equal([
                { id: 'request-0', kind: 'request', nodeId: 'request-0', requestId: 'request-0' },
                { id: 'request-1', kind: 'request', nodeId: 'request-1', requestId: 'request-1' }
            ]);
        });

        it('returns no markers for content without a decision or an error', () => {
            const finishedToolCall = createToolCall();
            finishedToolCall.complete({ content: [{ type: 'text', text: 'ok' }] });
            const markers = service.getMarkers(createModel({
                content: [new MarkdownChatResponseContentImpl('text'), finishedToolCall, createToolCall()]
            }));
            expect(kinds(markers)).to.deep.equal(['request']);
        });

        it('marks a tool call that awaits confirmation as waiting, pointing to the response', () => {
            const toolCall = createToolCall();
            toolCall.requestUserConfirmation();
            const markers = service.getMarkers(createModel({ isComplete: false, content: [new MarkdownChatResponseContentImpl('text'), toolCall] }));
            expect(markers[1]).to.deep.equal({ id: 'response-0:1', kind: 'waiting', nodeId: 'response-0', requestId: 'request-0', contentIndex: 1 });
        });

        it('marks a tool call that awaits input of the user as waiting', () => {
            const toolCall = createToolCall();
            toolCall.requestUserInput();
            const markers = service.getMarkers(createModel({ isComplete: false, content: [toolCall] }));
            expect(kinds(markers)).to.deep.equal(['request', 'waiting']);
        });

        it('marks any other unresolved interactive content as waiting while the response is in progress', () => {
            const createInteractiveContent = (): ChatResponseContent & InteractiveContent => ({
                kind: 'custom',
                interactionId: 'custom-interaction',
                isResolved: false,
                whenResolved: new Promise<void>(() => { })
            });
            const markers = service.getMarkers(createModel(
                { isComplete: false, content: [createInteractiveContent()] },
                { isComplete: true, content: [createInteractiveContent()] }
            ));
            expect(kinds(markers)).to.deep.equal(['request', 'waiting', 'request']);
        });

        it('does not mark a tool call as waiting once the response is complete or canceled', () => {
            const completed = createToolCall();
            completed.requestUserConfirmation();
            const canceled = createToolCall();
            canceled.requestUserConfirmation();
            const markers = service.getMarkers(createModel(
                { isComplete: true, content: [completed] },
                { isComplete: false, isCanceled: true, content: [canceled] }
            ));
            expect(kinds(markers)).to.deep.equal(['request', 'request']);
        });

        it('does not mark a tool call the user allowed while it runs', () => {
            const toolCall = createToolCall();
            toolCall.requestUserConfirmation();
            toolCall.confirm();
            const markers = service.getMarkers(createModel({ isComplete: false, content: [toolCall] }));
            expect(kinds(markers)).to.deep.equal(['request']);
        });

        it('marks a tool call the user allowed as decision once it finished', () => {
            const toolCall = createToolCall();
            toolCall.requestUserConfirmation();
            toolCall.confirm();
            toolCall.complete({ content: [{ type: 'text', text: 'done' }] });
            const markers = service.getMarkers(createModel({ content: [toolCall] }));
            expect(markers[1]).to.deep.equal({ id: 'response-0:0', kind: 'decision', nodeId: 'response-0', requestId: 'request-0', contentIndex: 0 });
        });

        it('marks a tool call the user allowed as error when it failed', () => {
            const toolCall = createToolCall();
            toolCall.requestUserConfirmation();
            toolCall.confirm();
            toolCall.complete({ content: [{ type: 'error', data: 'failed' }] });
            const markers = service.getMarkers(createModel({ content: [toolCall] }));
            expect(kinds(markers)).to.deep.equal(['request', 'error']);
        });

        it('does not mark a tool call that was allowed without asking the user', () => {
            const toolCall = createToolCall();
            toolCall.confirm();
            toolCall.complete({ content: [{ type: 'text', text: 'done' }] });
            const markers = service.getMarkers(createModel({ content: [toolCall] }));
            expect(kinds(markers)).to.deep.equal(['request']);
        });

        it('does not mark a tool call that was denied without asking the user', () => {
            const toolCall = createToolCall();
            toolCall.deny('disabled');
            const markers = service.getMarkers(createModel({ content: [toolCall] }));
            expect(kinds(markers)).to.deep.equal(['request']);
        });

        it('marks a restored tool call the user was asked about as decision', () => {
            const toolCall = new ToolCallChatResponseContentImpl('tool-call', 'tool', '{}', true, 'result', undefined, true);
            const markers = service.getMarkers(createModel({ content: [toolCall] }));
            expect(kinds(markers)).to.deep.equal(['request', 'decision']);
        });

        it('marks a denied tool call as decision', () => {
            const toolCall = createToolCall();
            toolCall.requestUserConfirmation();
            toolCall.deny('no');
            const markers = service.getMarkers(createModel({ isComplete: false, content: [toolCall] }));
            expect(kinds(markers)).to.deep.equal(['request', 'decision']);
        });

        it('marks a tool call that finished with an error result as error', () => {
            const toolCall = createToolCall();
            toolCall.complete({ content: [{ type: 'error', data: 'failed' }] });
            const markers = service.getMarkers(createModel({ content: [toolCall] }));
            expect(kinds(markers)).to.deep.equal(['request', 'error']);
        });

        it('marks an answered question as decision', () => {
            const markers = service.getMarkers(createModel({ content: [createQuestion({ text: 'a' })] }));
            expect(kinds(markers)).to.deep.equal(['request', 'decision']);
        });

        it('marks an unanswered question as waiting only while the response is in progress', () => {
            const markers = service.getMarkers(createModel(
                { isComplete: false, content: [createQuestion()] },
                { isComplete: true, content: [createQuestion()] }
            ));
            expect(kinds(markers)).to.deep.equal(['request', 'waiting', 'request']);
        });

        it('does not mark a skipped question, even while the response is in progress', () => {
            const question = createQuestion();
            question.selectedOptions = [];
            const markers = service.getMarkers(createModel({ isComplete: false, content: [question] }));
            expect(kinds(markers)).to.deep.equal(['request']);
        });

        it('does not mark an unanswered question that can no longer be answered', () => {
            const question = new QuestionResponseContentImpl('Which one?', [{ text: 'a' }], undefined, undefined);
            const markers = service.getMarkers(createModel({ isComplete: false, content: [question] }));
            expect(kinds(markers)).to.deep.equal(['request']);
        });

        it('adds an error marker for a failed response after the markers of its content', () => {
            const toolCall = createToolCall();
            toolCall.requestUserConfirmation();
            toolCall.deny();
            const markers = service.getMarkers(createModel({ isError: true, content: [toolCall] }));
            expect(kinds(markers)).to.deep.equal(['request', 'decision', 'error']);
            expect(markers[2]).to.deep.equal({ id: 'response-0:error', kind: 'error', nodeId: 'response-0', requestId: 'request-0' });
        });

        it('marks the error part of a failed response instead of the response', () => {
            const markers = service.getMarkers(createModel({
                isError: true,
                content: [new MarkdownChatResponseContentImpl('text'), new ErrorChatResponseContentImpl(new Error('failed')), new MarkdownChatResponseContentImpl('more')]
            }));
            expect(markers.slice(1)).to.deep.equal([{ id: 'response-0:1', kind: 'error', nodeId: 'response-0', requestId: 'request-0', contentIndex: 1 }]);
        });

        it('marks an error part of a response that did not fail', () => {
            const markers = service.getMarkers(createModel({ content: [new ErrorChatResponseContentImpl(new Error('failed')), new MarkdownChatResponseContentImpl('text')] }));
            expect(markers.slice(1)).to.deep.equal([{ id: 'response-0:0', kind: 'error', nodeId: 'response-0', requestId: 'request-0', contentIndex: 0 }]);
        });

        it('gives every marker a unique id', () => {
            const first = createToolCall();
            first.complete({ content: [{ type: 'error', data: 'failed' }] });
            const second = createToolCall();
            second.complete({ content: [{ type: 'error', data: 'failed' }] });
            const markers = service.getMarkers(createModel({ isError: true, content: [first, second] }, { content: [createQuestion({ text: 'a' })] }));
            expect(new Set(markers.map(marker => marker.id)).size).to.equal(markers.length);
        });
    });

    describe('contributions', () => {

        const markEverythingAsError: ChatConversationRailContribution = { getContentKind: () => 'error' };

        it('uses the kind of a contribution for a part the rail would not mark', () => {
            const markers = createService(markEverythingAsError).getMarkers(createModel({ content: [new MarkdownChatResponseContentImpl('text')] }));
            expect(markers[1]).to.deep.equal({ id: 'response-0:0', kind: 'error', nodeId: 'response-0', requestId: 'request-0', contentIndex: 0 });
        });

        it('prefers the kind of a contribution over its own', () => {
            const toolCall = createToolCall();
            toolCall.requestUserConfirmation();
            toolCall.confirm();
            toolCall.complete({ content: [{ type: 'text', text: 'done' }] });
            expect(kinds(createService(markEverythingAsError).getMarkers(createModel({ content: [toolCall] })))).to.deep.equal(['request', 'error']);
        });

        it('falls back to its own kind when no contribution returns one', () => {
            const toolCall = createToolCall();
            toolCall.requestUserConfirmation();
            toolCall.deny();
            const railService = createService({ getContentKind: () => undefined });
            expect(kinds(railService.getMarkers(createModel({ content: [toolCall] })))).to.deep.equal(['request', 'decision']);
        });

        it('uses the first kind that a contribution returns', () => {
            const railService = createService({ getContentKind: () => undefined }, { getContentKind: () => 'decision' }, markEverythingAsError);
            expect(kinds(railService.getMarkers(createModel({ content: [new MarkdownChatResponseContentImpl('text')] })))).to.deep.equal(['request', 'decision']);
        });

        it('marks a part that waits for the user as waiting, whatever a contribution returns', () => {
            const toolCall = createToolCall();
            toolCall.requestUserConfirmation();
            const markers = createService(markEverythingAsError).getMarkers(createModel({ isComplete: false, content: [toolCall] }));
            expect(kinds(markers)).to.deep.equal(['request', 'waiting']);
        });
    });

    describe('fitMarkers', () => {

        it('returns the markers unchanged when they fit', () => {
            const markers = [createMarker('a', 'request'), createMarker('a', 'decision', '0'), createMarker('b', 'request')];
            expect(service.fitMarkers(markers, 3)).to.equal(markers);
        });

        it('merges the markers to one per request when they do not fit', () => {
            const markers = [createMarker('a', 'request'), createMarker('a', 'decision', '0'), createMarker('b', 'request')];
            expect(service.fitMarkers(markers, 2)).to.deep.equal([
                { id: 'a', kind: 'request', nodeId: 'a', requestId: 'a' },
                { id: 'b', kind: 'request', nodeId: 'b', requestId: 'b' }
            ]);
        });

        it('keeps one marker per request even if the merged markers do not fit either', () => {
            const markers = [createMarker('a', 'request'), createMarker('b', 'request'), createMarker('c', 'request')];
            expect(service.fitMarkers(markers, 1).map(marker => marker.id)).to.deep.equal(['a', 'b', 'c']);
        });

        it('shows an error of the request on the merged marker', () => {
            const markers = [createMarker('a', 'request'), createMarker('a', 'decision', '0'), createMarker('a', 'error', 'error')];
            expect(kinds(service.fitMarkers(markers, 1))).to.deep.equal(['error']);
        });

        it('prefers a pending decision over an error, in either order', () => {
            const waitingFirst = [createMarker('a', 'request'), createMarker('a', 'waiting', '0'), createMarker('a', 'error', '1')];
            const errorFirst = [createMarker('a', 'request'), createMarker('a', 'error', '0'), createMarker('a', 'waiting', '1')];
            expect(kinds(service.fitMarkers(waitingFirst, 1))).to.deep.equal(['waiting']);
            expect(kinds(service.fitMarkers(errorFirst, 1))).to.deep.equal(['waiting']);
        });

        it('does not modify the given markers', () => {
            const markers = [createMarker('a', 'request'), createMarker('a', 'error', 'error')];
            service.fitMarkers(markers, 1);
            expect(kinds(markers)).to.deep.equal(['request', 'error']);
        });
    });
});
