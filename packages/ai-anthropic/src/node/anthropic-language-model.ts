// *****************************************************************************
// Copyright (C) 2024 EclipseSource GmbH.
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
    formatToolCallContentForModel,
    getToolCallImageResults,
    ImageContent,
    ImageMimeType,
    isToolCallContent,
    LanguageModel,
    LanguageModelMessage,
    LanguageModelRequest,
    LanguageModelResponse,
    LanguageModelStatus,
    LanguageModelStreamResponse,
    LanguageModelStreamResponsePart,
    LanguageModelTextResponse,
    ReasoningApi,
    ReasoningSupport,
    resolveCompactionTokenThreshold,
    resolveServerSideCompaction,
    ServerToolCallResponsePart,
    ServerToolDescriptor,
    ToolCallContent,
    ToolCallResult,
    ToolCallExecutor,
    createToolCallError,
    UserRequest
} from '@theia/ai-core';
import { CancellationToken, ILogger, isArray, nls } from '@theia/core';
import { inject, injectable, named, postConstruct } from '@theia/core/shared/inversify';
import { Anthropic } from '@anthropic-ai/sdk';
import type { Base64ImageSource, ImageBlockParam, Message, MessageParam, ToolResultBlockParam } from '@anthropic-ai/sdk/resources';
import { createProxyFetch } from '@theia/ai-core/lib/node';
import { anthropicReasoningFor } from './anthropic-reasoning.js';
import { ANTHROPIC_TOOL_SEARCH, ANTHROPIC_TOOL_SEARCH_NATIVE, ANTHROPIC_WEB_FETCH, ANTHROPIC_WEB_SEARCH } from './anthropic-server-tools.js';

export const DEFAULT_MAX_TOKENS = 4096;

/**
 * Key under which the raw Anthropic server tool result block is stored on the server tool call's `data`,
 * so it can be reconstructed faithfully on replay. The human-readable `result` summary is kept separately
 * for rendering (see {@link buildServerToolResultPart}).
 */
export const ANTHROPIC_RESULT_BLOCK_DATA_KEY = 'anthropicResultBlock';
/** Key in a tool call's `data` for the id of the API response that requested it, so that its round can be restored on replay. */
export const ANTHROPIC_MESSAGE_ID_DATA_KEY = 'anthropicMessageId';

/** Origin of the official Anthropic API, the SDK's default base URL. */
const ANTHROPIC_API_ORIGIN = 'https://api.anthropic.com';

/** Beta that adds `thinking.block_binding`, see {@link AnthropicModel.applyDropMismatchedThinking}. */
const THINKING_BINDING_CONTROLS_BETA = 'thinking-binding-controls-2026-08-01';

/**
 * Whether the API rejected the request because a replayed thinking block no longer matches the content before it,
 * e.g. because the system prompt, the tools or an earlier message changed since the block was created.
 */
const isThinkingPrefixMismatch = (error: unknown): boolean =>
    error instanceof Error && (error as { status?: unknown }).status === 400 && error.message.includes('bound to a different conversation');

/** Leaves out all thinking blocks, which the API accepts as long as none is left out in between. */
const removeThinking = (messages: readonly MessageParam[]): MessageParam[] => mergeConsecutiveSameRoleMessages(messages
    .map(message => ({ ...message, content: Array.isArray(message.content) ? message.content.filter(isNonThinkingParam) : message.content }))
    .filter(message => !Array.isArray(message.content) || message.content.length > 0));

/** The `thinking.block_binding` setting is only accepted while thinking is on. */
const canBindThinkingBlocks = (thinking: unknown): boolean => {
    const type = (thinking as { type?: unknown } | undefined)?.type;
    return type === 'adaptive' || type === 'enabled';
};

interface ToolCallback {
    readonly name: string;
    readonly id: string;
    readonly index: number;
    args: string;
}

/**
 * Anthropic rejects replayed thinking blocks without a signature, which reach us from API-compatible endpoints
 * that omit signature deltas and from streams cancelled before the signature arrived.
 *
 * Signed blocks with empty text are legitimate on the official API (e.g. `display: 'omitted'`) and must be
 * passed back as received. API-compatible gateways may however strip the text while forwarding the signature,
 * which Anthropic rejects ('each thinking block must contain thinking'). As both look identical, empty blocks
 * are only dropped when `dropEmptyThinking` is set, i.e. for custom endpoints.
 */
const isReplayableThinking = (thinking: string | undefined, signature: string | undefined, dropEmptyThinking: boolean): boolean =>
    !!signature && (!dropEmptyThinking || !!thinking?.trim());

/** The tool loop replays streamed messages raw (bypassing {@link createMessageContent}); drop thinking blocks Anthropic would reject. */
const dropUnreplayableThinking = (content: Message['content'], dropEmptyThinking: boolean): Message['content'] =>
    content.filter(block => {
        if (block.type === 'thinking' && !isReplayableThinking(block.thinking, block.signature, dropEmptyThinking)) {
            console.debug('Anthropic: dropping thinking block from tool loop replay that cannot be replayed (missing thinking text or signature)');
            return false;
        }
        return true;
    });

