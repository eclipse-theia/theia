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
import { Container, injectable } from '@theia/core/shared/inversify';
import { CancellationToken, CancellationTokenSource, Disposable, ILogger } from '@theia/core';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { LanguageModelMessage, ToolCallExecutor, ToolCallExecutorImpl } from '@theia/ai-core';
import { Message, Ollama } from 'ollama';
import { OllamaModel, OllamaModelParams } from './ollama-language-model.js';

@injectable()
class TestableOllamaModel extends OllamaModel {
    public callMergeConsecutiveAssistantMessages(messages: Message[]): Message[] {
        return this.mergeConsecutiveAssistantMessages(messages);
    }

    public callHandleStreamingRequest(ollama: Ollama, messages: Message[], cancellation?: CancellationToken): ReturnType<OllamaModel['handleStreamingRequest']> {
        return this.handleStreamingRequest(ollama, {
            model: 'test-model',
            messages,
            stream: true
        }, cancellation);
    }

    public callToOllamaMessage(message: LanguageModelMessage): Message | undefined {
        return this.toOllamaMessage(message);
    }

    public callInitializeOllama(): Ollama {
        return this.initializeOllama();
    }

    public getProxyFetch(): typeof fetch | undefined {
        return this.proxyFetch;
    }

}

function createModel(): TestableOllamaModel {
    const parent = new Container();
    parent.bind(ToolCallExecutor).to(ToolCallExecutorImpl);
    parent.bind(ILogger).to(MockLogger);
    parent.bind(TestableOllamaModel).toSelf().inTransientScope();

    const child = new Container();
    child.parent = parent;
    child.bind(OllamaModelParams).toConstantValue({
        id: 'test-id',
        model: 'test-model',
        status: { status: 'ready' },
        host: () => 'http://localhost:11434'
    });
    return child.get(TestableOllamaModel);
}

describe('OllamaModel - tool result images', () => {
    it('should attach image data to the tool message', () => {
        const result = createModel().callToOllamaMessage({
            actor: 'user',
            type: 'tool_result',
            tool_use_id: 'call_image',
            name: 'getImage',
            content: {
                content: [
                    { type: 'text', text: 'generated image' },
                    { type: 'image', base64data: 'aGVsbG8=', mimeType: 'image/png' }
                ]
            }
        });

        expect(result).to.deep.equal({
            role: 'tool',
            content: 'Tool call getImage returned: generated image\n[image attached]',
            images: ['aGVsbG8=']
        });
    });
});

