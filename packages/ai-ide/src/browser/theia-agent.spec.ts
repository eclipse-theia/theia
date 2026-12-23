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

import { ChatAgentLocation, ChatAgentServiceImpl, ChatRequestParserImpl, ChatSession, MutableChatModel } from '@theia/ai-chat/lib/common';
import { AbstractStreamParsingChatAgent } from '@theia/ai-chat/lib/common/chat-agents';
import { AI_CHAT_HOME, ChatCommands } from '@theia/ai-chat-ui/lib/browser/chat-view-commands';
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

    it('offers new chat actions after a response', async () => {
        const model = new MutableChatModel(ChatAgentLocation.Panel);
        try {
            const request = model.addRequest({ request: { text: 'Hello' }, parts: [], toolRequests: new Map(), variables: [] });
            const invoke = sinon.stub(AbstractStreamParsingChatAgent.prototype, 'invoke').resolves();
            try {
                await new TheiaAgent().invoke(request);
                expect(invoke.calledOnceWithExactly(request)).to.be.true;
                expect(model.suggestions).to.have.length(1);
                const suggestion = model.suggestions[0];
                expect(suggestion).to.have.property('value').that.includes(`command:${AI_CHAT_HOME.id}`)
                    .and.includes(`command:${ChatCommands.AI_CHAT_NEW_WITH_TASK_CONTEXT.id}`);
            } finally {
                invoke.restore();
            }
        } finally {
            model.dispose();
        }
    });

    it('only offers follow-up suggestions for a non-empty chat session', async () => {
        const model = new MutableChatModel(ChatAgentLocation.Panel);
        try {
            const session: ChatSession = { id: model.id, model, isActive: true };
            const agent = new TheiaAgent();
            await agent.suggest(session);
            expect(model.suggestions).to.be.empty;
            model.addRequest({ request: { text: 'Hello' }, parts: [], toolRequests: new Map(), variables: [] });
            await agent.suggest(session);
            expect(model.suggestions).to.have.length(1);
        } finally {
            model.dispose();
        }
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