const createMessageContent = (message: LanguageModelMessage, compactionEnabled: boolean, dropEmptyThinking: boolean): MessageParam['content'] => {
    if (LanguageModelMessage.isCompactionMessage(message)) {
        // Only replay our own provider's compaction blocks, and only when the request will use the beta endpoint.
        // Returning [] for a skipped/foreign/disabled compaction message lets the surrounding real history carry the context.
        if (compactionEnabled && message.provider === 'anthropic') {
            const data = message.data as { content: string | null; encrypted_content: string | null };
            return [{ type: 'compaction', content: data.content, encrypted_content: data.encrypted_content }] as unknown as MessageParam['content'];
        }
        return [];
    } else if (LanguageModelMessage.isTextMessage(message)) {
        return [{ type: 'text', text: message.text }];
    } else if (LanguageModelMessage.isThinkingMessage(message)) {
        // Returning [] drops an unreplayable thinking block so the surrounding history still replays.
        if (!isReplayableThinking(message.thinking, message.signature, dropEmptyThinking)) {
            console.debug('Anthropic: dropping thinking block from history that cannot be replayed (missing thinking text or signature)');
            return [];
        }
        return [{ signature: message.signature, thinking: message.thinking, type: 'thinking' }];
    } else if (LanguageModelMessage.isToolUseMessage(message)) {
        return [{ id: message.id, input: message.input, name: message.name, type: 'tool_use' }];
    } else if (LanguageModelMessage.isToolResultMessage(message)) {
        return [{ type: 'tool_result', tool_use_id: message.tool_use_id, content: formatToolCallResult(message.content) }];
    } else if (LanguageModelMessage.isServerToolUseMessage(message)) {
        // Reconstruct the server tool invocation and its result so Anthropic can replay the prior turn.
        // The raw provider result block was stored on the message's `data` (see buildServerToolResultPart);
        // fall back to `result` for forward compatibility if it is missing.
        const useBlock: Anthropic.Messages.ServerToolUseBlockParam = {
            type: 'server_tool_use',
            id: message.id,
            name: message.name as Anthropic.Messages.ServerToolUseBlockParam['name'],
            input: message.input
        };
        let resultContent: unknown = message.result;
        const rawBlock = message.data?.[ANTHROPIC_RESULT_BLOCK_DATA_KEY];
        if (rawBlock) {
            try {
                resultContent = JSON.parse(rawBlock);
            } catch {
                // keep message.result as the fallback
            }
        }
        if (message.name === ANTHROPIC_WEB_SEARCH) {
            const resultBlock: Anthropic.Messages.WebSearchToolResultBlockParam = {
                type: 'web_search_tool_result',
                tool_use_id: message.id,
                content: resultContent as unknown as Anthropic.Messages.WebSearchToolResultBlockParam['content']
            };
            return [useBlock, resultBlock];
        }
        const fetchResultBlock: Anthropic.Messages.WebFetchToolResultBlockParam = {
            type: 'web_fetch_tool_result',
            tool_use_id: message.id,
            content: resultContent as unknown as Anthropic.Messages.WebFetchToolResultBlockParam['content']
        };
        return [useBlock, fetchResultBlock];
    } else if (LanguageModelMessage.isImageMessage(message)) {
        if (ImageContent.isBase64(message.image)) {
            return [{ type: 'image', source: { type: 'base64', media_type: mimeTypeToMediaType(message.image.mimeType), data: message.image.base64data } }];
        } else {
            return [{ type: 'image', source: { type: 'url', url: message.image.url } }];
        }
    }
    throw new Error(`Unknown message type:'${JSON.stringify(message)}'`);
};

function mimeTypeToMediaType(mimeType: ImageMimeType): Base64ImageSource['media_type'] {
    switch (mimeType) {
        case 'image/gif':
            return 'image/gif';
        case 'image/jpeg':
            return 'image/jpeg';
        case 'image/png':
            return 'image/png';
        case 'image/webp':
            return 'image/webp';
        default:
            return 'image/jpeg';
    }
}

type NonThinkingParam = Exclude<Anthropic.Messages.ContentBlockParam, Anthropic.Messages.ThinkingBlockParam | Anthropic.Messages.RedactedThinkingBlockParam>;
function isNonThinkingParam(
    content: Anthropic.Messages.ContentBlockParam
): content is NonThinkingParam {
    return content.type !== 'thinking' && content.type !== 'redacted_thinking';
}

/**
 * Transforms Theia language model messages to Anthropic API format
 * @param messages Array of LanguageModelRequestMessage to transform
 * @param addCacheControl whether to add prompt-cache control to the system message
 * @param compactionEnabled whether the request will use the beta endpoint, so compaction replay blocks may be emitted
 * @param dropEmptyThinking whether to drop signed thinking blocks with empty text, which gateways stripping the text produce
 * @returns Object containing transformed messages and optional system message
 */
export function transformToAnthropicParams(
    messages: readonly LanguageModelMessage[],
    addCacheControl: boolean = true,
    compactionEnabled: boolean = false,
    dropEmptyThinking: boolean = false
): { messages: MessageParam[]; systemMessage?: Anthropic.Messages.TextBlockParam[] } {
    // Extract the system message (if any), as it is a separate parameter in the Anthropic API.
    const systemMessageObj = messages.find(message => message.actor === 'system');
    const systemMessageText = systemMessageObj && LanguageModelMessage.isTextMessage(systemMessageObj) && systemMessageObj.text || undefined;
    const systemMessage: Anthropic.Messages.TextBlockParam[] | undefined =
        systemMessageText ? [{ type: 'text', text: systemMessageText, cache_control: addCacheControl ? { type: 'ephemeral' } : undefined }] : undefined;

    const convertedMessages = groupParallelToolCalls(messages)
        .filter(message => message.actor !== 'system')
        // The deferred-tool search is surfaced to the UI (see stream handling) but is executed by Anthropic
        // internally; it must not be echoed back as history, so drop it before replay.
        .filter(message => !(LanguageModelMessage.isServerToolUseMessage(message) && message.name === ANTHROPIC_TOOL_SEARCH))
        .map(message => ({
            role: toAnthropicRole(message),
            content: createMessageContent(message, compactionEnabled, dropEmptyThinking)
        }))
        // Drop messages whose content converted to empty (e.g. a skipped compaction message), so no empty turns are sent.
        .filter(message => !Array.isArray(message.content) || message.content.length > 0);

    return {
        messages: mergeConsecutiveSameRoleMessages(convertedMessages),
        systemMessage,
    };
}

