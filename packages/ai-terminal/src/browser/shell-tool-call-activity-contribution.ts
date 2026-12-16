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
    ChatToolCallActivityContext,
    ChatToolCallActivityContribution,
    ChatToolCallActivityDescription
} from '@theia/ai-chat/lib/common/chat-session-activity';
import { injectable } from '@theia/core/shared/inversify';
import { SHELL_EXECUTION_FUNCTION_ID } from '../common/shell-execution-server.js';
import { PREDEFINED_SHELL_TOOL_PROVIDER } from './predefined-shell-tool.js';

/**
 * Describes the calls of the shell execution tool and of predefined shell tools as shell activities.
 *
 * A call of the shell execution tool is labeled with the description the model wrote for it, falling back to the first
 * line of the command, see {@link ChatToolCallActivityDescription.shellCommand}.
 */
@injectable()
export class ShellToolCallActivityContribution implements ChatToolCallActivityContribution {

    describe(context: ChatToolCallActivityContext): ChatToolCallActivityDescription | undefined {
        if (context.name === SHELL_EXECUTION_FUNCTION_ID) {
            return this.describeShellExecution(context);
        }
        if (context.toolRequest?.providerName === PREDEFINED_SHELL_TOOL_PROVIDER) {
            return this.describePredefinedShellTool(context);
        }
        return undefined;
    }

    protected describeShellExecution(context: ChatToolCallActivityContext): ChatToolCallActivityDescription {
        return ChatToolCallActivityDescription.shellCommand(context.arguments, 'command', 'description');
    }

    protected describePredefinedShellTool(context: ChatToolCallActivityContext): ChatToolCallActivityDescription {
        return ChatToolCallActivityDescription.withNameAndArguments('shell', context);
    }
}
