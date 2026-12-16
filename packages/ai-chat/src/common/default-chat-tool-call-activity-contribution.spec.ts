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

import { ToolRequest } from '@theia/ai-core';
import { Container } from '@theia/core/shared/inversify';
import { expect } from 'chai';
import { ChatAgentService } from './chat-agent-service.js';
import { ChatToolCallActivityContext } from './chat-session-activity.js';
import { DefaultChatToolCallActivityContribution } from './default-chat-tool-call-activity-contribution.js';

describe('DefaultChatToolCallActivityContribution', () => {

    let contribution: DefaultChatToolCallActivityContribution;

    beforeEach(() => {
        const container = new Container();
        container.bind(ChatAgentService).toConstantValue({
            getAgent: (id: string) => id === 'Coder' ? { id, name: 'Coder' } : undefined
        } as unknown as ChatAgentService);
        container.bind(DefaultChatToolCallActivityContribution).toSelf();
        contribution = container.get(DefaultChatToolCallActivityContribution);
    });

    function context(name: string, args: string, options: Partial<ChatToolCallActivityContext> = {}): ChatToolCallActivityContext {
        return { name, arguments: args, serverTool: false, ...options };
    }

    it('describes a delegation with the name of the agent and the prompt', () => {
        expect(contribution.describe(context('delegateToAgent', '{"agentId": "Coder", "prompt": "Fix the parser"}')))
            .to.deep.equal({ kind: 'delegate', label: 'Delegate to @Coder', detail: 'Fix the parser' });
        expect(contribution.describe(context('delegateToAgent', '{"agentId": "Unknown"')))
            .to.include({ kind: 'delegate', label: 'Delegate to @Unknown' });
    });

    it('describes the loop guard prompt as a call that waits for the user', () => {
        expect(contribution.describe(context('__loopGuardContinue__', '{"tool": "runTask", "repeatedErrors": 4, "lastError": "Task not found"}')))
            .to.deep.equal({ kind: 'tool', label: 'runTask keeps failing. Continue?', detail: 'Task not found', waitsForUser: true });
    });

    it('describes an MCP tool by the server and tool name taken from the provider name', () => {
        const toolRequest = { id: 'mcp_git_hub_create_issue', name: 'mcp_git_hub_create_issue', providerName: 'mcp_git_hub' } as ToolRequest;
        expect(contribution.describe(context('mcp_git_hub_create_issue', '{"title": "Bug"}', { toolRequest })))
            .to.deep.equal({ kind: 'mcp', label: 'git_hub: create_issue', detail: 'git_hub: create_issue(Bug)' });
    });

    it('describes the server tools of language model providers', () => {
        expect(contribution.describe(context('web_search', '{"query": "esbuild alias"}', { serverTool: true })))
            .to.include({ kind: 'web', label: 'Search the web: esbuild alias' });
        expect(contribution.describe(context('web_search', '{"type": "search", "queries": ["theia ide"]}', { serverTool: true })))
            .to.include({ kind: 'web', label: 'Search the web: theia ide' });
        expect(contribution.describe(context('web_search', `{"query": "${'a'.repeat(100)}"}`, { serverTool: true }))?.label)
            .to.have.length(80);
        expect(contribution.describe(context('web_fetch', '', { serverTool: true })))
            .to.deep.equal({ kind: 'web', label: 'Fetch a web page' });
        expect(contribution.describe(context('web_fetch', '{"url": "https://theia-ide.org"}', { serverTool: true })))
            .to.deep.equal({ kind: 'web', label: 'Fetch https://theia-ide.org', detail: 'https://theia-ide.org' });
        expect(contribution.describe(context('code_execution', '{}', { serverTool: true }))).to.be.undefined;
    });

    it('does not describe other tools', () => {
        expect(contribution.describe(context('getFileContent', '{"file": "a.ts"}'))).to.be.undefined;
    });
});
