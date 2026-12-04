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
import { ILogger } from '@theia/core';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { ToolCallExecutor, ToolCallExecutorImpl } from '@theia/ai-core';
import { Message, Ollama } from 'ollama';
import { OllamaModel, OllamaModelParams } from './ollama-language-model.js';

@injectable()
class TestableOllamaModel extends OllamaModel {
    public callMergeConsecutiveAssistantMessages(messages: Message[]): Message[] {
        return this.mergeConsecutiveAssistantMessages(messages);
    }

    public callHandleStreamingRequest(ollama: Ollama, messages: Message[]): ReturnType<OllamaModel['handleStreamingRequest']> {
        return this.handleStreamingRequest(ollama, {
            model: 'test-model',
            messages,
            stream: true
        });
    }

    public callHandleNonStreamingRequest(ollama: Ollama, messages: Message[]): ReturnType<OllamaModel['handleNonStreamingRequest']> {
        return this.handleNonStreamingRequest(ollama, {
            model: 'test-model',
            messages,
            stream: false
        });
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

function createFetchError(): TypeError {
    const error = new TypeError('fetch failed');
    (error as Error & { cause?: unknown }).cause = Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' });
    return error;
}

describe('OllamaModel - error flattening', () => {

    it('should flatten the cause when the show call fails in a streaming request', async () => {
        const model = createModel();
        const ollama = {
            show: async () => { throw createFetchError(); },
            chat: async () => undefined
        } as unknown as Ollama;

        try {
            await model.callHandleStreamingRequest(ollama, [{ role: 'user', content: 'hi' }]);
            expect.fail('should have thrown');
        } catch (error) {
            expect((error as Error).message).to.contain('Ollama API request failed');
            expect((error as Error).message).to.contain('fetch failed');
            expect((error as Error).message).to.contain('Headers Timeout Error');
        }
    });

    it('should flatten the cause when the stream fails while iterating', async () => {
        const model = createModel();
        const responseStream = {
            // eslint-disable-next-line require-yield
            async *[Symbol.asyncIterator](): AsyncGenerator<never> {
                throw createFetchError();
            },
            abort: () => undefined
        };
        const ollama = {
            show: async () => ({ capabilities: [] }),
            chat: async () => responseStream
        } as unknown as Ollama;

        const response = await model.callHandleStreamingRequest(ollama, [{ role: 'user', content: 'hi' }]);
        try {
            for await (const _part of response.stream) {
                // consume
            }
            expect.fail('should have thrown');
        } catch (error) {
            expect((error as Error).message).to.contain('Ollama API request failed');
            expect((error as Error).message).to.contain('Headers Timeout Error');
        }
    });

    it('should flatten the cause in a non-streaming request', async () => {
        const model = createModel();
        const ollama = {
            show: async () => { throw createFetchError(); },
            chat: async () => undefined
        } as unknown as Ollama;

        try {
            await model.callHandleNonStreamingRequest(ollama, [{ role: 'user', content: 'hi' }]);
            expect.fail('should have thrown');
        } catch (error) {
            expect((error as Error).message).to.contain('Ollama API request failed');
            expect((error as Error).message).to.contain('Headers Timeout Error');
        }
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
