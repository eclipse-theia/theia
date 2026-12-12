// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH and others.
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
import * as sinon from 'sinon';
import { CancellationError, CancellationTokenSource, ILogger } from '@theia/core';
import { Container, injectable, interfaces } from '@theia/core/shared/inversify';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { Deferred } from '@theia/core/lib/common/promise-util';
import {
    createToolCallError,
    ExecutableTool,
    isTextResponsePart,
    isToolCallResponsePart,
    isUsageResponsePart,
    LanguageModelStreamResponsePart,
    ToolInvocation,
    ToolCallExecutionOptions,
    ToolCallExecutor,
    ToolCallOutcome,
    ToolCallExecutorImpl,
    ToolRequest,
    UserRequest
} from '@theia/ai-core';
import { ChatCompletionStreamingAsyncIterator, ChatCompletionToolLoopOptions } from './openai-chat-completion-stream.js';
import { OpenAiStreamingRetry } from './openai-streaming-retry.js';
import { OpenAiModelUtils } from './openai-model-utils.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** A fake of the OpenAI chat-completion stream: async-iterable over chunks and an abortable controller. */
class FakeStream {
    readonly controller = { abort: sinon.spy() } as unknown as AbortController;
    constructor(protected readonly chunks: any[], protected readonly gate?: Promise<void>, protected readonly error?: Error) { }
    async *[Symbol.asyncIterator](): AsyncIterator<any> {
        if (this.gate) {
            await this.gate;
        }
        for (const chunk of this.chunks) {
            yield chunk;
        }
        if (this.error) {
            throw this.error;
        }
    }
}

function textChunk(content: string): any {
    return { choices: [{ delta: { content } }] };
}

function toolChunk(index: number, id: string, name: string, args: string): any {
    return { choices: [{ delta: { tool_calls: [{ index, id, function: { name, arguments: args } }] } }] };
}

/** A delta carrying only the tool call's ID, as a provider might stream it before the function name. */
function toolIdOnlyChunk(index: number, id: string): any {
    return { choices: [{ delta: { tool_calls: [{ index, id }] } }] };
}

/** A delta carrying only (a fragment of) the tool call's function name. */
function toolNameChunk(index: number, name: string): any {
    return { choices: [{ delta: { tool_calls: [{ index, function: { name } }] } }] };
}

function usageChunk(inputTokens: number, outputTokens: number): any {
    return { choices: [{ delta: {} }], usage: { prompt_tokens: inputTokens, completion_tokens: outputTokens } };
}

interface FakeOpenAi {
    readonly calls: any[];
    /** The abort signals passed to `create`, in call order. */
    readonly signals: (AbortSignal | undefined)[];
    readonly chat: { completions: { create: (body: any, options?: any) => Promise<FakeStream> } };
}

/**
 * Returns the queued streams in order; records the request bodies and abort signals passed to `create`.
 * Like the OpenAI SDK, an abort of the request signal is forwarded to the controller of the stream that
 * the request produces. `createGate`, if given, holds `create` pending, to model a request in flight.
 */
function fakeOpenAi(streams: FakeStream[], createGate?: Promise<void>): FakeOpenAi {
    const calls: any[] = [];
    const signals: (AbortSignal | undefined)[] = [];
    return {
        calls,
        signals,
        chat: {
            completions: {
                create: async (body: any, options?: any) => {
                    calls.push(body);
                    signals.push(options?.signal);
                    const stream = streams.shift()!;
                    options?.signal?.addEventListener('abort', () => stream.controller.abort(), { once: true });
                    await createGate;
                    return stream;
                }
            }
        }
    };
}

function toolRequest(name: string, handler: ToolRequest['handler']): ToolRequest {
    return { id: name, name, parameters: { type: 'object', properties: {} }, handler };
}

/** Resolves an executor (or executor subclass) through DI so its named logger is injected. */
function withLogger<T>(constructor: interfaces.Newable<T>): T {
    const container = new Container();
    container.bind(ILogger).to(MockLogger);
    container.bind<T>(constructor).toSelf();
    return container.get<T>(constructor);
}

