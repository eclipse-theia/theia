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

import { expect } from 'chai';
import { Container, injectable } from '@theia/core/shared/inversify';
import { CancellationToken, CancellationTokenSource, Disposable, ILogger } from '@theia/core';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import {
    ANTHROPIC_MESSAGE_ID_DATA_KEY, ANTHROPIC_RESULT_BLOCK_DATA_KEY, AnthropicModel, AnthropicModelParams, DEFAULT_MAX_TOKENS, addCacheControlToLastMessage,
    createAnthropicClient, mergeConsecutiveSameRoleMessages, transformToAnthropicParams
} from './anthropic-language-model.js';
import {
    CompactionMessage, isServerToolCallResponsePart, isUsageResponsePart, LanguageModelMessage, LanguageModelRequest,
    LanguageModelStreamResponsePart, LanguageModelTextResponse, ReasoningApi, ReasoningLevel, ReasoningSupport, ToolCallExecutor, ToolCallExecutorImpl,
    UserRequest
} from '@theia/ai-core';
import type { Anthropic } from '@anthropic-ai/sdk';
import type { MessageParam } from '@anthropic-ai/sdk/resources';

const REASONING_SUPPORT: ReasoningSupport = {
    supportedLevels: ['off', 'minimal', 'low', 'medium', 'high', 'auto'],
    defaultLevel: 'auto'
};

/** Test helper that exposes the otherwise protected getSettings(), createTools(), and applyCompactionParams() methods. */
@injectable()
class TestableAnthropicModel extends AnthropicModel {
    public callGetSettings(request: LanguageModelRequest): Readonly<Record<string, unknown>> {
        return this.getSettings(request);
    }
    public callCreateTools(request: LanguageModelRequest): Anthropic.Messages.ToolUnion[] | undefined {
        return this.createTools(request);
    }
    public callApplyCompactionParams<T extends Anthropic.MessageCreateParams>(params: T, request: LanguageModelRequest): T {
        return this.applyCompactionParams(params, request);
    }
}

function buildModel<T extends AnthropicModel>(modelType: new (...args: never[]) => T, params: AnthropicModelParams): T {
    const parent = new Container();
    parent.bind(ToolCallExecutor).to(ToolCallExecutorImpl);
    parent.bind(ILogger).to(MockLogger);
    parent.bind(modelType).toSelf().inTransientScope();

    const child = new Container();
    child.parent = parent;
    child.bind(AnthropicModelParams).toConstantValue(params);
    return child.get(modelType);
}

function createReasoningModel(
    modelId: string, reasoningApi: ReasoningApi,
    reasoningSupport: ReasoningSupport = reasoningApi === 'budget' ? REASONING_SUPPORT : {
        supportedLevels: ['off', 'low', 'medium', 'high', 'xhigh', 'max', 'auto'], defaultLevel: 'auto'
    }
): TestableAnthropicModel {
    return buildModel(TestableAnthropicModel, {
        id: 'test-id', model: modelId, status: { status: 'ready' }, enableStreaming: true, useCaching: false,
        apiKey: () => 'test-key', url: undefined, maxTokens: DEFAULT_MAX_TOKENS,
        maxRetries: 3, reasoningSupport, reasoningApi
    });
}

function createNonReasoningModel(modelId: string): TestableAnthropicModel {
    return buildModel(TestableAnthropicModel, {
        id: 'test-id', model: modelId, status: { status: 'ready' }, enableStreaming: true, useCaching: false,
        apiKey: () => 'test-key', url: undefined, maxTokens: DEFAULT_MAX_TOKENS
    });
}