/**
 * The chat history stores each tool call as a `tool_use` / `tool_result` pair, so parallel tool calls come back
 * interleaved, whereas the tool loop sent them as one assistant message with all `tool_use` blocks followed by one
 * user message with all `tool_result` blocks. Restores that original order, as thinking blocks are bound to the exact
 * conversation that preceded them and the API rejects them once an earlier turn changed.
 *
 * Tool calls are grouped by the id of the API response that requested them, so that two rounds without a thinking or
 * text block in between stay separate. Tool calls without that id, e.g. from sessions saved before it was recorded,
 * keep their stored order.
 */
export function groupParallelToolCalls(messages: readonly LanguageModelMessage[]): LanguageModelMessage[] {
    const result: LanguageModelMessage[] = [];
    let index = 0;
    while (index < messages.length) {
        const toolUses: LanguageModelMessage[] = [];
        const toolResults: LanguageModelMessage[] = [];
        while (isToolCallPair(messages[index], messages[index + 1]) && (toolUses.length === 0 || isSameRound(toolUses[0], messages[index]))) {
            // A tool call without a response id never starts a group, so it is replayed in its stored order.
            toolUses.push(messages[index]);
            toolResults.push(messages[index + 1]);
            index += 2;
        }
        if (toolUses.length > 0) {
            result.push(...toolUses, ...toolResults);
        } else {
            result.push(messages[index]);
            index++;
        }
    }
    return result;
}

function isSameRound(first: LanguageModelMessage, next: LanguageModelMessage): boolean {
    const roundOf = (message: LanguageModelMessage): string | undefined =>
        LanguageModelMessage.isToolUseMessage(message) ? message.data?.[ANTHROPIC_MESSAGE_ID_DATA_KEY] : undefined;
    const firstRound = roundOf(first);
    const nextRound = roundOf(next);
    return firstRound !== undefined && firstRound === nextRound;
}

function isToolCallPair(toolUse: LanguageModelMessage | undefined, toolResult: LanguageModelMessage | undefined): boolean {
    return !!toolUse && !!toolResult
        && LanguageModelMessage.isToolUseMessage(toolUse)
        && LanguageModelMessage.isToolResultMessage(toolResult)
        && toolResult.tool_use_id === toolUse.id;
}

export function mergeConsecutiveSameRoleMessages(messages: MessageParam[]): MessageParam[] {
    const result: MessageParam[] = [];
    for (const message of messages) {
        const previous = result[result.length - 1];
        // tool results are user messages and not tool messages and thus should be merged:
        // assistant(tool_use_1 + tool_use_2)
        // user(tool_result_1 + tool_result_2)
        if (previous?.role === message.role && (message.role === 'user' || message.role === 'assistant')) {
            const previousContent = Array.isArray(previous.content)
                ? previous.content
                : [{ type: 'text', text: previous.content } as Anthropic.Messages.TextBlockParam];
            const nextContent = Array.isArray(message.content)
                ? message.content
                : [{ type: 'text', text: message.content } as Anthropic.Messages.TextBlockParam];
            result[result.length - 1] = {
                ...previous,
                role: message.role,
                content: [...previousContent, ...nextContent]
            };
        } else {
            result.push(message);
        }
    }
    return result;
}

/**
 * If possible adds a cache control to the last message in the conversation.
 * This is used to enable incremental caching of the conversation.
 * @param messages The messages to process
 * @returns A new messages array with the last message adapted to include cache control. If no cache control can be added, the original messages are returned.
 * In any case, the original messages are not modified
 */
export function addCacheControlToLastMessage(messages: Anthropic.Messages.MessageParam[]): Anthropic.Messages.MessageParam[] {
    const clonedMessages = [...messages];
    const latestMessage = clonedMessages.pop();
    if (latestMessage) {
        if (typeof latestMessage.content === 'string') {
            // Wrap the string content into a content block with cache control
            const cachedContent: NonThinkingParam = {
                type: 'text',
                text: latestMessage.content,
                cache_control: { type: 'ephemeral' }
            };
            return [...clonedMessages, { ...latestMessage, content: [cachedContent] }];
        } else if (Array.isArray(latestMessage.content)) {
            // Update the last non-thinking content block to include cache control
            const updatedContent = [...latestMessage.content];
            for (let i = updatedContent.length - 1; i >= 0; i--) {
                if (isNonThinkingParam(updatedContent[i])) {
                    updatedContent[i] = {
                        ...updatedContent[i],
                        cache_control: { type: 'ephemeral' }
                    } as NonThinkingParam;
                    return [...clonedMessages, { ...latestMessage, content: updatedContent }];
                }
            }
        }
    }
    return messages;
}

export const AnthropicModelIdentifier = Symbol('AnthropicModelIdentifier');

/**
 * Converts Theia message actor to Anthropic role
 * @param message The message to convert
 * @returns Anthropic role ('user' or 'assistant')
 */
