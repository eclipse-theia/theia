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

import { ChatResponseContent, ToolCallChatResponseContent } from '@theia/ai-chat';
import {
    ChatConversationRailContribution, ChatConversationRailMarkerKind, ChatConversationRailPreview
} from '@theia/ai-chat-ui/lib/browser/chat-tree-view/chat-conversation-rail-service';
import { nls } from '@theia/core/lib/common/nls';
import { injectable } from '@theia/core/shared/inversify';
import { SHELL_EXECUTION_FUNCTION_ID, ShellExecutionToolResult } from '../common/shell-execution-server.js';

/**
 * Marks a shell command that failed as an error on the conversation rail of the chat view, and shows the command in its preview.
 * The arguments and the result of a shell execution have a format of their own, which the rail does not know.
 */
@injectable()
export class ShellExecutionRailContribution implements ChatConversationRailContribution {

    getContentKind(content: ChatResponseContent): ChatConversationRailMarkerKind | undefined {
        if (!ToolCallChatResponseContent.is(content) || !content.finished) {
            return undefined;
        }
        const result = ShellExecutionToolResult.fromToolCallResult(content.result);
        // A canceled command did not fail.
        return ShellExecutionToolResult.is(result) && !result.success ? 'error' : undefined;
    }

    getContentPreview(content: ChatResponseContent): Partial<ChatConversationRailPreview> | undefined {
        if (!ToolCallChatResponseContent.is(content)) {
            return undefined;
        }
        const result = content.finished ? ShellExecutionToolResult.fromToolCallResult(content.result) : undefined;
        const command = this.getCommand(content);
        // A tool call is one of a shell execution if its result says so. Until there is a result, its name does.
        if (!command || !(result || content.name === SHELL_EXECUTION_FUNCTION_ID)) {
            return undefined;
        }
        if (!ShellExecutionToolResult.is(result) || result.success) {
            return { title: command };
        }
        return {
            title: command,
            detail: result.exitCode !== undefined
                ? nls.localize('theia/ai-terminal/conversationOverviewExitCode', 'Exit code {0}', result.exitCode)
                : result.error
        };
    }

    /** The command of a shell execution, read from the arguments of its tool call. */
    protected getCommand(toolCall: ToolCallChatResponseContent): string | undefined {
        try {
            const command = JSON.parse(toolCall.arguments ?? '').command;
            return typeof command === 'string' ? command : undefined;
        } catch {
            // The arguments are incomplete while they are streamed.
            return undefined;
        }
    }
}
