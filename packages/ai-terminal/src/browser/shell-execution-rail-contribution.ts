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
import { ChatConversationRailContribution, ChatConversationRailMarkerKind } from '@theia/ai-chat-ui/lib/browser/chat-tree-view/chat-conversation-rail-service';
import { injectable } from '@theia/core/shared/inversify';
import { ShellExecutionToolResult } from '../common/shell-execution-server.js';

/**
 * Marks a shell command that failed as an error on the conversation rail of the chat view.
 * The result of a shell execution reports a failure in its own format, which the rail does not know.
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
}