function toAnthropicRole(message: LanguageModelMessage): 'user' | 'assistant' {
    switch (message.actor) {
        case 'ai':
            return 'assistant';
        default:
            return 'user';
    }
}

function formatToolCallResult(result: ToolCallResult): ToolResultBlockParam['content'] {
    if (isToolCallContent(result)) {
        const text = formatToolCallContentForModel(result);
        return [
            // Anthropic rejects empty text blocks.
            ...(text ? [{ type: 'text' as const, text }] : []),
            ...getToolCallImageResults(result).map<ImageBlockParam>(image => ({
                type: 'image',
                source: { type: 'base64', data: image.base64data, media_type: mimeTypeToMediaType(image.mimeType) }
            }))
        ];
    }

    if (isArray(result)) {
        return result.map(r => ({ type: 'text', text: r as string }));
    }

    if (typeof result === 'object') {
        return JSON.stringify(result);
    }

    return result;
}

export interface AnthropicModelParams {
    id: string;
    model: string;
    status: LanguageModelStatus;
    enableStreaming: boolean;
    useCaching: boolean;
    apiKey: () => string | undefined;
    url: string | undefined;
    maxTokens?: number;
    maxRetries?: number;
    /** The proxy, e.g. from the `http.proxy` preference. Without it, the proxy of the environment variables is used. */
    proxy?: string;
    /** Hosts that bypass the proxy, e.g. from the `http.noProxy` preference. */
    noProxy?: string[];
    reasoningSupport?: ReasoningSupport;
    reasoningApi?: ReasoningApi;
    maxInputTokens?: number;
    serverTools?: ServerToolDescriptor[];
    serverSideCompactionSupport?: boolean;
    serverSideCompactionEnabledByDefault?: boolean;
    serverSideCompactionTokenThresholdByDefault?: number;
    headers?: Record<string, string>;
    released?: number;
}

export const AnthropicModelParams = Symbol('AnthropicModelParams');

export const AnthropicLanguageModelFactory = Symbol('AnthropicLanguageModelFactory');
export type AnthropicLanguageModelFactory = (params: AnthropicModelParams) => AnthropicModel;

/**
 * Builds a finished server tool call stream part from a provider result block. The raw block is stored on
 * `data` for faithful replay, while `result` holds a compact, human-readable summary for rendering (the raw
 * fetched document / search payload would otherwise render as an unreadable JSON blob).
 */
function buildServerToolResultPart(
    serverToolCalls: readonly ToolCallback[],
    toolUseId: string,
    nativeName: string,
    result: ToolCallContent,
    rawContent: unknown
): ServerToolCallResponsePart {
    const matching = serverToolCalls.find(call => call.id === toolUseId);
    return {
        server_tool_calls: [{
            id: toolUseId,
            name: matching?.name ?? nativeName,
            arguments: matching?.args,
            finished: true,
            result,
            data: { [ANTHROPIC_RESULT_BLOCK_DATA_KEY]: JSON.stringify(rawContent) }
        }]
    };
}

/** Options for {@link createAnthropicClient}. */
export interface AnthropicClientOptions {
    /** The key to authenticate with. A custom endpoint may need none. */
    readonly apiKey: string | undefined;
    /** Base URL of a custom endpoint; the SDK's own default is used without one. */
    readonly baseURL?: string;
    readonly proxyUrl?: string;
    /** Hosts that bypass the proxy. */
    readonly noProxy?: string[];
    /** Additional HTTP headers sent with every request, e.g. headers required by a gateway in front of the API. */
    readonly headers?: Record<string, string>;
}

/**
 * The single place an Anthropic SDK client is built, so that a chat request, a model lookup and the
 * model discovery all reach the provider the same way: through the configured proxy, and with a key
 * the SDK accepts.
 */
export function createAnthropicClient(options: AnthropicClientOptions): Anthropic {
    return new Anthropic({
        // The SDK refuses to be constructed without a key, so an endpoint that needs none still gets one.
        apiKey: options.apiKey ?? 'no-key',
        baseURL: options.baseURL,
        fetch: createProxyFetch(options.proxyUrl, { noProxy: options.noProxy }),
        defaultHeaders: options.headers
    });
}

/**
 * Implements the Anthropic language model integration for Theia. Reasoning-level
 * translation lives in {@link anthropicReasoningFor}.
 */
@injectable()
export class AnthropicModel implements LanguageModel {

    id: string;
    model: string;
    status: LanguageModelStatus;
    enableStreaming: boolean;
    useCaching: boolean;
    apiKey: () => string | undefined;
    url: string | undefined;
    maxTokens: number;
    maxRetries: number;
    proxy?: string;
    noProxy?: string[];
    reasoningSupport?: ReasoningSupport;
    reasoningApi?: ReasoningApi;
    maxInputTokens?: number;
    serverTools?: ServerToolDescriptor[];
    serverSideCompactionSupport: boolean;
    serverSideCompactionEnabledByDefault: boolean;
    serverSideCompactionTokenThresholdByDefault?: number;
    headers?: Record<string, string>;
    released?: number;

    /** Provider identifier, used to key per-provider settings (e.g. server tool selections) and the capabilities UI. */
    readonly vendor = 'anthropic';

    @inject(AnthropicModelParams)
    protected readonly params: AnthropicModelParams;

    @inject(ToolCallExecutor)
    protected readonly toolCallExecutor: ToolCallExecutor;

    @inject(ILogger) @named('ai-anthropic:AnthropicModel')
    protected readonly logger: ILogger;

