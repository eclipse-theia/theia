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
import { CLAUDE_CHAT_AGENT_ID } from './claude-code-chat-agent.js';

/** Claude Code names the tools of MCP servers `mcp__<server>__<tool>`. */
const MCP_TOOL_NAME = /^mcp__(.+?)__(.+)$/;

const { findFiles, listFiles, shellCommand, updatePlan, webFetch, webSearch, withArgument, withPathArgument } = ChatToolCallActivityDescription;

/**
 * Describes the calls of Claude Code's own tools, e.g. `Bash`, `Edit` or `Grep`, as activities. Only calls in requests
 * handled by the Claude Code agent are described, as the tool names are generic.
 */
@injectable()
export class ClaudeCodeToolCallActivityContribution implements ChatToolCallActivityContribution {

    describe(context: ChatToolCallActivityContext): ChatToolCallActivityDescription | undefined {
        if (context.agentId !== CLAUDE_CHAT_AGENT_ID) {
            return undefined;
        }
        const args = context.arguments;
        switch (context.name) {
            case 'Bash':
                return shellCommand(args, 'command', 'description');
            case 'BashOutput':
                return { kind: 'shell', label: nls.localize('theia/ai/claude-code/activity/readShellOutput', 'Read the output of a shell command') };
            case 'Edit':
            case 'MultiEdit':
                return withPathArgument('editFile', args, 'file_path', fileName => nls.localizeByDefault('Edit {0}', fileName),
                    () => nls.localizeByDefault('Edit a file'));
            case 'Write':
                return withPathArgument('editFile', args, 'file_path', fileName => nls.localize('theia/ai/claude-code/activity/writeFile', 'Write {0}', fileName),
                    () => nls.localize('theia/ai/claude-code/activity/writeAFile', 'Write a file'));
            case 'NotebookEdit':
                return withPathArgument('editFile', args, 'notebook_path', fileName => nls.localizeByDefault('Edit {0}', fileName),
                    () => nls.localize('theia/ai/claude-code/activity/editANotebook', 'Edit a notebook'));
            case 'Read':
                return withPathArgument('readFile', args, 'file_path', fileName => nls.localizeByDefault('Read {0}', fileName),
                    () => nls.localizeByDefault('Read a file'));
            case 'Grep':
                return withArgument('search', args, 'pattern', pattern => nls.localizeByDefault('Search for {0}', pattern),
                    () => nls.localizeByDefault('Search files'));
            case 'Glob':
                return findFiles(extractJsonStringField(args, 'pattern'));
            case 'LS':
                return listFiles(extractJsonStringField(args, 'path'));
            case 'WebFetch':
                return webFetch(extractJsonStringField(args, 'url'));
            case 'WebSearch':
                return webSearch(extractJsonStringField(args, 'query'));
            case 'Task':
                return withArgument('delegate', args, 'description', task => nls.localize('theia/ai/claude-code/activity/runSubagent', 'Run subagent: {0}', task),
                    () => nls.localize('theia/ai/claude-code/activity/runASubagent', 'Run a subagent'));
            case 'TodoWrite':
                return updatePlan();
        }
        const mcpTool = MCP_TOOL_NAME.exec(context.name);
        if (mcpTool) {
            return { kind: 'mcp', label: ChatSessionActivity.shorten(`${mcpTool[1]}: ${mcpTool[2]}`) };
        }
        return undefined;
    }
}