describe('OllamaModel - mergeConsecutiveAssistantMessages', () => {
    const model = createModel();

    it('should merge an assistant text message followed by an assistant tool_use into a single message', () => {
        const messages: Message[] = [
            { role: 'user', content: 'do something' },
            { role: 'assistant', content: 'let me call a tool' },
            { role: 'assistant', content: '', tool_calls: [{ function: { name: 'foo', arguments: { x: 1 } } }] }
        ];
        const result = model.callMergeConsecutiveAssistantMessages(messages);
        expect(result).to.deep.equal([
            { role: 'user', content: 'do something' },
            {
                role: 'assistant',
                content: 'let me call a tool',
                tool_calls: [{ function: { name: 'foo', arguments: { x: 1 } } }]
            }
        ]);
    });

    it('should merge multiple parallel assistant tool_calls into a single message', () => {
        const messages: Message[] = [
            { role: 'user', content: 'do parallel work' },
            { role: 'assistant', content: '', tool_calls: [{ function: { name: 'foo', arguments: { x: 1 } } }] },
            { role: 'assistant', content: '', tool_calls: [{ function: { name: 'bar', arguments: { y: 2 } } }] }
        ];
        const result = model.callMergeConsecutiveAssistantMessages(messages);
        expect(result).to.deep.equal([
            { role: 'user', content: 'do parallel work' },
            {
                role: 'assistant',
                content: '',
                tool_calls: [
                    { function: { name: 'foo', arguments: { x: 1 } } },
                    { function: { name: 'bar', arguments: { y: 2 } } }
                ]
            }
        ]);
    });

    it('should reproduce the bug scenario from issue #17104 (text+tool_use after a tool_result round-trip)', () => {
        const messages: Message[] = [
            { role: 'user', content: 'first request' },
            { role: 'assistant', content: '', tool_calls: [{ function: { name: 'foo', arguments: {} } }] },
            { role: 'tool', content: 'Tool call foo returned: r1' },
            { role: 'assistant', content: 'follow-up reasoning' },
            { role: 'assistant', content: '', tool_calls: [{ function: { name: 'bar', arguments: {} } }] }
        ];
        const result = model.callMergeConsecutiveAssistantMessages(messages);
        // Sanity check: no two consecutive assistant messages remain.
        for (let i = 1; i < result.length; i++) {
            expect(result[i - 1].role === 'assistant' && result[i].role === 'assistant').to.equal(false);
        }
        expect(result).to.have.lengthOf(4);
        expect(result[3]).to.deep.equal({
            role: 'assistant',
            content: 'follow-up reasoning',
            tool_calls: [{ function: { name: 'bar', arguments: {} } }]
        });
    });

    it('should not merge non-adjacent assistant messages separated by a tool result', () => {
        const messages: Message[] = [
            { role: 'assistant', content: '', tool_calls: [{ function: { name: 'foo', arguments: {} } }] },
            { role: 'tool', content: 'Tool call foo returned: r' },
            { role: 'assistant', content: 'final answer' }
        ];
        const result = model.callMergeConsecutiveAssistantMessages(messages);
        expect(result).to.deep.equal(messages);
    });

    it('should join thinking text from consecutive assistant messages', () => {
        const messages: Message[] = [
            { role: 'assistant', content: 'hello', thinking: 'reasoning step 1' },
            { role: 'assistant', content: 'world', thinking: 'reasoning step 2' }
        ];
        const result = model.callMergeConsecutiveAssistantMessages(messages);
        expect(result).to.deep.equal([
            { role: 'assistant', content: 'hello\nworld', thinking: 'reasoning step 1\nreasoning step 2' }
        ]);
    });

    it('should not merge non-assistant consecutive messages', () => {
        const messages: Message[] = [
            { role: 'user', content: 'q1' },
            { role: 'user', content: 'q2' },
            { role: 'tool', content: 'result_a' },
            { role: 'tool', content: 'result_b' }
        ];
        const result = model.callMergeConsecutiveAssistantMessages(messages);
        expect(result).to.deep.equal(messages);
    });
});

describe('OllamaModel - handleStreamingRequest', () => {

    it('should accept tool_calls as a valid done reason', async () => {
        const model = createModel();

        const responseStream = {
            async *[Symbol.asyncIterator](): AsyncGenerator<{
                created_at: Date;
                done: boolean;
                done_reason: string;
                message: { role: string; content: string };
            }> {
                yield {
                    created_at: new Date(),
                    done: true,
                    done_reason: 'tool_calls',
                    message: {
                        role: 'assistant',
                        content: ''
                    }
                };
            },
            abort: () => undefined
        };

        const ollama = {
            show: async () => ({ capabilities: [] }),
            chat: async () => responseStream
        } as unknown as Ollama;

        const response = await model.callHandleStreamingRequest(ollama, [
            { role: 'user', content: 'use a tool' }
        ]);

        const parts = [];

        for await (const part of response.stream) {
            parts.push(part);
        }

        expect(parts).to.deep.equal([]);
    });

});

describe('OllamaModel - proxy fetch caching', () => {

    it('should reuse the fetch while proxy and timeout are unchanged', () => {
        const model = createModel();
        model.requestTimeout = 1000;
        model.callInitializeOllama();
        const first = model.getProxyFetch();
        expect(first).to.be.a('function');
        model.callInitializeOllama();
        expect(model.getProxyFetch()).to.equal(first);
    });

    it('should recreate the fetch when the request timeout changes', () => {
        const model = createModel();
        model.requestTimeout = 1000;
        model.callInitializeOllama();
        const first = model.getProxyFetch();
        model.requestTimeout = 2000;
        model.callInitializeOllama();
        expect(model.getProxyFetch()).to.not.equal(first);
    });

    it('should recreate the fetch when the proxy changes', () => {
        const model = createModel();
        model.requestTimeout = 1000;
        model.callInitializeOllama();
        const first = model.getProxyFetch();
        model.proxy = 'http://proxy:3128';
        model.callInitializeOllama();
        expect(model.getProxyFetch()).to.not.equal(first);
    });
});