describe('AnthropicModel', () => {

    describe('parameters', () => {
        it('should set default maxRetries to 3 when not provided', () => {
            const model = buildModel(AnthropicModel, {
                id: 'test-id',
                model: 'claude-3-opus-20240229',
                status: { status: 'ready' },
                enableStreaming: true,
                useCaching: true,
                apiKey: () => 'test-api-key',
                url: undefined,
                maxTokens: DEFAULT_MAX_TOKENS
            });

            expect(model.maxRetries).to.equal(3);
        });

        it('should set custom maxRetries when provided', () => {
            const customMaxRetries = 5;
            const model = buildModel(AnthropicModel, {
                id: 'test-id',
                model: 'claude-3-opus-20240229',
                status: { status: 'ready' },
                enableStreaming: true,
                useCaching: true,
                apiKey: () => 'test-api-key',
                url: undefined,
                maxTokens: DEFAULT_MAX_TOKENS,
                maxRetries: customMaxRetries
            });

            expect(model.maxRetries).to.equal(customMaxRetries);
        });

        it('should preserve all other parameters', () => {
            const model = buildModel(AnthropicModel, {
                id: 'test-id',
                model: 'claude-3-opus-20240229',
                status: { status: 'ready' },
                enableStreaming: true,
                useCaching: true,
                apiKey: () => 'test-api-key',
                url: undefined,
                maxTokens: DEFAULT_MAX_TOKENS,
                maxRetries: 5
            });

            expect(model.id).to.equal('test-id');
            expect(model.model).to.equal('claude-3-opus-20240229');
            expect(model.enableStreaming).to.be.true;
            expect(model.maxTokens).to.equal(DEFAULT_MAX_TOKENS);
            expect(model.maxRetries).to.equal(5);
        });

        it('exposes the anthropic vendor (used to key server tool selections and the capabilities UI)', () => {
            const model = createNonReasoningModel('claude-opus-4-5');
            expect(model.vendor).to.equal('anthropic');
        });

        it('should set custom url when provided', () => {
            const model = buildModel(AnthropicModel, {
                id: 'test-id',
                model: 'claude-3-opus-20240229',
                status: { status: 'ready' },
                enableStreaming: true,
                useCaching: true,
                apiKey: () => 'test-api-key',
                url: 'custom-url',
                maxTokens: DEFAULT_MAX_TOKENS,
                maxRetries: 5
            });

            expect(model.url).to.equal('custom-url');
        });
    });

    describe('mergeConsecutiveSameRoleMessages', () => {
        it('should merge an assistant text message followed by an assistant tool_use into a single message', () => {
            const messages: MessageParam[] = [
                { role: 'user', content: [{ type: 'text', text: 'do something' }] },
                { role: 'assistant', content: [{ type: 'text', text: 'let me call a tool' }] },
                { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'foo', input: { x: 1 } }] }
            ];
            const result = mergeConsecutiveSameRoleMessages(messages);
            expect(result).to.deep.equal([
                { role: 'user', content: [{ type: 'text', text: 'do something' }] },
                {
                    role: 'assistant',
                    content: [
                        { type: 'text', text: 'let me call a tool' },
                        { type: 'tool_use', id: 'call_1', name: 'foo', input: { x: 1 } }
                    ]
                }
            ]);
        });

        it('should merge consecutive user messages with parallel tool_results into a single user message', () => {
            const messages: MessageParam[] = [
                { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'r1' }] },
                { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_2', content: 'r2' }] }
            ];
            const result = mergeConsecutiveSameRoleMessages(messages);
            expect(result).to.deep.equal([
                {
                    role: 'user',
                    content: [
                        { type: 'tool_result', tool_use_id: 'call_1', content: 'r1' },
                        { type: 'tool_result', tool_use_id: 'call_2', content: 'r2' }
                    ]
                }
            ]);
        });

        it('should reproduce the bug scenario from issue #17104 (text+tool_use after a tool_result round-trip)', () => {
            const messages: MessageParam[] = [
                { role: 'user', content: [{ type: 'text', text: 'first request' }] },
                { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'foo', input: {} }] },
                { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'r1' }] },
                { role: 'assistant', content: [{ type: 'text', text: 'follow-up reasoning' }] },
                { role: 'assistant', content: [{ type: 'tool_use', id: 'call_2', name: 'bar', input: {} }] }
            ];
            const result = mergeConsecutiveSameRoleMessages(messages);
            // Sanity check: roles must strictly alternate after merging.
            for (let i = 1; i < result.length; i++) {
                expect(result[i - 1].role).to.not.equal(result[i].role);
            }
            expect(result).to.have.lengthOf(4);
            expect(result[3].content).to.deep.equal([
                { type: 'text', text: 'follow-up reasoning' },
                { type: 'tool_use', id: 'call_2', name: 'bar', input: {} }
            ]);
        });

        it('should leave alternating messages unchanged', () => {
            const messages: MessageParam[] = [
                { role: 'user', content: [{ type: 'text', text: 'a' }] },
                { role: 'assistant', content: [{ type: 'text', text: 'b' }] },
                { role: 'user', content: [{ type: 'text', text: 'c' }] }
            ];
            const result = mergeConsecutiveSameRoleMessages(messages);
            expect(result).to.deep.equal(messages);
        });

        it('should normalize string content to a text block when merging', () => {
            const messages: MessageParam[] = [
                { role: 'assistant', content: 'hello' },
                { role: 'assistant', content: [{ type: 'text', text: 'world' }] }
            ];
            const result = mergeConsecutiveSameRoleMessages(messages);
            expect(result).to.deep.equal([
                {
                    role: 'assistant',
                    content: [
                        { type: 'text', text: 'hello' },
                        { type: 'text', text: 'world' }
                    ]
                }
            ]);
        });
    });

    describe('addCacheControlToLastMessage', () => {
        it('should preserve all content blocks when adding cache control to parallel tool calls', () => {
            const messages = [
                {
                    role: 'user' as const,
                    content: [
                        { type: 'tool_result' as const, tool_use_id: 'tool1', content: 'result1' },
                        { type: 'tool_result' as const, tool_use_id: 'tool2', content: 'result2' },
                        { type: 'tool_result' as const, tool_use_id: 'tool3', content: 'result3' }
                    ]
                }
            ];

            const result = addCacheControlToLastMessage(messages);

            expect(result).to.have.lengthOf(1);
            expect(result[0].content).to.be.an('array').with.lengthOf(3);
            expect(result[0].content[0]).to.deep.equal({ type: 'tool_result', tool_use_id: 'tool1', content: 'result1' });
            expect(result[0].content[1]).to.deep.equal({ type: 'tool_result', tool_use_id: 'tool2', content: 'result2' });
            expect(result[0].content[2]).to.deep.equal({
                type: 'tool_result',
                tool_use_id: 'tool3',
                content: 'result3',
                cache_control: { type: 'ephemeral' }
            });
        });

        it('should add cache control to last non-thinking block in mixed content', () => {
            const messages = [
                {
                    role: 'assistant' as const,
                    content: [
                        { type: 'text' as const, text: 'Some text' },
                        { type: 'tool_use' as const, id: 'tool1', name: 'getTool', input: {} },
                        { type: 'thinking' as const, thinking: 'thinking content', signature: 'signature' }
                    ]
                }
            ];

            const result = addCacheControlToLastMessage(messages);

            expect(result).to.have.lengthOf(1);
            expect(result[0].content).to.be.an('array').with.lengthOf(3);
            expect(result[0].content[0]).to.deep.equal({ type: 'text', text: 'Some text' });
            expect(result[0].content[1]).to.deep.equal({
                type: 'tool_use',
                id: 'tool1',
                name: 'getTool',
                input: {},
                cache_control: { type: 'ephemeral' }
            });
            expect(result[0].content[2]).to.deep.equal({ type: 'thinking', thinking: 'thinking content', signature: 'signature' });
        });

        it('should handle string content by converting to content block', () => {
            const messages = [
                {
                    role: 'user' as const,
                    content: 'Simple text message'
                }
            ];

            const result = addCacheControlToLastMessage(messages);

            expect(result).to.have.lengthOf(1);
            expect(result[0].content).to.be.an('array').with.lengthOf(1);
            expect(result[0].content[0]).to.deep.equal({
                type: 'text',
                text: 'Simple text message',
                cache_control: { type: 'ephemeral' }
            });
        });

        it('should not modify original messages', () => {
            const originalMessages = [
                {
                    role: 'user' as const,
                    content: [
                        { type: 'tool_result' as const, tool_use_id: 'tool1', content: 'result1' }
                    ]
                }
            ];

            addCacheControlToLastMessage(originalMessages);

            expect(originalMessages[0].content[0]).to.not.have.property('cache_control');
        });
    });

    describe('transformToAnthropicParams tool result images', () => {
        it('sends tool result images as image blocks instead of base64 text', () => {
            const messages: LanguageModelMessage[] = [{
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
            }];

            const { messages: result } = transformToAnthropicParams(messages, false);

            expect(result[0].content).to.deep.equal([{
                type: 'tool_result',
                tool_use_id: 'call_image',
                content: [
                    { type: 'text', text: 'generated image\n[image attached]' },
                    { type: 'image', source: { type: 'base64', data: 'aGVsbG8=', media_type: 'image/png' } }
                ]
            }]);
        });
    });

    describe('transformToAnthropicParams parallel tool calls', () => {
        function toolCall(id: string, messageId?: string): LanguageModelMessage[] {
            return [
                { actor: 'ai', type: 'tool_use', id, name: 'tool', input: {}, data: messageId ? { [ANTHROPIC_MESSAGE_ID_DATA_KEY]: messageId } : undefined },
                { actor: 'user', type: 'tool_result', tool_use_id: id, name: 'tool', content: `result ${id}` }
            ];
        }

        it('replays parallel tool calls as the tool loop sent them: all tool_use blocks, then all tool_result blocks', () => {
            const messages: LanguageModelMessage[] = [
                { actor: 'user', type: 'text', text: 'question' },
                { actor: 'ai', type: 'thinking', thinking: 'plan', signature: 'signature1' },
                ...toolCall('a', 'msg_1'),
                ...toolCall('b', 'msg_1'),
                { actor: 'ai', type: 'thinking', thinking: 'next', signature: 'signature2' },
                ...toolCall('c', 'msg_2'),
                { actor: 'ai', type: 'text', text: 'answer' }
            ];

            const { messages: result } = transformToAnthropicParams(messages, false);

            expect(result.map(message => ({
                role: message.role,
                blocks: (message.content as Anthropic.Messages.ContentBlockParam[]).map(block => block.type)
            }))).to.deep.equal([
                { role: 'user', blocks: ['text'] },
                { role: 'assistant', blocks: ['thinking', 'tool_use', 'tool_use'] },
                { role: 'user', blocks: ['tool_result', 'tool_result'] },
                { role: 'assistant', blocks: ['thinking', 'tool_use'] },
                { role: 'user', blocks: ['tool_result'] },
                { role: 'assistant', blocks: ['text'] }
            ]);
        });

        function blockIds(result: MessageParam[]): string[][] {
            return result.map(message => (message.content as Anthropic.Messages.ContentBlockParam[])
                .map(block => block.type === 'tool_use' ? block.id : block.type === 'tool_result' ? block.tool_use_id : block.type));
        }

        it('keeps back-to-back tool rounds apart when the tool calls record the response they came from', () => {
            const messages: LanguageModelMessage[] = [
                { actor: 'user', type: 'text', text: 'question' },
                ...toolCall('a', 'msg_1'),
                ...toolCall('b', 'msg_1'),
                ...toolCall('c', 'msg_2'),
                { actor: 'ai', type: 'text', text: 'answer' }
            ];

            const { messages: result } = transformToAnthropicParams(messages, false);

            expect(blockIds(result)).to.deep.equal([['text'], ['a', 'b'], ['a', 'b'], ['c'], ['c'], ['text']]);
        });

        it('keeps the stored order of tool calls without a response id, as in sessions saved before it was recorded', () => {
            const messages: LanguageModelMessage[] = [
                { actor: 'user', type: 'text', text: 'question' },
                ...toolCall('a'),
                ...toolCall('b'),
                { actor: 'ai', type: 'text', text: 'answer' }
            ];

            const { messages: result } = transformToAnthropicParams(messages, false);

            expect(blockIds(result)).to.deep.equal([['text'], ['a'], ['a'], ['b'], ['b'], ['text']]);
        });
    });

    describe('transformToAnthropicParams thinking blocks', () => {
        function thinkingMessage(thinking: string, signature: string): LanguageModelMessage {
            return { actor: 'ai', type: 'thinking', thinking, signature };
        }

        function userText(text: string): LanguageModelMessage {
            return { actor: 'user', type: 'text', text };
        }

        function thinkingBlocks(messages: MessageParam[]): Anthropic.Messages.ContentBlockParam[] {
            return messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
                .filter(block => block.type === 'thinking');
        }

        it('keeps a signed thinking block with empty thinking text by default, as returned by the official API', () => {
            const messages = [userText('do something'), thinkingMessage('', 'signature'), userText('continue')];

            const { messages: result } = transformToAnthropicParams(messages, false);

            expect(thinkingBlocks(result)).to.deep.equal([{ type: 'thinking', thinking: '', signature: 'signature' }]);
        });

        it('drops a signed thinking block with empty thinking text when requested, as stripping gateways produce', () => {
            const messages = [userText('do something'), thinkingMessage('', 'signature'), userText('continue')];

            const { messages: result } = transformToAnthropicParams(messages, false, false, true);

            expect(thinkingBlocks(result)).to.be.empty;
            expect(JSON.stringify(result)).to.contain('do something');
            expect(JSON.stringify(result)).to.contain('continue');
        });

        it('drops a thinking block whose thinking text is only whitespace when requested', () => {
            const messages = [thinkingMessage('  \n', 'signature'), userText('continue')];

            const { messages: result } = transformToAnthropicParams(messages, false, false, true);

            expect(thinkingBlocks(result)).to.be.empty;
        });

        it('drops a thinking block without a signature', () => {
            const messages = [thinkingMessage('some reasoning', ''), userText('continue')];

            const { messages: result } = transformToAnthropicParams(messages, false);

            expect(thinkingBlocks(result)).to.be.empty;
        });

        it('keeps a signed thinking block that has content', () => {
            const messages = [thinkingMessage('some reasoning', 'signature'), userText('continue')];

            const { messages: result } = transformToAnthropicParams(messages, false);

            expect(thinkingBlocks(result)).to.deep.equal([{ type: 'thinking', thinking: 'some reasoning', signature: 'signature' }]);
        });

        it('logs a debug message when dropping a thinking block', () => {
            const originalDebug = console.debug;
            const logged: string[] = [];
            console.debug = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
            try {
                transformToAnthropicParams([thinkingMessage('some reasoning', ''), userText('continue')], false);
            } finally {
                console.debug = originalDebug;
            }
            expect(logged.some(line => line.includes('thinking'))).to.be.true;
        });
    });

    describe('isCustomEndpoint', () => {
        let originalBaseUrl: string | undefined;

        beforeEach(() => {
            originalBaseUrl = process.env.ANTHROPIC_BASE_URL;
            delete process.env.ANTHROPIC_BASE_URL;
        });

        afterEach(() => {
            if (originalBaseUrl === undefined) {
                delete process.env.ANTHROPIC_BASE_URL;
            } else {
                process.env.ANTHROPIC_BASE_URL = originalBaseUrl;
            }
        });

        function isCustomEndpoint(baseURL?: string): boolean {
            const model = createReasoningModel('claude-opus-4-5', 'budget');
            return model['isCustomEndpoint'](createAnthropicClient({ apiKey: 'test-key', baseURL }));
        }

        it('is false for the official API', () => {
            expect(isCustomEndpoint()).to.be.false;
            expect(isCustomEndpoint('https://api.anthropic.com/')).to.be.false;
        });

        it('is true for a configured custom url', () => {
            expect(isCustomEndpoint('https://gateway.example.com')).to.be.true;
        });

        it('is true for a custom url set through ANTHROPIC_BASE_URL', () => {
            process.env.ANTHROPIC_BASE_URL = 'https://gateway.example.com';
            expect(isCustomEndpoint()).to.be.true;
        });
    });

    describe('tool loop thinking block replay', () => {
        /**
         * Mock client whose first stream() call yields the given events and whose follow-up calls yield none.
         * All params passed to stream() are captured so the tool loop's follow-up request can be inspected.
         */
        function createToolLoopModel(firstCallEvents: object[], capturedParams: Anthropic.MessageCreateParams[], url?: string): AnthropicModel {
            let call = 0;
            const ModelClass = injectable()(class extends AnthropicModel {
                protected override initializeAnthropic(): Anthropic {
                    return {
                        // Mirrors how the SDK resolves the base URL when none is configured.
                        baseURL: url ?? 'https://api.anthropic.com',
                        messages: {
                            stream: (params: Anthropic.MessageCreateParams) => {
                                capturedParams.push(params);
                                const events = call++ === 0 ? firstCallEvents : [];
                                async function* iterate(): AsyncGenerator<object> {
                                    for (const event of events) {
                                        yield event;
                                    }
                                }
                                const iter = iterate();
                                (iter as unknown as Record<string, unknown>).on = () => { /* no-op */ };
                                (iter as unknown as Record<string, unknown>).abort = () => { /* no-op */ };
                                return iter;
                            }
                        }
                    } as unknown as Anthropic;
                }
            });
            return buildModel(ModelClass, {
                id: 'test-id', model: 'claude-opus-4-5', status: { status: 'ready' }, enableStreaming: true, useCaching: false,
                apiKey: () => 'test-key', url
            });
        }

        function toolLoopEvents(thinkingBlock: { type: 'thinking'; thinking: string; signature: string }): object[] {
            return [
                // The SDK accumulates streamed content blocks into the message_start message in place, so by the
                // time the tool loop replays it, its content holds the raw blocks exactly as streamed. The mock
                // provides that end state up front.
                {
                    type: 'message_start',
                    message: {
                        role: 'assistant',
                        content: [thinkingBlock, { type: 'tool_use', id: 'call_1', name: 'myTool', input: {} }],
                        usage: { input_tokens: 10, output_tokens: 0 }
                    }
                },
                { type: 'content_block_start', index: 0, content_block: thinkingBlock },
                { type: 'content_block_stop', index: 0 },
                { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'call_1', name: 'myTool', input: {} } },
                { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{}' } },
                { type: 'content_block_stop', index: 1 },
                { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } },
                { type: 'message_stop' },
            ];
        }

        async function runToolLoop(firstCallEvents: object[], url?: string): Promise<Anthropic.MessageCreateParams[]> {
            const capturedParams: Anthropic.MessageCreateParams[] = [];
            const model = createToolLoopModel(firstCallEvents, capturedParams, url);
            const request: UserRequest = {
                messages: [{ actor: 'user', type: 'text', text: 'do something' }],
                tools: [{ id: 'myTool', name: 'myTool', parameters: { type: 'object', properties: {} }, handler: async () => 'ok' }],
                agentId: 'test', sessionId: 'session', requestId: 'req'
            };
            const response = await model.request(request);
            if ('stream' in response) {
                // eslint-disable-next-line @typescript-eslint/no-unused-vars
                for await (const _part of response.stream) { /* drain */ }
            }
            return capturedParams;
        }

        function contentBlocks(params: Anthropic.MessageCreateParams): Anthropic.Messages.ContentBlockParam[] {
            return params.messages.flatMap(message => Array.isArray(message.content) ? message.content : []);
        }

        it('drops an unreplayable thinking block from the tool loop follow-up request', async () => {
            const params = await runToolLoop(toolLoopEvents({ type: 'thinking', thinking: '', signature: '' }));

            expect(params).to.have.lengthOf(2);
            const blocks = contentBlocks(params[1]);
            expect(blocks.some(block => block.type === 'thinking')).to.be.false;
            // The rest of the streamed assistant turn and the tool result still replay.
            expect(blocks.some(block => block.type === 'tool_use' && block.id === 'call_1')).to.be.true;
            expect(blocks.some(block => block.type === 'tool_result' && block.tool_use_id === 'call_1')).to.be.true;
        });

        it('records the id of the response that requested a tool call', async () => {
            const events = toolLoopEvents({ type: 'thinking', thinking: 'some reasoning', signature: 'sig' });
            (events[0] as { message: { id?: string } }).message.id = 'msg_1';
            const model = createToolLoopModel(events, []);
            const response = await model.request({
                messages: [{ actor: 'user', type: 'text', text: 'do something' }],
                tools: [{ id: 'myTool', name: 'myTool', parameters: { type: 'object', properties: {} }, handler: async () => 'ok' }],
                agentId: 'test', sessionId: 'session', requestId: 'req'
            });
            const parts: LanguageModelStreamResponsePart[] = [];
            if ('stream' in response) {
                for await (const part of response.stream) {
                    parts.push(part);
                }
            }

            const started = parts.flatMap(part => 'tool_calls' in part ? part.tool_calls : []).find(call => call.id === 'call_1' && call.data);
            expect(started?.data).to.deep.equal({ [ANTHROPIC_MESSAGE_ID_DATA_KEY]: 'msg_1' });
        });

        it('replays a valid thinking block unchanged in the tool loop follow-up request', async () => {
            const params = await runToolLoop(toolLoopEvents({ type: 'thinking', thinking: 'some reasoning', signature: 'sig' }));

            expect(params).to.have.lengthOf(2);
            const thinking = contentBlocks(params[1]).find(block => block.type === 'thinking');
            expect(thinking).to.deep.equal({ type: 'thinking', thinking: 'some reasoning', signature: 'sig' });
        });

        it('replays a signed thinking block with empty text unchanged for the official API', async () => {
            const params = await runToolLoop(toolLoopEvents({ type: 'thinking', thinking: '', signature: 'sig' }));

            expect(params).to.have.lengthOf(2);
            const thinking = contentBlocks(params[1]).find(block => block.type === 'thinking');
            expect(thinking).to.deep.equal({ type: 'thinking', thinking: '', signature: 'sig' });
        });

        it('drops a signed thinking block with empty text for a custom endpoint', async () => {
            const params = await runToolLoop(toolLoopEvents({ type: 'thinking', thinking: '', signature: 'sig' }), 'https://gateway.example.com');

            expect(params).to.have.lengthOf(2);
            const blocks = contentBlocks(params[1]);
            expect(blocks.some(block => block.type === 'thinking')).to.be.false;
            expect(blocks.some(block => block.type === 'tool_use' && block.id === 'call_1')).to.be.true;
        });

        it('drops a message left empty after filtering its only (unreplayable) thinking block', async () => {
            // Two messages in one stream: the first holds only the invalid thinking block, the second the tool_use.
            // After filtering, the first message has no content and must not be replayed at all.
            const events = [
                {
                    type: 'message_start',
                    message: { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: '' }], usage: { input_tokens: 10, output_tokens: 0 } }
                },
                { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
                { type: 'content_block_stop', index: 0 },
                { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
                { type: 'message_stop' },
                {
                    type: 'message_start',
                    message: { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'myTool', input: {} }], usage: { input_tokens: 10, output_tokens: 0 } }
                },
                { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call_1', name: 'myTool', input: {} } },
                { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } },
                { type: 'content_block_stop', index: 0 },
                { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } },
                { type: 'message_stop' },
            ];

            const params = await runToolLoop(events);

            expect(params).to.have.lengthOf(2);
            const emptyMessages = params[1].messages.filter(message => Array.isArray(message.content) && message.content.length === 0);
            expect(emptyMessages).to.be.empty;
        });
    });

    describe('non-streaming requests', () => {
        /** Mock client whose messages.create() resolves to a message with the given content blocks. */
        function createNonStreamingModel(content: object[]): AnthropicModel {
            @injectable()
            class MockAnthropicModel extends AnthropicModel {
                protected override initializeAnthropic(): Anthropic {
                    return {
                        messages: {
                            create: async () => ({ content, usage: { input_tokens: 10, output_tokens: 5 } })
                        }
                    } as unknown as Anthropic;
                }
            }
            return buildModel(MockAnthropicModel, {
                id: 'test-id', model: 'claude-opus-4-5', status: { status: 'ready' },
                enableStreaming: false, useCaching: false, apiKey: () => 'test-key', url: undefined
            });
        }

        const request: UserRequest = {
            messages: [{ actor: 'user', type: 'text', text: 'hello' }],
            agentId: 'test', sessionId: 'session', requestId: 'req'
        };

        it('returns the text when a thinking block precedes it', async () => {
            const model = createNonStreamingModel([
                { type: 'thinking', thinking: 'Considering the question.', signature: 'sig' },
                { type: 'text', text: 'Hello!' }
            ]);
            const response = await model.request(request);
            expect((response as LanguageModelTextResponse).text).to.equal('Hello!');
        });

        it('joins multiple text blocks', async () => {
            const model = createNonStreamingModel([
                { type: 'text', text: 'Hel' },
                { type: 'text', text: 'lo' }
            ]);
            const response = await model.request(request);
            expect((response as LanguageModelTextResponse).text).to.equal('Hello');
        });
    });

    describe('streaming token usage', () => {
        /**
         * Builds a mock Anthropic client whose messages.stream() yields
         * the supplied raw Anthropic-format event objects. This lets the real
         * translation logic inside handleStreamingRequest run unchanged.
         */
        function buildMockAnthropic(anthropicEvents: object[]): Anthropic {
            return {
                messages: {
                    stream: (_params: object) => {
                        async function* iterate(): AsyncGenerator<object> {
                            for (const event of anthropicEvents) {
                                yield event;
                            }
                        }
                        const iter = iterate();
                        (iter as unknown as Record<string, unknown>).on = () => { /* no-op */ };
                        (iter as unknown as Record<string, unknown>).abort = () => { /* no-op */ };
                        return iter;
                    }
                }
            } as unknown as Anthropic;
        }

        function createModel(anthropicEventsByCall: object[][]): AnthropicModel {
            let callIndex = 0;
            @injectable()
            class MockAnthropicModel extends AnthropicModel {
                protected override initializeAnthropic(): Anthropic {
                    const events = anthropicEventsByCall[Math.min(callIndex++, anthropicEventsByCall.length - 1)];
                    return buildMockAnthropic(events);
                }
            }
            return buildModel(MockAnthropicModel, {
                id: 'test-id', model: 'claude-opus-4-5', status: { status: 'ready' },
                enableStreaming: true, useCaching: false, apiKey: () => 'test-key', url: undefined
            });
        }

        async function collectStreamParts(model: AnthropicModel, text: string): Promise<LanguageModelStreamResponsePart[]> {
            const request: UserRequest = {
                messages: [{ actor: 'user', type: 'text', text }],
                agentId: 'test',
                sessionId: 'test-session',
                requestId: 'test-req'
            };
            const response = await model.request(request);
            const parts: LanguageModelStreamResponsePart[] = [];
            if ('stream' in response) {
                for await (const part of response.stream) {
                    parts.push(part);
                }
            }
            return parts;
        }

        it('should yield output_tokens from message_stop only', async () => {
            // The real Anthropic API always sends output_tokens=0 in message_start.
            // The actual count arrives in message_delta.usage.output_tokens.
            // Only one UsageResponsePart is emitted: at message_stop.
            const events = [
                { type: 'message_start', message: { usage: { input_tokens: 1000, output_tokens: 0 } } },
                { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
                { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } },
                { type: 'content_block_stop', index: 0 },
                { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 42 } },
                { type: 'message_stop' },
            ];

            const parts = await collectStreamParts(createModel([events]), 'hi');
            const usageParts = parts.filter(isUsageResponsePart);

            // Only message_stop yields a usage part
            expect(usageParts).to.have.lengthOf(1);
            expect(usageParts[0].input_tokens).to.equal(1000);
            expect(usageParts[0].output_tokens).to.equal(42);
        });

        it('should report cache_creation_input_tokens when present', async () => {
            // Simulates reading a large file for the first time — most tokens go to cache_creation
            const events = [
                {
                    type: 'message_start',
                    message: {
                        usage: {
                            input_tokens: 500,
                            output_tokens: 0,
                            cache_creation_input_tokens: 55000,
                            cache_read_input_tokens: undefined
                        }
                    }
                },
                { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
                { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Summary' } },
                { type: 'content_block_stop', index: 0 },
                { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 150 } },
                { type: 'message_stop' },
            ];

            const parts = await collectStreamParts(createModel([events]), 'Summarize');
            const usageParts = parts.filter(isUsageResponsePart);

            // Only message_stop yields a usage part
            expect(usageParts).to.have.lengthOf(1);
            expect(usageParts[0].input_tokens).to.equal(500);
            expect(usageParts[0].output_tokens).to.equal(150);
            expect(usageParts[0].cache_creation_input_tokens).to.equal(55000);
        });

        it('should report per-turn tokens without accumulation across turns', async () => {
            // Within a single stream, two message_start/message_delta/message_stop sequences
            // appear back-to-back. Each turn yields its own per-turn values.
            const bothTurnsInOneStream = [
                // Turn 1: input=1000, output=20
                { type: 'message_start', message: { usage: { input_tokens: 1000, output_tokens: 0 } } },
                { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
                { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
                { type: 'content_block_stop', index: 0 },
                { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } },
                { type: 'message_stop' },
                // Turn 2: input=5000, output=80
                { type: 'message_start', message: { usage: { input_tokens: 5000, output_tokens: 0 } } },
                { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
                { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Final answer' } },
                { type: 'content_block_stop', index: 0 },
                { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 80 } },
                { type: 'message_stop' },
            ];

            const parts = await collectStreamParts(createModel([bothTurnsInOneStream]), 'hi');
            const usageParts = parts.filter(isUsageResponsePart);

            // Each turn emits one usage part at message_stop = 2 total
            expect(usageParts).to.have.lengthOf(2);

            // Turn 1: per-turn values only
            expect(usageParts[0].input_tokens).to.equal(1000);
            expect(usageParts[0].output_tokens).to.equal(20);

            // Turn 2: per-turn values only (not accumulated)
            expect(usageParts[1].input_tokens).to.equal(5000);
            expect(usageParts[1].output_tokens).to.equal(80);
        });

        it('should yield partial usage when stream is aborted before message_stop', async () => {
            // Simulates a user cancellation: message_start fires (giving input_tokens),
            // some content streams, message_delta gives output_tokens, then the stream
            // is aborted before message_stop. The partial usage should still be yielded.
            const abortError = new Error('Stream aborted');
            function buildAbortingAnthropic(streamEvents: object[], abortAfterIndex: number): Anthropic {
                return {
                    messages: {
                        stream: (_params: object) => {
                            async function* iterate(): AsyncGenerator<object> {
                                for (let i = 0; i < streamEvents.length; i++) {
                                    if (i === abortAfterIndex) {
                                        throw abortError;
                                    }
                                    yield streamEvents[i];
                                }
                            }
                            const iter = iterate();
                            (iter as unknown as Record<string, unknown>).on = () => { /* no-op */ };
                            (iter as unknown as Record<string, unknown>).abort = () => { /* no-op */ };
                            return iter;
                        }
                    }
                } as unknown as Anthropic;
            }

            const events = [
                { type: 'message_start', message: { usage: { input_tokens: 2000, output_tokens: 0 } } },
                { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
                { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } },
                { type: 'message_delta', delta: { stop_reason: undefined }, usage: { output_tokens: 15 } },
                // Abort happens here (index 4) — before message_stop
                { type: 'message_stop' },
            ];

            @injectable()
            class AbortingAnthropicModel extends AnthropicModel {
                protected override initializeAnthropic(): Anthropic {
                    return buildAbortingAnthropic(events, 4);
                }
            }
            const model = buildModel(AbortingAnthropicModel, {
                id: 'test-id', model: 'claude-opus-4-5', status: { status: 'ready' },
                enableStreaming: true, useCaching: false, apiKey: () => 'test-key', url: undefined
            });

            const request: UserRequest = {
                messages: [{ actor: 'user', type: 'text', text: 'hi' }],
                agentId: 'test',
                sessionId: 'test-session',
                requestId: 'test-req'
            };
            const response = await model.request(request);
            const parts: LanguageModelStreamResponsePart[] = [];
            let caughtError: Error | undefined;
            if ('stream' in response) {
                try {
                    for await (const part of response.stream) {
                        parts.push(part);
                    }
                } catch (e) {
                    caughtError = e as Error;
                }
            }

            // The abort error should propagate
            expect(caughtError).to.equal(abortError);

            // But partial usage should have been yielded in the finally block
            const usageParts = parts.filter(isUsageResponsePart);
            expect(usageParts).to.have.lengthOf(1);
            expect(usageParts[0].input_tokens).to.equal(2000);
            expect(usageParts[0].output_tokens).to.equal(15);
        });

        it('should only yield usage at message_stop, not at message_delta', async () => {
            // Usage is only emitted at message_stop for per-turn recording.
            const events = [
                { type: 'message_start', message: { usage: { input_tokens: 800, output_tokens: 0 } } },
                { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
                { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial' } },
                { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 55 } },
                { type: 'content_block_stop', index: 0 },
                { type: 'message_stop' },
            ];

            const parts = await collectStreamParts(createModel([events]), 'go');
            const usageParts = parts.filter(isUsageResponsePart);

            // Only one usage part from message_stop
            expect(usageParts).to.have.lengthOf(1);
            expect(usageParts[0].input_tokens).to.equal(800);
            expect(usageParts[0].output_tokens).to.equal(55);
        });
    });

    describe('getSettings effort API (adaptive thinking)', () => {
        it('maps level=minimal to effort=low', () => {
            const model = createReasoningModel('claude-opus-4-6', 'effort');
            const result = model.callGetSettings({ messages: [], reasoning: { level: 'minimal' } });
            expect(result.thinking).to.deep.equal({ type: 'adaptive', display: 'summarized' });
            expect(result.output_config).to.deep.equal({ effort: 'low' });
        });
        for (const level of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
            it(`transmits native level=${level} literally`, () => {
                const model = createReasoningModel('claude-opus-4-7', 'effort');
                const result = model.callGetSettings({ messages: [], reasoning: { level } });
                expect(result.output_config).to.deep.equal({ effort: level });
            });
        }
        for (const supportedLevels of [
            ['off', 'low', 'medium', 'high', 'auto'],
            ['off', 'low', 'medium', 'high', 'xhigh', 'auto'],
            ['off', 'low', 'medium', 'high', 'max', 'auto'],
            ['off', 'low', 'medium', 'high', 'xhigh', 'max', 'auto']
        ] satisfies ReasoningLevel[][]) {
            for (const level of ['xhigh', 'max'] as const) {
                it(`clamps ${level} against supported levels ${supportedLevels.join(', ')}`, () => {
                    const support: ReasoningSupport = { supportedLevels, defaultLevel: 'auto' };
                    const model = createReasoningModel('custom-model', 'effort', support);
                    const result = model.callGetSettings({ messages: [], reasoning: { level } });
                    const effort = level === 'xhigh'
                        ? supportedLevels.includes('xhigh') ? 'xhigh' : supportedLevels.includes('max') ? 'max' : 'high'
                        : supportedLevels.includes('max') ? 'max' : supportedLevels.includes('xhigh') ? 'xhigh' : 'high';
                    expect(result.output_config).to.deep.equal({ effort });
                });
            }
        }
        it('clamps base efforts as well as extended efforts for direct backend requests', () => {
            const model = createReasoningModel('custom-model', 'effort', { supportedLevels: ['low', 'max', 'auto'], defaultLevel: 'auto' });
            const result = model.callGetSettings({ messages: [], reasoning: { level: 'high' } });
            expect(result.output_config).to.deep.equal({ effort: 'max' });
        });
        it('does not generate reasoning when the shared clamp resolves to off', () => {
            const model = createReasoningModel('custom-model', 'effort', { supportedLevels: ['off', 'auto'], defaultLevel: 'auto' });
            const result = model.callGetSettings({ messages: [], reasoning: { level: 'max' } });
            expect(result.thinking).to.equal(undefined);
            expect(result.output_config).to.equal(undefined);
        });
        it('uses the provider default when auto is the only supported level', () => {
            const model = createReasoningModel('custom-model', 'effort', { supportedLevels: ['auto'], defaultLevel: 'auto' });
            const result = model.callGetSettings({ messages: [], reasoning: { level: 'max' } });
            expect(result.thinking).to.deep.equal({ type: 'adaptive', display: 'summarized' });
            expect(result.output_config).to.equal(undefined);
        });
        it('omits output_config on level=auto so the provider default applies', () => {
            const model = createReasoningModel('claude-opus-4-6', 'effort');
            const result = model.callGetSettings({ messages: [], reasoning: { level: 'auto' } });
            expect(result.thinking).to.deep.equal({ type: 'adaptive', display: 'summarized' });
            expect(result.output_config).to.equal(undefined);
        });
        it('omits thinking entirely when level=off', () => {
            const model = createReasoningModel('claude-opus-4-7', 'effort');
            const result = model.callGetSettings({ messages: [], reasoning: { level: 'off' } });
            expect(result.thinking).to.equal(undefined);
        });
        it('preserves raw request settings when level=off', () => {
            const model = createReasoningModel('claude-opus-4-7', 'effort');
            const settings = { thinking: { type: 'disabled' }, output_config: { effort: 'low' } };
            expect(model.callGetSettings({ messages: [], settings, reasoning: { level: 'off' } })).to.deep.equal(settings);
        });
        it('omits generated settings when no reasoning level is requested', () => {
            const model = createReasoningModel('claude-opus-4-7', 'effort');
            expect(model.callGetSettings({ messages: [] })).to.deep.equal({});
        });
    });

    describe('getSettings budget API (legacy extended thinking)', () => {
        const budgets: [ReasoningLevel, number][] = [['minimal', 1024], ['low', 4096], ['medium', 16000], ['high', 32000], ['auto', 8000]];
        for (const [level, budget_tokens] of budgets) {
            it(`preserves the legacy budget for ${level}`, () => {
                const model = createReasoningModel('claude-sonnet-4-20250514', 'budget');
                const result = model.callGetSettings({ messages: [], reasoning: { level } });
                expect(result.thinking).to.deep.equal({ type: 'enabled', budget_tokens });
                expect(result.output_config).to.equal(undefined);
            });
        }
        for (const level of ['xhigh', 'max'] as const) {
            it(`clamps ${level} to the highest legacy budget instead of using the auto budget`, () => {
                const model = createReasoningModel('claude-sonnet-4-20250514', 'budget');
                const result = model.callGetSettings({ messages: [], reasoning: { level } });
                expect(result.thinking).to.deep.equal({ type: 'enabled', budget_tokens: 32000 });
                expect(result.output_config).to.equal(undefined);
            });
        }
        it('emits thinking.type="enabled" with budget_tokens for level=medium', () => {
            const model = createReasoningModel('claude-sonnet-4-20250514', 'budget');
            const result = model.callGetSettings({ messages: [], reasoning: { level: 'medium' } });
            expect(result.thinking).to.deep.equal({ type: 'enabled', budget_tokens: 16000 });
        });
        it('enforces Anthropic 1024 minimum budget for level=minimal', () => {
            const model = createReasoningModel('claude-sonnet-4-20250514', 'budget');
            const result = model.callGetSettings({ messages: [], reasoning: { level: 'minimal' } });
            expect(result.thinking).to.deep.equal({ type: 'enabled', budget_tokens: 1024 });
        });
        it('uses a positive budget for level=high', () => {
            const model = createReasoningModel('claude-sonnet-4-20250514', 'budget');
            const result = model.callGetSettings({ messages: [], reasoning: { level: 'high' } });
            const thinking = result.thinking as { type: string, budget_tokens: number };
            expect(thinking.type).to.equal('enabled');
            expect(thinking.budget_tokens).to.be.greaterThan(16000);
        });
        it('omits thinking entirely when level=off', () => {
            const model = createReasoningModel('claude-sonnet-4-20250514', 'budget');
            const result = model.callGetSettings({ messages: [], reasoning: { level: 'off' } });
            expect(result.thinking).to.equal(undefined);
        });
    });

    describe('non-reasoning models', () => {
        it('does not generate reasoning settings when only the reasoning API is known', () => {
            const model = createNonReasoningModel('custom-model');
            model.reasoningApi = 'effort';
            const settings = { output_config: { effort: 'medium' } };
            expect(model.callGetSettings({ messages: [], settings, reasoning: { level: 'max' } })).to.deep.equal(settings);
        });
        it('ignores reasoning settings when the model has no reasoningSupport', () => {
            const model = createNonReasoningModel('claude-3-5-sonnet-20241022');
            const result = model.callGetSettings({ messages: [], reasoning: { level: 'high' } });
            expect(result.thinking).to.equal(undefined);
        });
    });

    describe('server tools', () => {
        it('createTools injects native params only for enabled server tool ids', () => {
            const model = createNonReasoningModel('claude-opus-4-5');
            const tools = model.callCreateTools({ messages: [], tools: [], serverTools: ['web_fetch', 'web_search'] });
            expect(tools).to.deep.include({ type: 'web_fetch_20250910', name: 'web_fetch' });
            expect(tools).to.deep.include({ type: 'web_search_20250305', name: 'web_search' });
        });

        it('createTools omits server tools that are not enabled', () => {
            const model = createNonReasoningModel('claude-opus-4-5');
            const tools = model.callCreateTools({ messages: [], tools: [], serverTools: ['web_fetch'] });
            expect(tools?.some(tool => 'type' in tool && tool.type === 'web_fetch_20250910')).to.be.true;
            expect(tools?.some(tool => 'type' in tool && tool.type === 'web_search_20250305')).to.be.false;
        });

        it('createTools returns undefined when neither client nor server tools are present', () => {
            const model = createNonReasoningModel('claude-opus-4-5');
            expect(model.callCreateTools({ messages: [], tools: [] })).to.equal(undefined);
        });

        it('surfaces a finished server tool call from server_tool_use + web_fetch_tool_result blocks', async () => {
            const resultContent = { type: 'web_fetch_result', url: 'https://example.com', content: { type: 'document' } };
            const events = [
                { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0 } } },
                { type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'srv-1', name: 'web_fetch', input: {} } },
                { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"url":"https://example.com"}' } },
                { type: 'content_block_stop', index: 0 },
                { type: 'content_block_start', index: 1, content_block: { type: 'web_fetch_tool_result', tool_use_id: 'srv-1', content: resultContent } },
                { type: 'content_block_stop', index: 1 },
                { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
                { type: 'message_stop' },
            ];

            @injectable()
            class MockAnthropicModel extends AnthropicModel {
                protected override initializeAnthropic(): Anthropic {
                    return buildMockAnthropicStream(events);
                }
            }
            const model = buildModel(MockAnthropicModel, {
                id: 'test-id', model: 'claude-opus-4-5', status: { status: 'ready' },
                enableStreaming: true, useCaching: false, apiKey: () => 'test-key', url: undefined
            });

            const parts = await collectParts(model, 'fetch https://example.com');
            const serverParts = parts.filter(isServerToolCallResponsePart);
            const finished = serverParts.flatMap(p => p.server_tool_calls).find(c => c.finished);

            expect(finished).to.not.be.undefined;
            expect(finished!.id).to.equal('srv-1');
            expect(finished!.name).to.equal('web_fetch');
            expect(finished!.arguments).to.equal('{"url":"https://example.com"}');
            // The result is a compact, human-readable summary for rendering...
            expect(finished!.result).to.deep.equal({ content: [{ type: 'text', text: 'Fetched https://example.com' }] });
            // ...while the raw provider block is preserved on `data` for faithful replay.
            expect(JSON.parse(finished!.data![ANTHROPIC_RESULT_BLOCK_DATA_KEY])).to.deep.equal(resultContent);
        });

        it('reconstructs the server tool blocks from a ServerToolUseMessage on replay', async () => {
            let capturedParams: Anthropic.MessageCreateParams | undefined;
            @injectable()
            class MockAnthropicModel extends AnthropicModel {
                protected override initializeAnthropic(): Anthropic {
                    return {
                        messages: {
                            stream: (params: Anthropic.MessageCreateParams) => {
                                capturedParams = params;
                                async function* iterate(): AsyncGenerator<object> { /* no events */ }
                                const iter = iterate();
                                (iter as unknown as Record<string, unknown>).on = () => { /* no-op */ };
                                (iter as unknown as Record<string, unknown>).abort = () => { /* no-op */ };
                                return iter;
                            }
                        }
                    } as unknown as Anthropic;
                }
            }
            const model = buildModel(MockAnthropicModel, {
                id: 'test-id', model: 'claude-opus-4-5', status: { status: 'ready' },
                enableStreaming: true, useCaching: false, apiKey: () => 'test-key', url: undefined
            });

            const rawBlock = { type: 'web_fetch_result', url: 'https://example.com', content: { type: 'document', title: 'Example' } };
            const request: UserRequest = {
                messages: [
                    { actor: 'user', type: 'text', text: 'hi' },
                    {
                        actor: 'ai', type: 'server_tool_use', id: 'srv-1', name: 'web_fetch',
                        input: { url: 'https://example.com' },
                        // The renderable summary lives on result; the faithful raw block lives on data.
                        result: { content: [{ type: 'text', text: 'Fetched https://example.com' }] },
                        data: { [ANTHROPIC_RESULT_BLOCK_DATA_KEY]: JSON.stringify(rawBlock) }
                    }
                ],
                agentId: 'test', sessionId: 'session', requestId: 'req'
            };
            const response = await model.request(request);
            if ('stream' in response) {
                // drain to ensure stream() is invoked
                // eslint-disable-next-line @typescript-eslint/no-unused-vars
                for await (const _part of response.stream) { /* no-op */ }
            }

            const allBlocks = (capturedParams?.messages ?? []).flatMap(m => Array.isArray(m.content) ? m.content : []);
            expect(allBlocks.some(b => b.type === 'server_tool_use' && b.id === 'srv-1')).to.be.true;
            const resultBlock = allBlocks.find(b => b.type === 'web_fetch_tool_result' && b.tool_use_id === 'srv-1');
            expect(resultBlock).to.not.be.undefined;
            // The raw block from `data` is reconstructed faithfully (not the rendering summary).
            expect((resultBlock as { content: unknown }).content).to.deep.equal(rawBlock);
        });

        it('surfaces the deferred tool search as a running then finished server tool call', async () => {
            const events = [
                { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0 } } },
                { type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'ts-1', name: 'tool_search_tool_bm25', input: {} } },
                { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":"file"}' } },
                { type: 'content_block_stop', index: 0 },
                {
                    type: 'content_block_start', index: 1,
                    content_block: {
                        type: 'tool_search_tool_result', tool_use_id: 'ts-1',
                        content: { type: 'tool_search_tool_search_result', tool_references: [{}, {}] }
                    }
                },
                { type: 'content_block_stop', index: 1 },
                { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
                { type: 'message_stop' },
            ];

            const ModelClass = injectable()(class extends AnthropicModel {
                protected override initializeAnthropic(): Anthropic {
                    return buildMockAnthropicStream(events);
                }
            });
            const model = buildModel(ModelClass, {
                id: 'test-id', model: 'claude-opus-4-5', status: { status: 'ready' }, enableStreaming: true, useCaching: false,
                apiKey: () => 'test-key', url: undefined
            });

            const parts = await collectParts(model, 'do something requiring a deferred tool');
            const calls = parts.filter(isServerToolCallResponsePart).flatMap(p => p.server_tool_calls);

            // The native `tool_search_tool_bm25` invocation is surfaced under the stable, user-facing name.
            const running = calls.find(c => !c.finished && c.name === 'tool_search');
            expect(running).to.not.be.undefined;
            expect(running!.id).to.equal('ts-1');

            const finished = calls.find(c => c.finished);
            expect(finished).to.not.be.undefined;
            expect(finished!.id).to.equal('ts-1');
            expect(finished!.name).to.equal('tool_search');
            expect(finished!.arguments).to.equal('{"query":"file"}');
            expect(finished!.result).to.deep.equal({ content: [{ type: 'text', text: 'Found 2 tools.' }] });
        });

        it('drops the deferred tool search server tool use message on replay', async () => {
            let capturedParams: Anthropic.MessageCreateParams | undefined;
            const ModelClass = injectable()(class extends AnthropicModel {
                protected override initializeAnthropic(): Anthropic {
                    return {
                        messages: {
                            stream: (params: Anthropic.MessageCreateParams) => {
                                capturedParams = params;
                                async function* iterate(): AsyncGenerator<object> { /* no events */ }
                                const iter = iterate();
                                (iter as unknown as Record<string, unknown>).on = () => { /* no-op */ };
                                (iter as unknown as Record<string, unknown>).abort = () => { /* no-op */ };
                                return iter;
                            }
                        }
                    } as unknown as Anthropic;
                }
            });
            const model = buildModel(ModelClass, {
                id: 'test-id', model: 'claude-opus-4-5', status: { status: 'ready' }, enableStreaming: true, useCaching: false,
                apiKey: () => 'test-key', url: undefined
            });

            const request: UserRequest = {
                messages: [
                    { actor: 'user', type: 'text', text: 'hi' },
                    {
                        actor: 'ai', type: 'server_tool_use', id: 'ts-1', name: 'tool_search',
                        input: { query: 'file' },
                        result: { content: [{ type: 'text', text: 'Found 2 tools.' }] }
                    }
                ],
                agentId: 'test', sessionId: 'session', requestId: 'req'
            };
            const response = await model.request(request);
            if ('stream' in response) {
                // eslint-disable-next-line @typescript-eslint/no-unused-vars
                for await (const _part of response.stream) { /* no-op */ }
            }

            const allBlocks = (capturedParams?.messages ?? []).flatMap(m => Array.isArray(m.content) ? m.content : []);
            expect(allBlocks.some(b => b.type === 'server_tool_use')).to.be.false;
        });
    });

    describe('server-side compaction', () => {

        function textMessage(text: string, actor: 'user' | 'ai' = 'user'): LanguageModelMessage {
            return { actor, type: 'text', text, query: text } as unknown as LanguageModelMessage;
        }

        function compactionMessage(provider: string): CompactionMessage {
            return {
                actor: 'ai',
                type: 'compaction',
                provider,
                data: { content: 'summary of earlier turns', encrypted_content: 'opaque-blob' },
                summary: 'summary of earlier turns'
            };
        }

        function findCompactionBlock(messages: Anthropic.Messages.MessageParam[]): { type: string; content: unknown; encrypted_content: unknown } | undefined {
            for (const message of messages) {
                if (Array.isArray(message.content)) {
                    for (const block of message.content) {
                        if ((block as { type?: string }).type === 'compaction') {
                            return block as unknown as { type: string; content: unknown; encrypted_content: unknown };
                        }
                    }
                }
            }
            return undefined;
        }

        function createCompactionModel(
            serverSideCompactionEnabledByDefault: boolean,
            serverSideCompactionSupport: boolean = true,
            serverSideCompactionTokenThresholdByDefault?: number
        ): TestableAnthropicModel {
            return buildModel(TestableAnthropicModel, {
                id: 'test-id', model: 'claude-opus-4-6', status: { status: 'ready' }, enableStreaming: true, useCaching: false,
                apiKey: () => 'test-key', url: undefined, maxTokens: DEFAULT_MAX_TOKENS, maxRetries: 3,
                serverSideCompactionSupport, serverSideCompactionEnabledByDefault, serverSideCompactionTokenThresholdByDefault
            });
        }

        describe('transformToAnthropicParams', () => {
            it('emits a compaction block for an anthropic compaction message when compaction is enabled, retaining surrounding messages', () => {
                const messages: LanguageModelMessage[] = [textMessage('first user turn'), compactionMessage('anthropic'), textMessage('second user turn')];

                const { messages: result } = transformToAnthropicParams(messages, false, true);

                const compactionBlock = findCompactionBlock(result);
                expect(compactionBlock, 'compaction block present').to.not.equal(undefined);
                expect(compactionBlock!.content).to.equal('summary of earlier turns');
                expect(compactionBlock!.encrypted_content).to.equal('opaque-blob');

                const flattened = JSON.stringify(result);
                expect(flattened).to.contain('first user turn');
                expect(flattened).to.contain('second user turn');
            });

            it('omits the compaction block when compaction is disabled, retaining surrounding messages', () => {
                const messages: LanguageModelMessage[] = [textMessage('first user turn'), compactionMessage('anthropic'), textMessage('second user turn')];

                const { messages: result } = transformToAnthropicParams(messages, false, false);

                expect(findCompactionBlock(result), 'no compaction block').to.equal(undefined);
                const flattened = JSON.stringify(result);
                expect(flattened).to.contain('first user turn');
                expect(flattened).to.contain('second user turn');
            });

            it('skips a foreign-provider compaction message even when compaction is enabled', () => {
                const messages: LanguageModelMessage[] = [textMessage('first user turn'), compactionMessage('openai-responses'), textMessage('second user turn')];

                const { messages: result } = transformToAnthropicParams(messages, false, true);

                expect(findCompactionBlock(result), 'no compaction block for foreign provider').to.equal(undefined);
                const flattened = JSON.stringify(result);
                expect(flattened).to.contain('first user turn');
                expect(flattened).to.contain('second user turn');
            });
        });

        describe('applyCompactionParams', () => {
            function baseParams(): Anthropic.MessageCreateParams {
                return { max_tokens: DEFAULT_MAX_TOKENS, model: 'claude-opus-4-6', messages: [] };
            }

            it('adds the beta flag and context_management when compaction is enabled by default (capable model)', () => {
                // claude-opus-4-6 is capable; serverSideCompactionEnabledByDefault=true, no session override.
                const model = createCompactionModel(true);
                const params = model.callApplyCompactionParams(baseParams(), {
                    messages: []
                });
                const beta = params as Anthropic.MessageCreateParams & Anthropic.Beta.Messages.MessageCreateParams;

                expect(beta.betas).to.deep.equal(['compact-2026-01-12']);
                expect(beta.context_management).to.deep.equal({ edits: [{ type: 'compact_20260112' }] });
            });

            it('adds the model default token threshold', () => {
                const model = createCompactionModel(true, true, 280_000);
                const params = model.callApplyCompactionParams(baseParams(), { messages: [] });
                const beta = params as Anthropic.MessageCreateParams & Anthropic.Beta.Messages.MessageCreateParams;

                expect(beta.context_management).to.deep.equal({
                    edits: [{ type: 'compact_20260112', trigger: { type: 'input_tokens', value: 280_000 } }]
                });
            });

            it('uses the session token threshold over the model default', () => {
                const model = createCompactionModel(true, true, 280_000);
                const params = model.callApplyCompactionParams(baseParams(), {
                    messages: [],
                    compaction: { tokenThreshold: 300_000 }
                });
                const beta = params as Anthropic.MessageCreateParams & Anthropic.Beta.Messages.MessageCreateParams;

                expect(beta.context_management).to.deep.equal({
                    edits: [{ type: 'compact_20260112', trigger: { type: 'input_tokens', value: 300_000 } }]
                });
            });

            it('leaves params unchanged when compaction is disabled by default', () => {
                const model = createCompactionModel(false);
                const params = model.callApplyCompactionParams(baseParams(), {
                    messages: []
                });
                const beta = params as Anthropic.MessageCreateParams & Partial<Anthropic.Beta.Messages.MessageCreateParams>;

                expect(beta.betas).to.equal(undefined);
                expect(beta.context_management).to.equal(undefined);
            });

            it('session enables compaction over a false default (capable model)', () => {
                const model = createCompactionModel(false);

                const enabled = model.callApplyCompactionParams(baseParams(), {
                    messages: [],
                    compaction: { enabled: true }
                }) as Anthropic.MessageCreateParams & Partial<Anthropic.Beta.Messages.MessageCreateParams>;
                expect(enabled.betas).to.deep.equal(['compact-2026-01-12']);
            });

            it('session disables compaction over a true default', () => {
                const model = createCompactionModel(true);

                // compaction.enabled=false wins even when serverSideCompactionEnabledByDefault is true
                const forcedOff = model.callApplyCompactionParams(baseParams(), {
                    messages: [],
                    compaction: { enabled: false }
                }) as Anthropic.MessageCreateParams & Partial<Anthropic.Beta.Messages.MessageCreateParams>;
                expect(forcedOff.betas).to.equal(undefined);
            });

            it('leaves params unchanged when the model does not support server-side compaction, regardless of activation', () => {
                const incapableModel = createCompactionModel(true, false);
                const params = incapableModel.callApplyCompactionParams(baseParams(), {
                    messages: [],
                    compaction: { enabled: true }
                });
                const beta = params as Anthropic.MessageCreateParams & Partial<Anthropic.Beta.Messages.MessageCreateParams>;

                expect(beta.betas).to.equal(undefined);
                expect(beta.context_management).to.equal(undefined);
            });

            it('leaves params unchanged when no compaction request settings are provided and default is false', () => {
                const model = createCompactionModel(false);
                const params = model.callApplyCompactionParams(baseParams(), { messages: [] });
                const beta = params as Anthropic.MessageCreateParams & Partial<Anthropic.Beta.Messages.MessageCreateParams>;

                expect(beta.betas).to.equal(undefined);
                expect(beta.context_management).to.equal(undefined);
            });
        });
    });

    describe('thinking prefix mismatch retry', () => {
        const PREFIX_MISMATCH_MESSAGE = '400 messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.';

        function apiError(message: string): Error {
            return Object.assign(new Error(message), { status: 400 });
        }

        function stream(events: object[], error?: Error): AsyncGenerator<object> {
            async function* iterate(): AsyncGenerator<object> {
                if (error) {
                    throw error;
                }
                for (const event of events) {
                    yield event;
                }
            }
            const iter = iterate();
            (iter as unknown as Record<string, unknown>).on = () => { /* no-op */ };
            (iter as unknown as Record<string, unknown>).abort = () => { /* no-op */ };
            return iter;
        }

        const answer = [
            { type: 'message_start', message: { role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: 0 } } },
            { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'answer' } },
            { type: 'content_block_stop', index: 0 },
            { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
            { type: 'message_stop' }
        ];

        /** The first request is rejected with the given error, every later one is answered. */
        function createModel(error: Error, stableParams: Anthropic.MessageCreateParams[], betaParams: object[]): AnthropicModel {
            let call = 0;
            const ModelClass = injectable()(class extends AnthropicModel {
                protected override initializeAnthropic(): Anthropic {
                    return {
                        baseURL: 'https://api.anthropic.com',
                        messages: {
                            stream: (params: Anthropic.MessageCreateParams) => {
                                stableParams.push(params);
                                return call++ === 0 ? stream([], error) : stream(answer);
                            }
                        },
                        beta: { messages: { stream: (params: object) => { betaParams.push(params); return stream(answer); } } }
                    } as unknown as Anthropic;
                }
            });
            return buildModel(ModelClass, {
                id: 'test-id', model: 'claude-fable-5-2', status: { status: 'ready' }, enableStreaming: true, useCaching: false,
                apiKey: () => 'test-key', url: undefined, reasoningApi: 'effort',
                reasoningSupport: { supportedLevels: ['off', 'low', 'medium', 'high', 'auto'], defaultLevel: 'auto' }
            });
        }

        async function send(model: AnthropicModel, reasoning: ReasoningLevel): Promise<LanguageModelStreamResponsePart[]> {
            const response = await model.request({
                messages: [
                    { actor: 'user', type: 'text', text: 'first question' },
                    { actor: 'ai', type: 'thinking', thinking: 'reasoning', signature: 'sig' },
                    { actor: 'ai', type: 'text', text: 'first answer' },
                    { actor: 'user', type: 'text', text: 'next question' }
                ],
                reasoning: { level: reasoning },
                agentId: 'test', sessionId: 'session', requestId: 'req'
            });
            const parts: LanguageModelStreamResponsePart[] = [];
            if ('stream' in response) {
                for await (const part of response.stream) {
                    parts.push(part);
                }
            }
            return parts;
        }

        it('retries once and lets the API drop the thinking blocks that no longer match', async () => {
            const stableParams: Anthropic.MessageCreateParams[] = [];
            const betaParams: Record<string, unknown>[] = [];
            const parts = await send(createModel(apiError(PREFIX_MISMATCH_MESSAGE), stableParams, betaParams), 'high');

            expect(stableParams).to.have.lengthOf(1);
            expect(betaParams).to.have.lengthOf(1);
            expect(betaParams[0].betas).to.deep.equal(['thinking-binding-controls-2026-08-01']);
            expect(betaParams[0].thinking).to.deep.equal({
                type: 'adaptive', display: 'summarized', block_binding: { prefix_mismatch_behavior: 'drop_block' }
            });
            expect(parts.some(part => 'content' in part && part.content === 'answer')).to.be.true;
        });

        it('retries once without the thinking of earlier turns when no thinking setting is sent', async () => {
            // Models such as Fable 5.2 think by default, so the history holds thinking blocks even with reasoning off.
            const stableParams: Anthropic.MessageCreateParams[] = [];
            const betaParams: object[] = [];
            const parts = await send(createModel(apiError(PREFIX_MISMATCH_MESSAGE), stableParams, betaParams), 'off');

            expect(stableParams).to.have.lengthOf(2);
            expect(betaParams).to.be.empty;
            expect(stableParams[0].messages[1].content).to.deep.include({ type: 'thinking', thinking: 'reasoning', signature: 'sig' });
            expect(stableParams[1].messages.map(message => message.role)).to.deep.equal(['user', 'assistant', 'user']);
            expect(stableParams[1].messages[1].content).to.deep.equal([{ type: 'text', text: 'first answer' }]);
            expect(stableParams[1].thinking).to.equal(undefined);
            expect(parts.some(part => 'content' in part && part.content === 'answer')).to.be.true;
        });

        it('does not retry other errors', async () => {
            const stableParams: Anthropic.MessageCreateParams[] = [];
            const betaParams: object[] = [];
            const model = createModel(apiError('400 messages.1: some other problem'), stableParams, betaParams);

            await expectRejection(send(model, 'high'), 'some other problem');
            expect(stableParams).to.have.lengthOf(1);
            expect(betaParams).to.be.empty;
        });

        async function expectRejection(promise: Promise<unknown>, message: string): Promise<void> {
            try {
                await promise;
            } catch (error) {
                expect((error as Error).message).to.contain(message);
                return;
            }
            expect.fail('expected the request to fail');
        }
    });
});

