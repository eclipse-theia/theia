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
import { CLAUDE_CHAT_AGENT_ID } from './claude-code-chat-agent.js';
import { ClaudeCodeToolCallActivityContribution } from './claude-code-tool-call-activity-contribution.js';

disableJSDOM();

describe('ClaudeCodeToolCallActivityContribution', () => {

    const contribution = new ClaudeCodeToolCallActivityContribution();

    function describeCall(name: string, args: string, agentId: string = CLAUDE_CHAT_AGENT_ID): ReturnType<ClaudeCodeToolCallActivityContribution['describe']> {
        const context: ChatToolCallActivityContext = { name, arguments: args, serverTool: false, agentId };
        return contribution.describe(context);
    }

    it('labels a Bash call with its description and keeps the command as detail', () => {
        expect(describeCall('Bash', '{"command": "npm test", "description": "Run the tests"}'))
            .to.deep.equal({ kind: 'shell', label: 'Run the tests', detail: 'npm test' });
        expect(describeCall('Bash', '{"command": "npm test"}')).to.include({ label: 'npm test' });
    });

    it('describes file tools by the file name', () => {
        expect(describeCall('Edit', '{"file_path": "/work/src/parser.ts", "old_string": "a"}'))
            .to.deep.equal({ kind: 'editFile', label: 'Edit parser.ts', detail: '/work/src/parser.ts' });
        expect(describeCall('Read', '{"file_path": "/work/package.json"}')).to.include({ kind: 'readFile', label: 'Read package.json' });
    });

    it('describes subagents, todo updates and MCP tools', () => {
        expect(describeCall('Task', '{"description": "Find usages", "prompt": "..."}')).to.include({ kind: 'delegate', label: 'Run subagent: Find usages' });
        expect(describeCall('TodoWrite', '{"todos": [{"content": "Fix it", "activeForm": "Fixing it", "status": "in_progress"}]}'))
            .to.deep.equal({ kind: 'plan', label: 'Update the plan' });
        expect(describeCall('mcp__github__create_issue', '{}')).to.deep.equal({ kind: 'mcp', label: 'github: create_issue' });
    });

    it('only describes calls of the Claude Code agent', () => {
        expect(describeCall('Bash', '{"command": "ls"}', 'Coder')).to.be.undefined;
    });
});
