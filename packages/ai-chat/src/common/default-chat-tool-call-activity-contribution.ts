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

import { AGENT_DELEGATION_FUNCTION_ID } from '@theia/ai-core/lib/common/tool-constants';
import { nls } from '@theia/core/lib/common/nls';
import { inject, injectable } from '@theia/core/shared/inversify';
import { ChatAgentService } from './chat-agent-service.js';
import {
    ChatSessionActivity,
    ChatToolCallActivityContext,
    ChatToolCallActivityContribution,
    ChatToolCallActivityDescription
} from './chat-session-activity.js';
import { LOOP_GUARD_CONTINUE_TOOL_ID } from './chat-tool-request-service.js';
import { condenseArguments, extractJsonStringField, mayBeCompleteJson } from './toolcall-utils.js';

/**
 * The prefix of the `providerName` of the tools of MCP servers, followed by the sanitized server name.
 * Must match `MCPFrontendServiceImpl.getToolIdPrefix` of `@theia/ai-mcp`, which this package does not depend on.
 */
const MCP_PROVIDER_PREFIX = 'mcp_';

/**
 * Describes the tool calls that the AI chat itself knows: delegations to other agents, the loop guard prompt,
 * tools of MCP servers and the server tools of language model providers.
 *
 * Its priority is below the default, so that other contributions can describe these tools differently, e.g. the tools of
 * a particular MCP server.
 */
@injectable()
export class DefaultChatToolCallActivityContribution implements ChatToolCallActivityContribution {

    readonly priority: number = -10;

    @inject(ChatAgentService)
    protected readonly chatAgentService: ChatAgentService;

    describe(context: ChatToolCallActivityContext): ChatToolCallActivityDescription | undefined {
        if (context.serverTool) {
            return this.describeServerTool(context);
        }
        if (context.name === AGENT_DELEGATION_FUNCTION_ID) {
            return this.describeDelegation(context);
        }
        if (context.name === LOOP_GUARD_CONTINUE_TOOL_ID) {
            return this.describeLoopGuard(context);
        }
        if (context.toolRequest?.providerName?.startsWith(MCP_PROVIDER_PREFIX)) {
            return this.describeMcpTool(context, context.toolRequest.providerName);
        }
        return undefined;
    }

    protected describeDelegation(context: ChatToolCallActivityContext): ChatToolCallActivityDescription {
        const agentId = extractJsonStringField(context.arguments, 'agentId');
        const prompt = extractJsonStringField(context.arguments, 'prompt');
        if (!agentId) {
            return { kind: 'delegate', label: nls.localize('theia/ai/chat/activity/delegateToAgent', 'Delegate to another agent'), detail: prompt };
        }
        const agentName = this.chatAgentService.getAgent(agentId)?.name ?? agentId;
        return { kind: 'delegate', label: nls.localize('theia/ai/chat/activity/delegateTo', 'Delegate to @{0}', agentName), detail: prompt };
    }

    protected describeLoopGuard(context: ChatToolCallActivityContext): ChatToolCallActivityDescription {
        const tool = extractJsonStringField(context.arguments, 'tool') ?? '';
        const lastError = extractJsonStringField(context.arguments, 'lastError');
        return {
            kind: 'tool',
            label: nls.localize('theia/ai/chat/activity/loopGuard', '{0} keeps failing. Continue?', tool),
            detail: lastError,
            waitsForUser: true
        };
    }

    /**
     * The tool id of an MCP tool is the `providerName` followed by `_` and the tool name. Both names may contain `_`,
     * so the server is taken from the provider name rather than by splitting the id.
     */
    protected describeMcpTool(context: ChatToolCallActivityContext, providerName: string): ChatToolCallActivityDescription {
        const server = providerName.substring(MCP_PROVIDER_PREFIX.length);
        const tool = context.name.startsWith(providerName + '_') ? context.name.substring(providerName.length + 1) : context.name;
        const args = condenseArguments(context.arguments);
        return {
            kind: 'mcp',
            label: ChatSessionActivity.shorten(`${server}: ${tool}`),
            detail: args ? `${server}: ${tool}(${args})` : undefined
        };
    }

    protected describeServerTool(context: ChatToolCallActivityContext): ChatToolCallActivityDescription | undefined {
        switch (context.name) {
            case 'web_search':
                return ChatToolCallActivityDescription.webSearch(this.getWebSearchQuery(context.arguments));
            case 'web_fetch':
                return ChatToolCallActivityDescription.webFetch(extractJsonStringField(context.arguments, 'url'));
            case 'tool_search':
                return { kind: 'search', label: nls.localize('theia/ai/chat/activity/searchTools', 'Search for tools') };
        }
        return undefined;
    }

    /**
     * Reads the `query` of a web search, or the first of its `queries`. The `queries` are only read once the arguments are
     * complete.
     */
    protected getWebSearchQuery(args: string): string | undefined {
        const value = extractJsonStringField(args, 'query');
        if (value || !args.trim() || !mayBeCompleteJson(args)) {
            return value;
        }
        try {
            const values: unknown = JSON.parse(args).queries;
            return Array.isArray(values) && typeof values[0] === 'string' ? values[0] : undefined;
        } catch {
            return undefined;
        }
    }
}