/** Builds a mock Anthropic client whose messages.stream() yields the supplied raw events. */
function buildMockAnthropicStream(anthropicEvents: object[]): Anthropic {
    return {
        messages: {
            stream: (_params: object) => {
                async function* iterate(): AsyncGenerator<object> {
                    for (const event of anthropicEvents) {
                        yield event;
                    }
                }
                const iter = iterate();
                (iter as unknown as Record<string, unknown>).on = () => { /* no-op */ };
                (iter as unknown as Record<string, unknown>).abort = () => { /* no-op */ };
                return iter;
            }
        }
    } as unknown as Anthropic;
}

async function collectParts(model: AnthropicModel, text: string): Promise<LanguageModelStreamResponsePart[]> {
    const request: UserRequest = {
        messages: [{ actor: 'user', type: 'text', text }],
        serverTools: ['web_fetch'],
        agentId: 'test', sessionId: 'session', requestId: 'req'
    };
    const response = await model.request(request);
    const parts: LanguageModelStreamResponsePart[] = [];
    if ('stream' in response) {
        for await (const part of response.stream) {
            parts.push(part);
        }
    }
    return parts;
}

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

describe('AnthropicModel - cancellation listeners', () => {

    const toolRound = [
        { type: 'message_start', message: { role: 'assistant', content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call_1', name: 'myTool', input: {} } },
        { type: 'content_block_stop', index: 0 }
    ];
    async function run(rounds: (object[] | Error)[], onEvent: (round: number, source: CancellationTokenSource) => boolean | void = () => { }): Promise<{
        liveAtStart: number[], aborted: number[], live: number
    }> {
        const { source, token, live } = trackedToken();
        const liveAtStart: number[] = [];
        const aborted: number[] = [];
        const ModelClass = injectable()(class extends AnthropicModel {
            protected override initializeAnthropic(): Anthropic {
                const stream = () => {
                    const round = liveAtStart.push(live.size);
                    const events = rounds[round - 1] ?? [];
                    async function* iterate(): AsyncGenerator<object> {
                        if (events instanceof Error) {
                            throw events;
                        }
                        yield* events;
                    }
                    return Object.assign(iterate(), { on: () => { }, abort: () => aborted.push(round) });
                };
                return { baseURL: 'https://api.anthropic.com', messages: { stream }, beta: { messages: { stream } } } as unknown as Anthropic;
            }
        });
        const model = buildModel(ModelClass, {
            id: 'test-id', model: 'claude-opus-4-5', status: { status: 'ready' }, enableStreaming: true, useCaching: false,
            apiKey: () => 'test-key', url: undefined
        });
        const response = await model.request({
            messages: [{ actor: 'user', type: 'text', text: 'go' }],
            tools: [{ id: 'myTool', name: 'myTool', parameters: { type: 'object', properties: {} }, handler: async () => 'ok' }],
            agentId: 'test', sessionId: 'session', requestId: 'req'
        }, token);
        try {
            if ('stream' in response) {
                for await (const _part of response.stream) {
                    if (onEvent(liveAtStart.length, source)) {
                        break;
                    }
                }
            }
        } catch { /* the failing-stream case only looks at the listeners */ }
        return { liveAtStart, aborted, live: live.size };
    }

    it('keeps no listener from earlier tool rounds', async () => {
        expect(await run([toolRound, toolRound])).to.deep.equal({ liveAtStart: [0, 0, 0], aborted: [], live: 0 });
    });

    it('aborts only the running round when cancelled', async () => {
        expect((await run([toolRound, toolRound], (round, source) => { if (round === 2) { source.cancel(); } })).aborted).to.deep.equal([2]);
    });

    it('removes the listener on a stream error, an early stop and a thinking retry', async () => {
        const mismatch = Object.assign(new Error('The block is bound to a different conversation.'), { status: 400 });
        expect((await run([new Error('boom')])).live).to.equal(0);
        expect((await run([toolRound], () => true)).live).to.equal(0);
        expect((await run([mismatch])).liveAtStart).to.deep.equal([0, 0]);
    });
});
