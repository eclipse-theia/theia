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
    ChatAgentService,
    ChatModel,
    ChatResponseContent,
    ErrorChatResponseContentImpl,
    InteractiveContent,
    MarkdownChatResponseContentImpl,
    MutableChatRequestModel,
    QuestionResponseContentImpl,
    ToolCallChatResponseContent,
    ToolCallChatResponseContentImpl
} from '@theia/ai-chat';
import { Container } from '@theia/core/shared/inversify';
import { bindContributionProvider } from '@theia/core/lib/common/contribution-provider';
import {
    ChatConversationRailContribution, ChatConversationRailMarker, ChatConversationRailMarkerKind, ChatConversationRailPreview, ChatConversationRailServiceImpl
} from './chat-conversation-rail-service.js';

interface TestResponseState {
    /** The text of the request. */
    text?: string;
    displayText?: string;
    /** The id of the agent that answered. The agent `coder` has the name `Coder`, any other agent is unknown. */
    agentId?: string;
    content?: ChatResponseContent[];
    isComplete?: boolean;
    isCanceled?: boolean;
    isError?: boolean;
    errorMessage?: string;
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
                request: { text: state.text ?? `text-${index}`, displayText: state.displayText },
                response: {
                    id: `response-${index}`,
                    requestId: `request-${index}`,
                    agentId: state.agentId,
                    isComplete: state.isComplete ?? true,
                    isCanceled: state.isCanceled ?? false,
                    isError: state.isError ?? false,
                    errorObject: state.errorMessage ? new Error(state.errorMessage) : undefined,
                    response: { content: state.content ?? [] }
                }
            })
        }));
        return { getBranches: () => branches, getRequests: () => branches.map(branch => branch.get()) } as unknown as ChatModel;
    }

    function createService(...contributions: ChatConversationRailContribution[]): ChatConversationRailServiceImpl {
        const container = new Container();
        bindContributionProvider(container, ChatConversationRailContribution);
        contributions.forEach(contribution => container.bind(ChatConversationRailContribution).toConstantValue(contribution));
        container.bind(ChatAgentService).toConstantValue({
            getAgent: (id: string) => id === 'coder' ? { id, name: 'Coder' } : undefined
        } as unknown as ChatAgentService);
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

        it('marks a tool call as error whose result has an error property, as object or as JSON string', () => {
            const asString = createToolCall();
            asString.complete(JSON.stringify({ error: 'File not found' }));
            const asObject = createToolCall();
            asObject.complete({ error: 'File not found' });
            expect(kinds(service.getMarkers(createModel({ content: [asString, asObject] })))).to.deep.equal(['request', 'error', 'error']);
        });

        it('marks a failed tool call as error also if the user allowed it', () => {
            const toolCall = createToolCall();
            toolCall.requestUserConfirmation();
            toolCall.confirm();
            toolCall.complete(JSON.stringify({ error: 'File not found' }));
            expect(kinds(service.getMarkers(createModel({ content: [toolCall] })))).to.deep.equal(['request', 'error']);
        });

        it('does not mark a tool call as error whose result only mentions an error', () => {
            const text = createToolCall();
            text.complete('error: this is the content of a log file');
            const empty = createToolCall();
            empty.complete(JSON.stringify({ error: '', files: [] }));
            const list = createToolCall();
            list.complete(JSON.stringify(['error']));
            expect(kinds(service.getMarkers(createModel({ content: [text, empty, list] })))).to.deep.equal(['request']);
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

    describe('getPreview', () => {

        const requestMarker = (index: number): ChatConversationRailMarker =>
            ({ id: `request-${index}`, kind: 'request', nodeId: `request-${index}`, requestId: `request-${index}` });

        it('shows the text of the request for a request marker', () => {
            const model = createModel({ text: 'first' }, { text: 'second' });
            expect(service.getPreview(model, requestMarker(1))?.title).to.equal('second');
        });

        it('prefers the text that was displayed to the user', () => {
            const model = createModel({ text: 'sent to the model', displayText: 'shown to the user' });
            expect(service.getPreview(model, requestMarker(0))?.title).to.equal('shown to the user');
        });

        it('puts the text of the request on one line', () => {
            const model = createModel({ text: '  fix the\n\n  failing\ttests ' });
            expect(service.getPreview(model, requestMarker(0))?.title).to.equal('fix the failing tests');
        });

        it('cuts a long text of a request', () => {
            const title = service.getPreview(createModel({ text: 'a'.repeat(500) }), requestMarker(0))?.title;
            expect(title).to.equal(`${'a'.repeat(119)}\u2026`);
        });

        it('names the agent that answered', () => {
            expect(service.getPreview(createModel({ agentId: 'coder' }), requestMarker(0))?.detail).to.equal('Coder');
        });

        it('falls back to a generic name for an unknown agent and for a response without agent', () => {
            expect(service.getPreview(createModel({ agentId: 'unknown' }), requestMarker(0))?.detail).to.equal('AI');
            expect(service.getPreview(createModel({}), requestMarker(0))?.detail).to.equal('AI');
        });

        it('counts the tool calls of the response', () => {
            const one = createModel({ agentId: 'coder', content: [new MarkdownChatResponseContentImpl('text'), createToolCall()] });
            const two = createModel({ agentId: 'coder', content: [createToolCall(), createToolCall()] });
            expect(service.getPreview(one, requestMarker(0))?.detail).to.equal('Coder \u00B7 1 tool call');
            expect(service.getPreview(two, requestMarker(0))?.detail).to.equal('Coder \u00B7 2 tool calls');
        });

        it('counts the parts of the response that failed', () => {
            const failed = createToolCall();
            failed.complete({ content: [{ type: 'error', data: 'failed' }] });
            const model = createModel({ agentId: 'coder', content: [createToolCall(), failed, new ErrorChatResponseContentImpl(new Error('failed'))] });
            expect(service.getPreview(model, requestMarker(0))?.detail).to.equal('Coder \u00B7 2 tool calls \u00B7 2 failed');
        });

        it('counts a part as failed that a contribution marks as error', () => {
            const railService = createService({ getContentKind: content => ToolCallChatResponseContent.is(content) ? 'error' : undefined });
            const model = createModel({ agentId: 'coder', content: [createToolCall()] });
            expect(railService.getPreview(model, requestMarker(0))?.detail).to.equal('Coder \u00B7 1 tool call \u00B7 1 failed');
        });

        it('says that a response failed that has no part reporting the error', () => {
            const model = createModel({ agentId: 'coder', isError: true, content: [new MarkdownChatResponseContentImpl('text')] });
            expect(service.getPreview(model, requestMarker(0))?.detail).to.equal('Coder \u00B7 failed');
        });

        it('shows the request for a marker that stands for all markers of a request', () => {
            const model = createModel({ text: 'first', agentId: 'coder', isError: true });
            const merged = service.fitMarkers(service.getMarkers(model), 1)[0];
            expect(merged.kind).to.equal('error');
            expect(service.getPreview(model, merged)).to.deep.equal({ title: 'first', detail: 'Coder \u00B7 failed' });
        });

        /** The preview of the marker of the only part of the only response. */
        function partPreview(state: TestResponseState): ChatConversationRailPreview | undefined {
            const model = createModel(state);
            return service.getPreview(model, service.getMarkers(model)[1]);
        }

        it('shows a tool call with its arguments and that the user allowed it', () => {
            const toolCall = new ToolCallChatResponseContentImpl('tool-call', 'readFile', '{"path":"src/index.ts"}');
            toolCall.requestUserConfirmation();
            toolCall.confirm();
            toolCall.complete({ content: [{ type: 'text', text: 'done' }] });
            expect(partPreview({ content: [toolCall] })).to.deep.equal({ title: 'readFile: src/index.ts', detail: 'Allowed' });
        });

        it('shows that the user denied a tool call, with the reason', () => {
            const withoutReason = createToolCall();
            withoutReason.requestUserConfirmation();
            withoutReason.deny();
            expect(partPreview({ content: [withoutReason] })).to.deep.equal({ title: 'tool', detail: 'Denied' });

            const withReason = createToolCall();
            withReason.requestUserConfirmation();
            withReason.deny('too risky');
            expect(partPreview({ content: [withReason] })?.detail).to.equal('Denied: too risky');
        });

        it('shows that a tool call waits for the user', () => {
            const toolCall = createToolCall();
            toolCall.requestUserConfirmation();
            expect(partPreview({ isComplete: false, content: [toolCall] })).to.deep.equal({ title: 'tool', detail: 'Waiting for your confirmation' });
        });

        it('shows the error of a tool call that failed', () => {
            const toolCall = createToolCall();
            toolCall.complete({ content: [{ type: 'error', data: 'file not found' }] });
            expect(partPreview({ content: [toolCall] })).to.deep.equal({ title: 'tool', detail: 'file not found' });
        });

        it('shows the error property of the result of a tool call that failed', () => {
            const toolCall = createToolCall();
            toolCall.complete(JSON.stringify({ error: 'File not found' }));
            expect(partPreview({ content: [toolCall] })).to.deep.equal({ title: 'tool', detail: 'File not found' });
        });

        it('shows a question with its answer', () => {
            expect(partPreview({ content: [createQuestion({ text: 'a' })] })).to.deep.equal({ title: 'Which one?', detail: 'a' });
        });

        it('shows that a question waits for the user', () => {
            expect(partPreview({ isComplete: false, content: [createQuestion()] })).to.deep.equal({ title: 'Which one?', detail: 'Waiting for your answer' });
        });

        it('shows the message of an error part', () => {
            expect(partPreview({ content: [new ErrorChatResponseContentImpl(new Error('rate limit reached'))] })).to.deep.equal({ title: 'rate limit reached' });
        });

        it('shows the error of a response that failed without a part reporting it', () => {
            expect(partPreview({ isError: true, errorMessage: 'connection lost' })).to.deep.equal({ title: 'connection lost' });
        });

        it('shows the text of a part that a contribution marks', () => {
            const railService = createService({ getContentKind: () => 'error' });
            const model = createModel({ content: [new MarkdownChatResponseContentImpl('something went wrong')] });
            expect(railService.getPreview(model, railService.getMarkers(model)[1])).to.deep.equal({ title: 'something went wrong' });
        });

        it('uses the lines of a contribution for the preview of a part and its own for the rest', () => {
            const toolCall = createToolCall();
            toolCall.requestUserConfirmation();
            toolCall.confirm();
            toolCall.complete({ content: [{ type: 'text', text: 'done' }] });
            const titleOnly = createService({ getContentKind: () => undefined, getContentPreview: () => ({ title: 'npm test' }) });
            const model = createModel({ content: [toolCall] });
            expect(titleOnly.getPreview(model, titleOnly.getMarkers(model)[1])).to.deep.equal({ title: 'npm test', detail: 'Allowed' });

            const both = createService({ getContentKind: () => undefined, getContentPreview: () => ({ title: 'npm test', detail: 'Exit code 1' }) });
            expect(both.getPreview(model, both.getMarkers(model)[1])).to.deep.equal({ title: 'npm test', detail: 'Exit code 1' });
        });

        it('returns no preview for a part that no longer exists', () => {
            const marker: ChatConversationRailMarker = { id: 'response-0:3', kind: 'error', nodeId: 'response-0', requestId: 'request-0', contentIndex: 3 };
            expect(service.getPreview(createModel({}), marker)).to.equal(undefined);
        });

        it('returns no preview for a request that is not part of the conversation', () => {
            expect(service.getPreview(createModel({}), requestMarker(5))).to.equal(undefined);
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