    @postConstruct()
    protected init(): void {
        const params = this.params;
        this.id = params.id;
        this.model = params.model;
        this.status = params.status;
        this.enableStreaming = params.enableStreaming;
        this.useCaching = params.useCaching;
        this.apiKey = params.apiKey;
        this.url = params.url;
        this.maxTokens = params.maxTokens ?? DEFAULT_MAX_TOKENS;
        this.maxRetries = params.maxRetries ?? 3;
        this.proxy = params.proxy;
        this.noProxy = params.noProxy;
        this.reasoningSupport = params.reasoningSupport;
        this.reasoningApi = params.reasoningApi;
        this.maxInputTokens = params.maxInputTokens;
        this.serverTools = params.serverTools;
        this.serverSideCompactionSupport = params.serverSideCompactionSupport ?? false;
        this.serverSideCompactionEnabledByDefault = params.serverSideCompactionEnabledByDefault ?? false;
        this.serverSideCompactionTokenThresholdByDefault = params.serverSideCompactionTokenThresholdByDefault;
        this.headers = params.headers;
        this.released = params.released;
    }

    protected getSettings(request: LanguageModelRequest): Readonly<Record<string, unknown>> {
        const level = request.reasoning && this.reasoningSupport
            ? ReasoningSupport.clampLevel(this.reasoningSupport, request.reasoning.level)
            : undefined;
        return {
            ...request.settings,
            ...anthropicReasoningFor(level, this.reasoningApi)
        };
    }

    /** Resolves whether this request will route through the Anthropic Beta Messages API for server-side compaction. */
    protected useServerSideCompaction(request: LanguageModelRequest): boolean {
        return resolveServerSideCompaction(this.serverSideCompactionSupport, this.serverSideCompactionEnabledByDefault, request.compaction);
    }

    /**
     * Augments the base message-create params with the beta flag and context-management edit when server-side compaction
     * is enabled for the given request. When disabled, the params are returned unchanged so the default (stable) path is byte-for-byte identical.
     */
    protected applyCompactionParams<T extends Anthropic.MessageCreateParams>(params: T, request: LanguageModelRequest): T {
        if (!this.useServerSideCompaction(request)) {
            return params;
        }
        const betaParams = params as T & Anthropic.Beta.Messages.MessageCreateParams;
        const tokenThreshold = resolveCompactionTokenThreshold(this.serverSideCompactionTokenThresholdByDefault, request.compaction);
        betaParams.betas = ['compact-2026-01-12'];
        betaParams.context_management = {
            edits: [{
                type: 'compact_20260112',
                ...(tokenThreshold !== undefined && { trigger: { type: 'input_tokens', value: tokenThreshold } })
            }]
        };
        return betaParams;
    }

    /**
     * Lets the API drop replayed thinking blocks that no longer match the content before them, instead of rejecting the request.
     * The model then continues without that reasoning. Only used to retry a request that was rejected for that reason.
     */
    protected applyDropMismatchedThinking<T extends Anthropic.MessageCreateParams>(params: T): T {
        const betaParams = params as T & { betas?: string[] };
        betaParams.thinking = {
            ...params.thinking,
            block_binding: { prefix_mismatch_behavior: 'drop_block' }
        } as unknown as Anthropic.ThinkingConfigParam;
        betaParams.betas = [...(betaParams.betas ?? []), THINKING_BINDING_CONTROLS_BETA];
        return betaParams;
    }

    /** Whether the streaming request is retried once without the thinking blocks that no longer match, after this error. */
    protected willRetryWithoutMismatchedThinking(error: unknown, dropMismatchedThinking: boolean): boolean {
        return !dropMismatchedThinking && isThinkingPrefixMismatch(error);
    }

    async request(request: UserRequest, cancellationToken?: CancellationToken): Promise<LanguageModelResponse> {
        if (!request.messages?.length) {
            throw new Error('Request must contain at least one message');
        }

        const anthropic = this.initializeAnthropic();

        try {
            if (this.enableStreaming) {
                return this.handleStreamingRequest(anthropic, request, cancellationToken);
            }
            return this.handleNonStreamingRequest(anthropic, request);
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
            throw new Error(`Anthropic API request failed: ${errorMessage}`);
        }
    }