function makeIterator(
    openai: FakeOpenAi,
    overrides: Partial<ChatCompletionToolLoopOptions> = {},
    toolCallExecutor: ToolCallExecutor = withLogger(ToolCallExecutorImpl)
): ChatCompletionStreamingAsyncIterator {
    const defaultRequest: UserRequest = {
        sessionId: 'session',
        requestId: 'request',
        messages: [{ actor: 'user', type: 'text', text: 'hi' }]
    };
    const options: ChatCompletionToolLoopOptions = {
        openai: openai as any,
        model: 'gpt-test',
        request: overrides.request ?? defaultRequest,
        messages: overrides.messages ?? [{ role: 'user', content: 'hi' }],
        settings: overrides.settings ?? {},
        tools: 'tools' in overrides ? overrides.tools : [{ type: 'function', function: { name: 'a' } } as any],
        maxRetries: overrides.maxRetries ?? 0,
        imageInputSupport: overrides.imageInputSupport,
        cancellationToken: overrides.cancellationToken
    };
    const container = new Container();
    container.bind(ILogger).to(MockLogger);
    container.bind(ToolCallExecutor).toConstantValue(toolCallExecutor);
    container.bind(ChatCompletionToolLoopOptions).toConstantValue(options);
    container.bind(OpenAiStreamingRetry).toSelf();
    container.bind(OpenAiModelUtils).toSelf();
    container.bind(ChatCompletionStreamingAsyncIterator).toSelf();
    return container.get(ChatCompletionStreamingAsyncIterator);
}

async function drain(iterator: AsyncIterableIterator<LanguageModelStreamResponsePart>): Promise<LanguageModelStreamResponsePart[]> {
    const parts: LanguageModelStreamResponsePart[] = [];
    for await (const part of iterator) {
        parts.push(part);
    }
    return parts;
}

const flush = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

/** Like {@link drain}, but resolves with whatever was collected so far plus the error, instead of rejecting. */
async function collectUntilSettled(
    iterator: AsyncIterableIterator<LanguageModelStreamResponsePart>
): Promise<{ parts: LanguageModelStreamResponsePart[]; error?: unknown }> {
    const parts: LanguageModelStreamResponsePart[] = [];
    try {
        // eslint-disable-next-line no-constant-condition
        while (true) {
            const next = await iterator.next();
            if (next.done) {
                return { parts };
            }
            parts.push(next.value);
        }
    } catch (error) {
        return { parts, error };
    }
}

/** Captures the batches of tool calls passed to the executor, to assert single-turn batching. */
@injectable()
class RecordingExecutor extends ToolCallExecutorImpl {
    readonly batches: ToolInvocation[][] = [];
    override executeToolCalls(
        toolCalls: readonly ToolInvocation[],
        tools: readonly ExecutableTool[] | undefined,
        options?: ToolCallExecutionOptions
    ): Promise<ToolCallOutcome[]> {
        this.batches.push([...toolCalls]);
        return super.executeToolCalls(toolCalls, tools, options);
    }
}

