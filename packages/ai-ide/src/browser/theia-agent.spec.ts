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

import { ChatAgentLocation, ChatAgentServiceImpl, ChatRequestParserImpl } from '@theia/ai-chat/lib/common';
import {
    AGENTS_MD_PROMPT_FRAGMENT_ID, BasePromptFragment, DefaultAIVariableService, ToolInvocationRegistryImpl, parseCapabilitiesFromTemplate
} from '@theia/ai-core/lib/common';
import { Logger } from '@theia/core';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { LIST_CHAT_CONTEXT_FUNCTION_ID, RESOLVE_CHAT_CONTEXT_FUNCTION_ID } from '../common/context-functions.js';
import { TASK_CONTEXT_SUMMARY_VARIABLE_ID } from '../common/context-variables.js';
import { GET_TASK_CONTEXT_FUNCTION_ID } from '../common/task-context-function-ids.js';
import { TheiaAgent } from './theia-agent.js';

class TestTheiaAgent extends TheiaAgent {
    get defaultPrompt(): BasePromptFragment | undefined {
        return this.prompts.find(prompt => prompt.id === this.systemPromptId)?.defaultVariant;
    }
}

describe('TheiaAgent', () => {
    it('can be mentioned as @Theia in chat', async () => {
        const agent = new TestTheiaAgent();
        const agentService = sinon.createStubInstance(ChatAgentServiceImpl);
        agentService.getAgents.returns([agent]);
        const parser = new ChatRequestParserImpl(agentService, sinon.createStubInstance(DefaultAIVariableService),
            sinon.createStubInstance(ToolInvocationRegistryImpl), sinon.createStubInstance(Logger));

        const { parts } = await parser.parseChatRequest({ text: '@Theia Help me edit this file' }, ChatAgentLocation.Panel, { variables: [] });
        expect(parts[0]).to.include({ kind: 'agent', agentId: 'Theia', agentName: 'Theia' });
    });

    it('uses its own system prompt with the coding model and shared project context', () => {
        const agent = new TestTheiaAgent();
        expect(agent.languageModelRequirements).to.deep.equal([{ purpose: 'chat', identifier: 'default/code' }]);
        expect(agent.defaultPrompt?.id).to.equal('theia-system');
        expect(agent.defaultPrompt?.template).to.contain(`{{prompt:${AGENTS_MD_PROMPT_FRAGMENT_ID}}}`);
    });

    it('exposes tools for reading attached task contexts without embedding them in the system prompt', () => {
        const { defaultPrompt } = new TestTheiaAgent();
        expect(defaultPrompt?.template).to.contain(`~{${GET_TASK_CONTEXT_FUNCTION_ID}}`);
        expect(defaultPrompt?.template).to.contain(`~{${LIST_CHAT_CONTEXT_FUNCTION_ID}}`);
        expect(defaultPrompt?.template).to.contain(`~{${RESOLVE_CHAT_CONTEXT_FUNCTION_ID}}`);
        expect(defaultPrompt?.template).not.to.contain(`{{${TASK_CONTEXT_SUMMARY_VARIABLE_ID}}}`);
    });

    it('is tagged as Alpha', () => {
        expect(new TheiaAgent().tags).to.include('Alpha');
    });

    it('enables only shell execution and memory by default', () => {
        const { defaultPrompt } = new TestTheiaAgent();
        expect(parseCapabilitiesFromTemplate(defaultPrompt!.template)).to.deep.equal([
            { fragmentId: 'shell-execution', defaultEnabled: true },
            { fragmentId: 'github', defaultEnabled: false },
            { fragmentId: 'code-review-mode', defaultEnabled: false },
            { fragmentId: 'apptester', defaultEnabled: false },
            { fragmentId: 'memory', defaultEnabled: true }
        ]);
    });
});