    protected async handleStreamingRequest(
        anthropic: Anthropic,
        request: UserRequest,
        cancellationToken?: CancellationToken,
        toolMessages?: readonly Anthropic.Messages.MessageParam[],
        dropMismatchedThinking = false
    ): Promise<LanguageModelStreamResponse> {
        const settings = this.getSettings(request);
        const useCompaction = this.useServerSideCompaction(request);
        const { messages, systemMessage } = transformToAnthropicParams(request.messages, this.useCaching, useCompaction, this.isCustomEndpoint(anthropic));
        // With thinking on, the API drops the blocks that no longer match (see applyDropMismatchedThinking). Without a thinking setting to carry
        // that option, e.g. when a model thinks by default, the thinking blocks of earlier turns are left out instead. The thinking of the
        // current turn's tool loop (toolMessages) was created after that and stays.
        const canDropMismatchedThinking = canBindThinkingBlocks(settings.thinking);
        const historyMessages = dropMismatchedThinking && !canDropMismatchedThinking ? removeThinking(messages) : messages;

        let anthropicMessages = [...historyMessages, ...(toolMessages ?? [])];

        if (this.useCaching && anthropicMessages.length) {
            anthropicMessages = addCacheControlToLastMessage(anthropicMessages);
        }

        const tools = this.createTools(request);
        if (request.deferredToolIds?.length && tools) {
            this.logger.debug('Anthropic: converted tools for deferred loading:', tools.map(tool => ({
                name: 'name' in tool ? tool.name : undefined,
                type: 'type' in tool ? tool.type : 'custom',
                defer_loading: 'defer_loading' in tool ? tool.defer_loading : undefined
            })));
        }
        let params: Anthropic.MessageCreateParams = this.applyCompactionParams({
            max_tokens: this.maxTokens,
            messages: anthropicMessages,
            tools,
            tool_choice: tools ? { type: 'auto' } : undefined,
            model: this.model,
            ...(systemMessage && { system: systemMessage }),
            ...settings
        }, request);
        if (dropMismatchedThinking && canDropMismatchedThinking) {
            params = this.applyDropMismatchedThinking(params);
        }
        const useBeta = useCompaction || (dropMismatchedThinking && canDropMismatchedThinking);
        // The beta message params are a structural superset of the stable ones for the content we build, so the cast at the beta call boundary is safe.
        // The beta stream is likewise structurally compatible with the stable MessageStream: we narrow compaction events via explicit casts in the
        // loop below, and casting the stream here keeps the iterator and lifecycle handling identical on both paths.
        const stream = useBeta
            ? anthropic.beta.messages.stream(params as unknown as Anthropic.Beta.Messages.MessageCreateParamsStreaming,
                { maxRetries: this.maxRetries }) as unknown as ReturnType<Anthropic['messages']['stream']>
            : anthropic.messages.stream(params, { maxRetries: this.maxRetries });

        cancellationToken?.onCancellationRequested(() => {
            stream.abort();
        });
        const that = this;

        const asyncIterator = {
            async *[Symbol.asyncIterator](): AsyncIterator<LanguageModelStreamResponsePart> {

                const toolCalls: ToolCallback[] = [];
                let toolCall: ToolCallback | undefined;
                // Server tools are executed by Anthropic; we surface their invocations/results but do not call any client handler.
                const serverToolCalls: ToolCallback[] = [];
                let serverToolCall: ToolCallback | undefined;
                const currentMessages: Message[] = [];
                let currentMessage: Message | undefined = undefined;
                let currentOutputTokens: number = 0;
                let usageYielded = false;
                // Accumulator for a streamed compaction block (beta path only): content + opaque encrypted_content across start + deltas.
                let compaction: { index: number; content: string | null; encrypted_content: string | null } | undefined;
                let retryWithoutMismatchedThinking = false;

                try {
                    for await (const event of stream) {
                        if (event.type === 'content_block_start') {
                            const contentBlock = event.content_block;

                            if (contentBlock.type === 'thinking') {
                                yield { thought: contentBlock.thinking, signature: contentBlock.signature ?? '' };
                            }
                            if (contentBlock.type === 'text') {
                                yield { content: contentBlock.text };
                            }
                            // Compaction blocks only occur on the beta path; guard via type narrowing.
                            if (contentBlock.type === 'compaction') {
                                const block = contentBlock as Anthropic.Beta.Messages.BetaCompactionBlock;
                                compaction = { index: event.index, content: block.content, encrypted_content: block.encrypted_content };
                            }
                            if (contentBlock.type === 'tool_use') {
                                toolCall = { name: contentBlock.name!, args: '', id: contentBlock.id!, index: event.index };
                                yield {
                                    tool_calls: [{
                                        finished: false, id: toolCall.id, function: { name: toolCall.name, arguments: toolCall.args },
                                        data: currentMessage ? { [ANTHROPIC_MESSAGE_ID_DATA_KEY]: currentMessage.id } : undefined
                                    }]
                                };
                            }
                            if (contentBlock.type === 'server_tool_use') {
                                // The deferred-tool search invocation also arrives as `server_tool_use` (native name
                                // `tool_search_tool_bm25`); surface it under a stable, user-facing name so the UI shows the
                                // search running. Anthropic executes it on its own infrastructure, like other server tools.
                                const name = contentBlock.name === ANTHROPIC_TOOL_SEARCH_NATIVE ? ANTHROPIC_TOOL_SEARCH : contentBlock.name;
                                serverToolCall = { name, args: '', id: contentBlock.id, index: event.index };
                                yield { server_tool_calls: [{ id: serverToolCall.id, name: serverToolCall.name, arguments: '', finished: false }] };
                            }
                            if (contentBlock.type === 'web_fetch_tool_result') {
                                // Result blocks are delivered complete (not streamed). Surface them as a finished server tool call.
                                const fetchContent = contentBlock.content;
                                const result: ToolCallContent = fetchContent.type === 'web_fetch_result'
                                    ? { content: [{ type: 'text', text: `Fetched ${fetchContent.url}${fetchContent.content.title ? ` — ${fetchContent.content.title}` : ''}` }] }
                                    : createToolCallError(`Web fetch failed: ${fetchContent.error_code}`);
                                yield buildServerToolResultPart(serverToolCalls, contentBlock.tool_use_id, ANTHROPIC_WEB_FETCH, result, fetchContent);
                            }
                            if (contentBlock.type === 'web_search_tool_result') {
                                const searchContent = contentBlock.content;
                                let result: ToolCallContent;
                                if (Array.isArray(searchContent)) {
                                    const lines = searchContent.map(entry => [entry.title, entry.url].filter(Boolean).join(' — ')).filter(line => line.length > 0);
                                    result = { content: [{ type: 'text', text: lines.length > 0 ? lines.join('\n') : 'No search results.' }] };
                                } else {
                                    result = createToolCallError(`Web search failed: ${searchContent.error_code}`);
                                }
                                yield buildServerToolResultPart(serverToolCalls, contentBlock.tool_use_id, ANTHROPIC_WEB_SEARCH, result, searchContent);
                            }
                            if (contentBlock.type === 'tool_search_tool_result') {
                                // Result blocks are delivered complete (not streamed). Finish the search server tool call so
                                // the UI replaces the spinner with a summary.
                                const searchContent = contentBlock.content;
                                let result: ToolCallContent;
                                if (searchContent.type === 'tool_search_tool_search_result') {
                                    const found = searchContent.tool_references.length;
                                    const text = found === 1
                                        ? nls.localize('theia/ai/anthropic/toolSearch/foundOne', 'Found 1 tool.')
                                        : nls.localize('theia/ai/anthropic/toolSearch/found', 'Found {0} tools.', found);
                                    result = { content: [{ type: 'text', text }] };
                                } else {
                                    result = createToolCallError(nls.localize('theia/ai/anthropic/toolSearch/failed', 'Tool search failed: {0}', searchContent.error_code));
                                }
                                yield buildServerToolResultPart(serverToolCalls, contentBlock.tool_use_id, ANTHROPIC_TOOL_SEARCH, result, searchContent);
                            }
                        } else if (event.type === 'content_block_delta') {
                            const delta = event.delta;
                            if (delta.type === 'thinking_delta') {
                                yield { thought: delta.thinking, signature: '' };
                            }
                            if (delta.type === 'signature_delta') {
                                yield { thought: '', signature: delta.signature };
                            }
                            if (delta.type === 'text_delta') {
                                yield { content: delta.text };
                            }
                            if (compaction && delta.type === 'compaction_delta') {
                                const compactionDelta = delta as Anthropic.Beta.Messages.BetaCompactionContentBlockDelta;
                                compaction.content = compactionDelta.content;
                                compaction.encrypted_content = compactionDelta.encrypted_content;
                            }
                            if (toolCall && delta.type === 'input_json_delta') {
                                toolCall.args += delta.partial_json;
                                yield { tool_calls: [{ function: { arguments: delta.partial_json } }] };
                            }
                            if (serverToolCall && delta.type === 'input_json_delta') {
                                serverToolCall.args += delta.partial_json;
                                yield { server_tool_calls: [{ id: serverToolCall.id, name: serverToolCall.name, arguments: serverToolCall.args, finished: false }] };
                            }
                        } else if (event.type === 'content_block_stop') {
                            if (toolCall && toolCall.index === event.index) {
                                toolCalls.push(toolCall);
                                toolCall = undefined;
                            }
                            if (serverToolCall && serverToolCall.index === event.index) {
                                serverToolCalls.push(serverToolCall);
                                serverToolCall = undefined;
                            }
                            if (compaction && compaction.index === event.index) {
                                const data = { content: compaction.content, encrypted_content: compaction.encrypted_content };
                                yield { compaction: { provider: 'anthropic', data, summary: compaction.content ?? undefined } };
                                compaction = undefined;
                            }
                        } else if (event.type === 'message_delta') {
                            currentOutputTokens = event.usage.output_tokens;
                            if (event.delta.stop_reason === 'max_tokens') {
                                if (toolCall) {
                                    yield { tool_calls: [{ finished: true, id: toolCall.id }] };
                                }
                                throw new Error(`The response was stopped because it exceeded the max token limit of ${event.usage.output_tokens}.`);
                            }
                        } else if (event.type === 'message_start') {
                            currentMessages.push(event.message);
                            currentMessage = event.message;
                            currentOutputTokens = 0;
                            const inputTransformations = (event.message as { input_transformations?: unknown[] }).input_transformations;
                            if (inputTransformations?.length) {
                                that.logger.info('Anthropic: the API changed the request input:', inputTransformations);
                            }
                        } else if (event.type === 'message_stop') {
                            if (currentMessage) {
                                usageYielded = true;
                                yield {
                                    input_tokens: currentMessage.usage.input_tokens,
                                    output_tokens: currentOutputTokens,
                                    cache_creation_input_tokens: currentMessage.usage.cache_creation_input_tokens || undefined,
                                    cache_read_input_tokens: currentMessage.usage.cache_read_input_tokens || undefined,
                                };
                            }
                        }
                    }
                } catch (error) {
                    // Replayed thinking blocks are bound to the exact content before them. If that changed, retry once and let the API
                    // drop the affected blocks, so that the chat can continue. Only possible as long as nothing was streamed yet.
                    if (!currentMessage && that.willRetryWithoutMismatchedThinking(error, dropMismatchedThinking)) {
                        that.logger.warn('Anthropic: retrying without the thinking blocks that no longer match the conversation:', (error as Error).message);
                        retryWithoutMismatchedThinking = true;
                    } else {
                        throw error;
                    }
                } finally {
                    // Yield partial usage data when stream is aborted before message_stop
                    if (!usageYielded && currentMessage) {
                        yield {
                            input_tokens: currentMessage.usage.input_tokens,
                            output_tokens: currentOutputTokens,
                            cache_creation_input_tokens: currentMessage.usage.cache_creation_input_tokens || undefined,
                            cache_read_input_tokens: currentMessage.usage.cache_read_input_tokens || undefined,
                        };
                    }
                }
                if (retryWithoutMismatchedThinking) {
                    const retry = await that.handleStreamingRequest(anthropic, request, cancellationToken, toolMessages, true);
                    for await (const retryEvent of retry.stream) {
                        yield retryEvent;
                    }
                    return;
                }
                if (toolCalls.length > 0) {
                    const toolResult = await that.toolCallExecutor.executeToolCalls(
                        toolCalls.map(tc => ({ id: tc.id, name: tc.name, arguments: tc.args.length === 0 ? '{}' : tc.args })),
                        request.tools,
                        { cancellationToken }
                    );

                    const calls = toolResult.map(tr => ({ finished: true, id: tr.id, result: tr.result, function: { name: tr.name, arguments: tr.arguments } }));
                    yield { tool_calls: calls };

                    const toolResponseMessage: Anthropic.Messages.MessageParam = {
                        role: 'user',
                        content: toolResult.map(call => ({
                            type: 'tool_result',
                            tool_use_id: call.id!,
                            content: formatToolCallResult(call.result)
                        }))
                    };
                    const result = await that.handleStreamingRequest(
                        anthropic,
                        request,
                        cancellationToken,
                        [
                            ...(toolMessages ?? []),
                            ...currentMessages.map(m => ({ role: m.role, content: dropUnreplayableThinking(m.content, that.isCustomEndpoint(anthropic)) }))
                                .filter(m => m.content.length > 0),
                            toolResponseMessage
                        ],
                        dropMismatchedThinking
                    );
                    for await (const nestedEvent of result.stream) {
                        yield nestedEvent;
                    }
                }
            },
        };

        stream.on('error', (error: Error) => {
            // A mismatch that is retried below is logged as a warning there.
            if (!this.willRetryWithoutMismatchedThinking(error, dropMismatchedThinking)) {
                this.logger.error('Error in Anthropic streaming:', error);
            }
        });

        return { stream: asyncIterator };
    }