describe('ChatCompletionStreamingAsyncIterator', () => {

    it('streams a plain text turn with no tool calls', async () => {
        const openai = fakeOpenAi([new FakeStream([textChunk('Hello '), textChunk('world')])]);
        const parts = await drain(makeIterator(openai));

        expect(parts.filter(isTextResponsePart).map(p => p.content)).to.deep.equal(['Hello ', 'world']);
        expect(openai.calls).to.have.lengthOf(1);
    });

    for (const withTools of [false, true]) {
        it(`quietly retries a busy stream after an empty initial chunk ${withTools ? 'with tools' : 'without tools'}`, async () => {
            const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            try {
                const busy = Object.assign(new Error('Model too busy'), { code: 'server_error' });
                const openai = fakeOpenAi([
                    new FakeStream([{ choices: [{ delta: JSON.parse('{"role":"assistant","content":"","refusal":null}') }] }], undefined, busy),
                    new FakeStream([textChunk('success')])
                ]);
                const settled = collectUntilSettled(makeIterator(openai, {
                    maxRetries: 1,
                    tools: withTools ? [{ type: 'function', function: { name: 'a' } } as any] : undefined
                }));
                await clock.tickAsync(1000);
                const { parts, error } = await settled;
                expect(error).to.equal(undefined);
                expect(parts).to.deep.equal([{ content: 'success' }]);
                expect(openai.calls).to.have.lengthOf(2);
                if (!withTools) {
                    for (const body of openai.calls) {
                        const wireBody = JSON.parse(JSON.stringify(body));
                        expect(wireBody).not.to.have.property('tools');
                        expect(wireBody).not.to.have.property('tool_choice');
                    }
                }
            } finally {
                clock.restore();
            }
        });
    }

    for (const [name, chunk] of [
        ['text', textChunk('partial')],
        ['reasoning', { choices: [{ delta: { reasoning_content: 'thinking' } }] }],
        ['refusal', { choices: [{ delta: { refusal: 'Cannot comply' } }] }],
        ['tool ID', toolIdOnlyChunk(0, 'call-a')],
        ['tool arguments', toolChunk(0, 'call-a', 'a', '{')]
    ] as const) {
        it(`does not retry a busy stream after a ${name} delta`, async () => {
            const busy = Object.assign(new Error('Model too busy'), { code: 'server_error' });
            const openai = fakeOpenAi([new FakeStream([chunk], undefined, busy), new FakeStream([textChunk('unexpected')])]);
            const handler = sinon.stub().resolves('a-result');
            const request: UserRequest = {
                sessionId: 'session', requestId: 'request', messages: [], tools: [toolRequest('a', handler)]
            };
            const { error } = await collectUntilSettled(makeIterator(openai, { request, maxRetries: 1 }));
            expect(error).to.equal(busy);
            expect(openai.calls).to.have.lengthOf(1);
            expect(handler.called).to.equal(false);
        });
    }

    it('does not execute completed tools again when retrying a later busy turn', async () => {
        const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const handler = sinon.stub().resolves('a-result');
            const request: UserRequest = {
                sessionId: 'session', requestId: 'request', messages: [], tools: [toolRequest('a', handler)]
            };
            const busy = Object.assign(new Error('Model too busy'), { code: 'server_error' });
            const openai = fakeOpenAi([
                new FakeStream([toolChunk(0, 'call-a', 'a', '{}')]),
                new FakeStream([{ choices: [{ delta: JSON.parse('{"role":"assistant","content":"","refusal":null}') }] }], undefined, busy),
                new FakeStream([textChunk('done')])
            ]);
            const settled = collectUntilSettled(makeIterator(openai, { request, maxRetries: 1 }));
            await clock.tickAsync(1000);
            const { parts, error } = await settled;
            expect(error).to.equal(undefined);
            expect(handler.callCount).to.equal(1);
            expect(openai.calls).to.have.lengthOf(3);
            expect(openai.calls[2].messages.filter((message: any) => message.role === 'tool'))
                .to.deep.equal([{ role: 'tool', tool_call_id: 'call-a', content: 'a-result' }]);
            expect(parts.filter(isToolCallResponsePart).flatMap(part => part.tool_calls).filter(call => call.finished)).to.have.lengthOf(1);
            expect(parts.filter(isTextResponsePart)).to.deep.equal([{ content: 'done' }]);
        } finally {
            clock.restore();
        }
    });

    it('emits token usage parts', async () => {
        const openai = fakeOpenAi([new FakeStream([textChunk('hi'), usageChunk(10, 4)])]);
        const parts = await drain(makeIterator(openai));

        expect(parts.filter(isUsageResponsePart)).to.deep.equal([{ input_tokens: 10, output_tokens: 4 }]);
    });

    it('executes the tool calls of a single turn concurrently and in one batch', async () => {
        // `a` only completes once `b` has started: a sequential loop would deadlock here.
        const bStarted = new Deferred<void>();
        const request: UserRequest = {
            sessionId: 'session',
            requestId: 'request',
            messages: [{ actor: 'user', type: 'text', text: 'hi' }],
            tools: [
                toolRequest('a', async () => { await bStarted.promise; return 'a-result'; }),
                toolRequest('b', async () => { bStarted.resolve(); return 'b-result'; })
            ]
        };
        const executor = withLogger(RecordingExecutor);
        const openai = fakeOpenAi([
            new FakeStream([toolChunk(0, 'call-a', 'a', '{}'), toolChunk(1, 'call-b', 'b', '{}')]),
            new FakeStream([textChunk('done')])
        ]);

        const parts = await drain(makeIterator(openai, { request }, executor));

        // Both tool calls were handed to the executor together (single turn => single batch).
        expect(executor.batches).to.have.lengthOf(1);
        expect(executor.batches[0].map(c => c.name)).to.deep.equal(['a', 'b']);

        const finished = parts.filter(isToolCallResponsePart).flatMap(p => p.tool_calls).filter(c => c.finished);
        expect(finished.map(c => c.result)).to.have.members(['a-result', 'b-result']);
        expect(parts.filter(isTextResponsePart).map(p => p.content)).to.deep.equal(['done']);
        expect(openai.calls).to.have.lengthOf(2);
    });

    it('emits open / arguments-delta / finished parts for a tool call', async () => {
        const request: UserRequest = {
            sessionId: 'session',
            requestId: 'request',
            messages: [{ actor: 'user', type: 'text', text: 'hi' }],
            tools: [toolRequest('a', async () => 'a-result')]
        };
        const openai = fakeOpenAi([
            new FakeStream([toolChunk(0, 'call-a', 'a', '{"x":1}')]),
            new FakeStream([textChunk('done')])
        ]);

        const parts = await drain(makeIterator(openai, { request }));
        const toolParts = parts.filter(isToolCallResponsePart).flatMap(p => p.tool_calls);

        const open = toolParts.find(c => c.finished === false);
        const delta = toolParts.find(c => c.argumentsDelta);
        const finished = toolParts.find(c => c.finished);
        expect(open?.function?.name).to.equal('a');
        expect(delta?.function?.arguments).to.equal('{"x":1}');
        expect(finished?.result).to.equal('a-result');
    });

    it('withholds the open tool-call part until the function name is known, even if the ID streams first', async () => {
        const request: UserRequest = {
            sessionId: 'session',
            requestId: 'request',
            messages: [{ actor: 'user', type: 'text', text: 'hi' }],
            tools: [toolRequest('a', async () => 'a-result')]
        };
        const openai = fakeOpenAi([
            new FakeStream([toolIdOnlyChunk(0, 'call-a'), toolNameChunk(0, 'a'), toolChunk(0, 'call-a', '', '{}')]),
            new FakeStream([textChunk('done')])
        ]);

        const parts = await drain(makeIterator(openai, { request }));
        const opens = parts.filter(isToolCallResponsePart).flatMap(p => p.tool_calls).filter(c => c.finished === false);

        // Exactly one "open" part, and it must already carry the (by then complete) name, never an empty one.
        expect(opens).to.have.lengthOf(1);
        expect(opens[0].function?.name).to.equal('a');
    });

    it('threads the assistant tool_calls and a matching tool message into the next turn', async () => {
        const request: UserRequest = {
            sessionId: 'session',
            requestId: 'request',
            messages: [{ actor: 'user', type: 'text', text: 'hi' }],
            tools: [toolRequest('a', async () => 'a-result')]
        };
        const openai = fakeOpenAi([
            new FakeStream([toolChunk(0, 'call-a', 'a', '{}')]),
            new FakeStream([textChunk('done')])
        ]);

        await drain(makeIterator(openai, { request }));

        const secondTurnMessages = openai.calls[1].messages;
        const assistant = secondTurnMessages[secondTurnMessages.length - 2];
        const toolMessage = secondTurnMessages[secondTurnMessages.length - 1];
        expect(assistant.role).to.equal('assistant');
        expect(assistant.tool_calls[0].id).to.equal('call-a');
        expect(assistant.tool_calls[0].function.name).to.equal('a');
        expect(toolMessage.role).to.equal('tool');
        expect(toolMessage.tool_call_id).to.equal('call-a');
        expect(toolMessage.content).to.equal('a-result');
    });

    describe('tool result images', () => {
        const imageToolRequest = (): UserRequest => ({
            sessionId: 'session',
            requestId: 'request',
            messages: [{ actor: 'user', type: 'text', text: 'hi' }],
            tools: [toolRequest('a', async () => ({
                content: [
                    { type: 'text', text: 'generated image' },
                    { type: 'image', base64data: 'aGVsbG8=', mimeType: 'image/png' }
                ]
            }))]
        });

        it('sends the images in a user message after the tool message', async () => {
            const openai = fakeOpenAi([
                new FakeStream([toolChunk(0, 'call-a', 'a', '{}')]),
                new FakeStream([textChunk('done')])
            ]);

            await drain(makeIterator(openai, { request: imageToolRequest() }));

            const secondTurnMessages = openai.calls[1].messages;
            expect(secondTurnMessages.slice(-2)).to.deep.equal([
                { role: 'tool', tool_call_id: 'call-a', content: 'generated image\n[image attached]' },
                { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } }] }
            ]);
        });

        it('sends only the placeholder text when the model does not accept images', async () => {
            const openai = fakeOpenAi([
                new FakeStream([toolChunk(0, 'call-a', 'a', '{}')]),
                new FakeStream([textChunk('done')])
            ]);

            await drain(makeIterator(openai, { request: imageToolRequest(), imageInputSupport: false }));

            const secondTurnMessages = openai.calls[1].messages;
            expect(secondTurnMessages[secondTurnMessages.length - 1]).to.deep.equal(
                { role: 'tool', tool_call_id: 'call-a', content: 'generated image\n[image attached]' }
            );
        });
    });

    it('surfaces a tool error and still appends a tool message so the model can continue', async () => {
        const request: UserRequest = {
            sessionId: 'session',
            requestId: 'request',
            messages: [{ actor: 'user', type: 'text', text: 'hi' }],
            tools: [toolRequest('a', async () => { throw new Error('boom'); })]
        };
        const openai = fakeOpenAi([
            new FakeStream([toolChunk(0, 'call-a', 'a', '{}')]),
            new FakeStream([textChunk('recovered')])
        ]);

        const parts = await drain(makeIterator(openai, { request }));

        const finished = parts.filter(isToolCallResponsePart).flatMap(p => p.tool_calls).find(c => c.finished);
        expect(JSON.stringify(finished?.result)).to.equal(JSON.stringify(createToolCallError('boom')));
        // The tool message must still be present for the follow-up turn.
        const secondTurnMessages = openai.calls[1].messages;
        expect(secondTurnMessages[secondTurnMessages.length - 1].role).to.equal('tool');
        expect(parts.filter(isTextResponsePart).map(p => p.content)).to.deep.equal(['recovered']);
    });

    it('does not start a request when already cancelled', async () => {
        const source = new CancellationTokenSource();
        source.cancel();
        const openai = fakeOpenAi([new FakeStream([textChunk('unused')])]);

        const parts = await drain(makeIterator(openai, { cancellationToken: source.token }));

        expect(openai.calls).to.have.lengthOf(0);
        expect(parts).to.deep.equal([]);
    });

    it('aborts the in-flight stream when cancelled mid-turn', async () => {
        const gate = new Deferred<void>();
        const stream = new FakeStream([textChunk('partial')], gate.promise);
        const openai = fakeOpenAi([stream]);
        const source = new CancellationTokenSource();

        const drained = drain(makeIterator(openai, { cancellationToken: source.token })).catch(error => error);
        await flush(); // allow create() to resolve and the stream to be awaited
        source.cancel();

        expect((stream.controller.abort as sinon.SinonSpy).called).to.equal(true);
        gate.resolve();
        await drained;
    });

    it('aborts a request that is still in flight when cancelled before the stream arrives', async () => {
        const gate = new Deferred<void>();
        const openai = fakeOpenAi([new FakeStream([textChunk('unused')])], gate.promise);
        const source = new CancellationTokenSource();

        const settled = collectUntilSettled(makeIterator(openai, { cancellationToken: source.token }));
        await flush(); // allow create() to be called; it stays pending on the gate
        source.cancel();

        // Without a signal on the request there would be nothing to abort yet: no stream exists at this point.
        expect(openai.signals[0]?.aborted).to.equal(true);
        const { parts, error } = await settled;
        expect(error).to.be.instanceOf(CancellationError);
        expect(parts).to.deep.equal([]);
        gate.resolve();
        await flush();
    });

    it('stops the tool loop and aborts the request when the consumer abandons the iteration', async () => {
        const handler = sinon.stub().resolves('a-result');
        const request: UserRequest = {
            sessionId: 'session',
            requestId: 'request',
            messages: [{ actor: 'user', type: 'text', text: 'hi' }],
            tools: [toolRequest('a', handler)]
        };
        const openai = fakeOpenAi([
            new FakeStream([textChunk('partial'), toolChunk(0, 'call-a', 'a', '{}')]),
            new FakeStream([textChunk('never requested')])
        ]);

        const iterator = makeIterator(openai, { request });
        for await (const part of iterator) {
            expect(isTextResponsePart(part)).to.equal(true);
            break; // abandoning the iteration calls `return()`
        }
        await flush();

        expect(openai.signals[0]?.aborted).to.equal(true);
        // Neither the collected tool call nor a follow-up turn may be started for a consumer that is gone.
        expect(handler.called).to.equal(false);
        expect(openai.calls).to.have.lengthOf(1);
    });

    it('terminates promptly on cancellation even while an uninterruptible tool handler is still running, and drops its late result', async () => {
        const handlerStarted = new Deferred<void>();
        const handlerGate = new Deferred<string>();
        const request: UserRequest = {
            sessionId: 'session',
            requestId: 'request',
            messages: [{ actor: 'user', type: 'text', text: 'hi' }],
            tools: [toolRequest('a', async () => { handlerStarted.resolve(); return handlerGate.promise; })]
        };
        const openai = fakeOpenAi([new FakeStream([toolChunk(0, 'call-a', 'a', '{}')])]);
        const source = new CancellationTokenSource();
        const iterator = makeIterator(openai, { request, cancellationToken: source.token });

        const settled = collectUntilSettled(iterator);
        // The handler ignores its cancellation token and just keeps running: it is up to the iterator, not the
        // handler, to stop delivering parts to the consumer.
        await handlerStarted.promise;

        source.cancel();
        const { parts, error } = await settled;

        expect(error).to.be.instanceOf(CancellationError);
        // Cancellation happened while the handler was still running: no finished tool-call part can have been seen.
        expect(parts.filter(isToolCallResponsePart).flatMap(p => p.tool_calls).some(c => c.finished)).to.equal(false);

        // The handler eventually resolves, but the iterator is done: it must not surface a finished part for it,
        // only keep rejecting with the same terminal error.
        handlerGate.resolve('late-result');
        await flush();
        const after = await iterator.next().catch(caught => caught);
        expect(after).to.be.instanceOf(CancellationError);
    });

    it('never starts collected tool calls when cancellation is observed right after the stream ends', async () => {
        const handler = sinon.stub().resolves('a-result');
        const request: UserRequest = {
            sessionId: 'session',
            requestId: 'request',
            messages: [{ actor: 'user', type: 'text', text: 'hi' }],
            tools: [toolRequest('a', handler)]
        };
        const source = new CancellationTokenSource();
        // Cancel lazily, exactly when the stream is drained of its one chunk: after the stream itself has
        // finished (so `processStream()` is about to return) but before the iterator moves on to executing the
        // tool calls it collected from it.
        function* chunksThenCancel(): Iterator<any> {
            yield toolChunk(0, 'call-a', 'a', '{}');
            source.cancel();
        }
        const stream = new FakeStream(chunksThenCancel() as unknown as any[]);
        const openai = fakeOpenAi([stream]);

        const { error } = await collectUntilSettled(makeIterator(openai, { request, cancellationToken: source.token }));

        expect(error).to.be.instanceOf(CancellationError);
        expect(handler.called).to.equal(false);
    });
});
