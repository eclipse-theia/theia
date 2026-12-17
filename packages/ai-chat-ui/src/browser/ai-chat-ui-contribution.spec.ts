// *****************************************************************************
// Copyright (C) 2026 Dev.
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

import { expect } from 'chai';
import * as sinon from 'sinon';
import type { ChatAgent } from '@theia/ai-chat';
import { CommandContribution, CommandRegistry, ContributionProvider, QuickPickItem } from '@theia/core';
import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
import type { AIChatContribution } from './ai-chat-ui-contribution.js';

describe('AIChatContribution task context agent selection', () => {
    const coder = { id: 'Coder', name: 'Coder' } as ChatAgent;
    const theia = { id: 'Theia', name: 'Theia' } as ChatAgent;
    let contribution: AIChatContribution;
    let Contribution: typeof AIChatContribution;
    let ChatCommands: typeof import('./chat-view-commands.js').ChatCommands;
    let ChatAgentLocation: typeof import('@theia/ai-chat').ChatAgentLocation;
    let TASK_CONTEXT_VARIABLE: typeof import('@theia/ai-chat/lib/browser/task-context-variable').TASK_CONTEXT_VARIABLE;
    let disableJSDOM: () => void;
    let contextId: string | undefined;
    let commands: CommandRegistry;
    let agents: ChatAgent[];
    let defaultAgent: ChatAgent | undefined;
    let fallbackAgent: ChatAgent | undefined;
    let selectedId: string | undefined;
    let activeItem: QuickPickItem | undefined;
    let addVariables: sinon.SinonSpy;
    let createSession: sinon.SinonStub;
    let warn: sinon.SinonSpy;

    before(async function (): Promise<void> {
        this.timeout(30000);
        disableJSDOM = enableJSDOM();
        ({ AIChatContribution: Contribution } = await import('./ai-chat-ui-contribution.js'));
        ({ ChatCommands } = await import('./chat-view-commands.js'));
        ({ ChatAgentLocation } = await import('@theia/ai-chat'));
        ({ TASK_CONTEXT_VARIABLE } = await import('@theia/ai-chat/lib/browser/task-context-variable'));
    });
    after(() => disableJSDOM());

    beforeEach(() => {
        agents = [coder, theia];
        defaultAgent = theia;
        fallbackAgent = coder;
        selectedId = 'Theia';
        activeItem = undefined;
        addVariables = sinon.spy();
        createSession = sinon.stub().returns({ model: { context: { addVariables } } });
        warn = sinon.spy();
        contextId = 'context-1';
        contribution = new Contribution();
        Object.assign(contribution, {
            selectTaskContextWithMarking: async () => contextId,
            chatAgentService: {
                getAgents: () => agents,
                getAgent: (id: string) => agents.find(agent => agent.id === id),
                getEffectiveDefaultAgent: () => defaultAgent,
                getFallbackAgent: () => fallbackAgent
            },
            quickInputService: {
                showQuickPick: async (items: QuickPickItem[], options: { activeItem?: QuickPickItem }) => {
                    activeItem = options.activeItem;
                    return items.find(item => item.id === selectedId);
                }
            },
            chatService: { createSession },
            messageService: { warn },
            activationService: { isActive: true, canRun: true }
        });
        commands = new CommandRegistry({ getContributions: () => [] } as ContributionProvider<CommandContribution>);
        contribution.registerCommands(commands);
    });

    async function initiate(): Promise<void> {
        await commands.getActiveHandler(ChatCommands.AI_CHAT_INITIATE_SESSION_WITH_TASK_CONTEXT.id)?.execute();
    }

    it('preselects the effective default and attaches the selected task context', async () => {
        await initiate();
        expect(activeItem?.id).to.equal('Theia');
        expect(createSession.calledOnceWithExactly(ChatAgentLocation.Panel, { focus: true }, theia)).to.be.true;
        expect(addVariables.calledOnceWithExactly({ variable: TASK_CONTEXT_VARIABLE, arg: 'context-1' })).to.be.true;
    });

    it('lets the user select a different agent', async () => {
        selectedId = 'Coder';
        await initiate();
        expect(activeItem?.id).to.equal('Theia');
        expect(createSession.calledOnceWithExactly(ChatAgentLocation.Panel, { focus: true }, coder)).to.be.true;
    });

    it('preselects the fallback when no effective default is available', async () => {
        defaultAgent = undefined;
        await initiate();
        expect(activeItem?.id).to.equal('Coder');
    });

    it('does not preselect an unavailable default or fallback', async () => {
        defaultAgent = undefined;
        fallbackAgent = undefined;
        await initiate();
        expect(activeItem).to.be.undefined;
    });

    it('does not create a session when the agent picker is cancelled', async () => {
        selectedId = undefined;
        await initiate();
        expect(createSession.called).to.be.false;
    });

    it('does not open the agent picker when task context selection is cancelled', async () => {
        contextId = undefined;
        await initiate();
        expect(activeItem).to.be.undefined;
        expect(createSession.called).to.be.false;
    });

    it('warns and does not create a session when no agents are available', async () => {
        agents = [];
        defaultAgent = undefined;
        fallbackAgent = undefined;
        await initiate();
        expect(warn.calledOnce).to.be.true;
        expect(createSession.called).to.be.false;
    });
});