    protected createTools(request: LanguageModelRequest): Anthropic.Messages.ToolUnion[] | undefined {
        const deferred = new Set(request.deferredToolIds ?? []);
        const tools: Anthropic.Messages.ToolUnion[] = (request.tools ?? []).map(tool => ({
            name: tool.name,
            description: tool.description,
            input_schema: { ...tool.parameters, type: 'object' },
            defer_loading: deferred.has(tool.id) ? true : undefined
        } as Anthropic.Messages.Tool));
        if (deferred.size > 0) {
            tools.push({
                type: ANTHROPIC_TOOL_SEARCH_NATIVE,
                name: ANTHROPIC_TOOL_SEARCH_NATIVE
            });
        }
        // Cache the client tools as before; server tools are appended afterwards.
        if (this.useCaching && tools.length) {
            tools[tools.length - 1].cache_control = { type: 'ephemeral' };
        }
        tools.push(...this.createServerTools(request));
        return tools.length > 0 ? tools : undefined;
    }

    /** Translates the enabled server tool ids on the request into native Anthropic server tool params. */
    protected createServerTools(request: LanguageModelRequest): Anthropic.Messages.ToolUnion[] {
        const enabled = request.serverTools ?? [];
        const serverTools: Anthropic.Messages.ToolUnion[] = [];
        if (enabled.includes(ANTHROPIC_WEB_FETCH)) {
            serverTools.push({ type: 'web_fetch_20250910', name: 'web_fetch' });
        }
        if (enabled.includes(ANTHROPIC_WEB_SEARCH)) {
            serverTools.push({ type: 'web_search_20250305', name: 'web_search' });
        }
        return serverTools;
    }

