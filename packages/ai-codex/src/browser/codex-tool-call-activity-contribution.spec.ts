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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
const disableJSDOM = enableJSDOM();
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { ChatToolCallActivityContext } from '@theia/ai-chat';
import { expect } from 'chai';
import { CODEX_CHAT_AGENT_ID } from './codex-chat-agent.js';
import { CodexToolCallActivityContribution } from './codex-tool-call-activity-contribution.js';

disableJSDOM();

describe('CodexToolCallActivityContribution', () => {

    const contribution = new CodexToolCallActivityContribution();

    function describeCall(name: string, args: string, agentId: string = CODEX_CHAT_AGENT_ID): ReturnType<CodexToolCallActivityContribution['describe']> {
        const context: ChatToolCallActivityContext = { name, arguments: args, serverTool: false, agentId };
        return contribution.describe(context);
    }

    it('describes commands, MCP tools and web searches', () => {
        expect(describeCall('command_execution', '{"command": "bash -lc \'npm test\'", "status": "in_progress"}'))
            .to.deep.equal({ kind: 'shell', label: 'bash -lc \'npm test\'', detail: 'bash -lc \'npm test\'' });
        expect(describeCall('mcp_tool_call', '{"server": "github", "tool": "create_issue"}')).to.deep.equal({ kind: 'mcp', label: 'github: create_issue' });
        expect(describeCall('web_search', '{"query": "esbuild alias"}')).to.include({ kind: 'web', label: 'Search the web: esbuild alias' });
    });

    it('describes the todo list as a background call', () => {
        expect(describeCall('todo_list', '{"items": []}')).to.include({ kind: 'plan', background: true });
    });

    it('only describes calls of the Codex agent', () => {
        expect(describeCall('command_execution', '{"command": "ls"}', 'Coder')).to.be.undefined;
    });
});
