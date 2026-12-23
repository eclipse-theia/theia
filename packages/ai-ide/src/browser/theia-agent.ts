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

import { AbstractStreamParsingChatAgent } from '@theia/ai-chat/lib/common/chat-agents';
import { ChatRequestModel, ChatSession, MutableChatModel, MutableChatRequestModel } from '@theia/ai-chat/lib/common';
import { AI_CHAT_HOME, ChatCommands } from '@theia/ai-chat-ui/lib/browser/chat-view-commands';
import { LanguageModelRequirement } from '@theia/ai-core/lib/common';
import { ILogger, nls } from '@theia/core';
import { MarkdownStringImpl } from '@theia/core/lib/common/markdown-rendering';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { TheiaAgentId } from '../common/agent-ids.js';
import { THEIA_SYSTEM_PROMPT_ID, theiaSystemPrompt } from './theia-prompt-template.js';

@injectable()
export class TheiaAgent extends AbstractStreamParsingChatAgent {
    @inject(ILogger) @named('ai-ide:TheiaAgent')
    protected override readonly logger: ILogger;

    readonly id = TheiaAgentId;
    readonly name = TheiaAgentId;
    override iconClass = 'codicon codicon-chat-sparkle';
    override tags: string[] = [...this.tags, 'Alpha'];
    override description = nls.localize('theia/ai/ide/theiaAgent/description',
        'A general-purpose editing agent that follows project instructions, loads relevant skills, and delegates to specialists when useful.');
    readonly languageModelRequirements: LanguageModelRequirement[] = [{ purpose: 'chat', identifier: 'default/code' }];
    protected readonly defaultLanguageModelPurpose = 'chat';
    override prompts = [{ id: THEIA_SYSTEM_PROMPT_ID, defaultVariant: theiaSystemPrompt }];
    protected override systemPromptId = THEIA_SYSTEM_PROMPT_ID;

    override async invoke(request: MutableChatRequestModel): Promise<void> {
        await super.invoke(request);
        await this.suggest(request);
    }

    async suggest(context: ChatSession | ChatRequestModel): Promise<void> {
        const model = ChatRequestModel.is(context) ? context.session : context.model;
        if (model instanceof MutableChatModel && !model.isEmpty()) {
            model.setSuggestions([new MarkdownStringImpl(nls.localize('theia/ai/ide/coderAgent/suggestion/startNewChat',
                'Keep chats short and focused. [Start a new chat]({0}) for a new task or [start a new chat with a summary of this one]({1}).',
                `command:${AI_CHAT_HOME.id}`, `command:${ChatCommands.AI_CHAT_NEW_WITH_TASK_CONTEXT.id}`))]);
        }
    }
}