    protected async handleNonStreamingRequest(
        anthropic: Anthropic,
        request: UserRequest
    ): Promise<LanguageModelTextResponse> {
        const settings = this.getSettings(request);
        const useCompaction = this.useServerSideCompaction(request);
        const { messages, systemMessage } = transformToAnthropicParams(request.messages, true, useCompaction, this.isCustomEndpoint(anthropic));

        const params: Anthropic.MessageCreateParams = this.applyCompactionParams({
            max_tokens: this.maxTokens,
            messages,
            model: this.model,
            ...(systemMessage && { system: systemMessage }),
            ...settings,
        }, request);

        try {
            // The beta message params are a structural superset of the stable ones, so the cast at the beta call boundary is safe.
            const response = useCompaction
                ? await anthropic.beta.messages.create(params as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming)
                : await anthropic.messages.create(params);
            const usage = response.usage ? {
                input_tokens: response.usage.input_tokens,
                output_tokens: response.usage.output_tokens,
                cache_creation_input_tokens: response.usage.cache_creation_input_tokens || undefined,
                cache_read_input_tokens: response.usage.cache_read_input_tokens || undefined,
            } : undefined;

            // Thinking and other non-text blocks precede the answer, so collect every text block rather than reading content[0].
            const text = response.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
            return { text, usage };
        } catch (error) {
            throw new Error(`Failed to get response from Anthropic API: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }

    protected initializeAnthropic(): Anthropic {
        const apiKey = this.apiKey();
        if (!apiKey && !(this.url)) {
            throw new Error('Please provide ANTHROPIC_API_KEY in preferences or via environment variable');
        }

        return createAnthropicClient({ apiKey, baseURL: this.url, proxyUrl: this.proxy, noProxy: this.noProxy, headers: this.headers });
    }

    /**
     * Whether requests go to a custom (API-compatible) endpoint rather than the official Anthropic API.
     * Such gateways may strip thinking text while forwarding signatures, so empty thinking blocks are dropped on replay.
     * Checks the client's resolved base URL, which also reflects the `ANTHROPIC_BASE_URL` environment variable.
     */
    protected isCustomEndpoint(anthropic: Anthropic): boolean {
        try {
            return new URL(anthropic.baseURL).origin !== ANTHROPIC_API_ORIGIN;
        } catch {
            return true;
        }
    }
}