/** A real cancellation token that also tracks which listeners are still registered. */
function trackedToken(): { source: CancellationTokenSource, token: CancellationToken, live: Set<Disposable> } {
    const source = new CancellationTokenSource();
    const live = new Set<Disposable>();
    const token: CancellationToken = {
        get isCancellationRequested(): boolean { return source.token.isCancellationRequested; },
        onCancellationRequested: listener => {
            const registration = source.token.onCancellationRequested(listener);
            live.add(registration);
            return { dispose: () => { live.delete(registration); registration.dispose(); } };
        }
    };
    return { source, token, live };
}

describe('OllamaModel - cancellation listeners', () => {

    const chunk = (toolCall: boolean) => ({
        created_at: new Date(), done: true, done_reason: 'stop',
        message: { role: 'assistant', content: toolCall ? '' : 'answer', tool_calls: toolCall ? [{ function: { name: 'myTool', arguments: {} } }] : [] }
    });

    /** Mock client that requests a tool for the given number of rounds, then answers or throws. */
    function mockClient(toolRounds: number, live: Set<Disposable>, onRound = (_round: number) => { }, error?: Error): { ollama: Ollama, liveAtStart: number[], aborted: number[] } {
        const liveAtStart: number[] = [];
        const aborted: number[] = [];
        const chat = async () => {
            const round = liveAtStart.push(live.size);
            return {
                async *[Symbol.asyncIterator](): AsyncGenerator<object> {
                    onRound(round);
                    if (error && round > toolRounds) {
                        throw error;
                    }
                    yield chunk(round <= toolRounds);
                },
                abort: () => aborted.push(round)
            };
        };
        return { ollama: { show: async () => ({ capabilities: [] }), chat } as unknown as Ollama, liveAtStart, aborted };
    }

    async function drain(ollama: Ollama, token: CancellationToken, streaming: boolean, model = createModel()): Promise<void> {
        if (!streaming) {
            await model['handleNonStreamingRequest'](ollama, { model: 'test-model', messages: [], stream: false }, token);
            return;
        }
        for await (const _part of (await model.callHandleStreamingRequest(ollama, [], token)).stream) { /* drain */ }
    }

    for (const streaming of [true, false]) {
        const mode = streaming ? 'streaming' : 'non-streaming';
        it(`keeps no listener from earlier ${mode} tool rounds`, async () => {
            const { token, live } = trackedToken();
            const { ollama, liveAtStart } = mockClient(2, live);
            const model = createModel();
            const liveAtTool: number[] = [];
            model['processToolCalls'] = async () => { liveAtTool.push(live.size); return []; };
            await drain(ollama, token, streaming, model);
            expect(liveAtTool).to.deep.equal([0, 0]);
            expect(liveAtStart).to.deep.equal([0, 0, 0]);
            expect(live.size).to.equal(0);
        });

        it(`aborts only the running ${mode} round when cancelled`, async () => {
            const { source, token, live } = trackedToken();
            const { ollama, aborted } = mockClient(1, live, round => { if (round === 2) { source.cancel(); } });
            await drain(ollama, token, streaming);
            expect(aborted).to.deep.equal([2]);
        });

        it(`removes the listener when a ${mode} response fails`, async () => {
            const { token, live } = trackedToken();
            const { ollama } = mockClient(0, live, undefined, new Error('boom'));
            const failure = await drain(ollama, token, streaming).then(() => undefined, error => error.message);
            expect(failure).to.equal('boom');
            expect(live.size).to.equal(0);
        });
    }

    it('aborts a stream the consumer abandons', async () => {
        const { token, live } = trackedToken();
        const { ollama, aborted } = mockClient(0, live);
        for await (const _part of (await createModel().callHandleStreamingRequest(ollama, [], token)).stream) {
            break;
        }
        expect([aborted, live.size]).to.deep.equal([[1], 0]);
    });
});
