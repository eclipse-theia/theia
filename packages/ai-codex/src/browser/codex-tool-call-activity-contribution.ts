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
    ChatSessionActivity,
    ChatToolCallActivityContext,
    ChatToolCallActivityContribution,
    ChatToolCallActivityDescription
} from '@theia/ai-chat/lib/common/chat-session-activity';
import { extractJsonStringField } from '@theia/ai-chat/lib/common/toolcall-utils';
import { nls } from '@theia/core/lib/common/nls';
import { injectable } from '@theia/core/shared/inversify';
import { CODEX_CHAT_AGENT_ID } from './codex-chat-agent.js';

/**
 * Describes the items that Codex reports as tool calls, e.g. `command_execution` or `web_search`, as activities. Only
 * calls in requests handled by the Codex agent are described.
 *
 * The `todo_list` stays unfinished until the turn ends, so it is described as a background call that never counts as
 * the current activity. A `file_change` is only reported once it is done, so it is never the current activity either.
 */
@injectable()
export class CodexToolCallActivityContribution implements ChatToolCallActivityContribution {

    describe(context: ChatToolCallActivityContext): ChatToolCallActivityDescription | undefined {
        if (context.agentId !== CODEX_CHAT_AGENT_ID) {
            return undefined;
        }
        const args = context.arguments;
        switch (context.name) {
            case 'command_execution':
                return ChatToolCallActivityDescription.shellCommand(args, 'command');
            case 'mcp_tool_call': {
                const server = extractJsonStringField(args, 'server');
                const tool = extractJsonStringField(args, 'tool');
                return server && tool
                    ? { kind: 'mcp', label: ChatSessionActivity.shorten(`${server}: ${tool}`) }
                    : { kind: 'mcp', label: nls.localizeByDefault('Use an MCP tool') };
            }
            case 'web_search':
                return ChatToolCallActivityDescription.webSearch(extractJsonStringField(args, 'query'));
            case 'todo_list':
                return { ...ChatToolCallActivityDescription.updatePlan(), background: true };
        }
        return undefined;
    }
}
