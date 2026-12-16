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
import { ToolRequest } from '@theia/ai-core';
import { expect } from 'chai';
import { PREDEFINED_SHELL_TOOL_PROVIDER } from './predefined-shell-tool.js';
import { ShellToolCallActivityContribution } from './shell-tool-call-activity-contribution.js';

disableJSDOM();

describe('ShellToolCallActivityContribution', () => {

    const contribution = new ShellToolCallActivityContribution();

    function context(name: string, args: string, toolRequest?: ToolRequest): ChatToolCallActivityContext {
        return { name, arguments: args, toolRequest, serverTool: false };
    }

    it('labels a shell command with its description and keeps the full command as detail', () => {
        expect(contribution.describe(context('shellExecute', '{"command": "TOKEN=secret npm test", "description": "Run the tests"}')))
            .to.deep.equal({ kind: 'shell', label: 'Run the tests', detail: 'TOKEN=secret npm test' });
    });

    it('falls back to the first line of the command, but not while the description may still follow', () => {
        expect(contribution.describe(context('shellExecute', '{"command": "npm run build\\nnpm test", "description": " "}')))
            .to.include({ label: 'npm run build' });
        expect(contribution.describe(context('shellExecute', '{"command": "TOKEN=secret npm test", "descr')))
            .to.deep.equal({ kind: 'shell', label: 'Run a shell command', detail: 'TOKEN=secret npm test' });
        expect(contribution.describe(context('shellExecute', '{"command": "npm test", "description": "Run the te')))
            .to.include({ label: 'Run the te' });
        expect(contribution.describe(context('shellExecute', '')))
            .to.deep.equal({ kind: 'shell', label: 'Run a shell command', detail: undefined });
    });

    it('describes predefined shell tools', () => {
        const toolRequest = {
            id: 'getGitChanges', name: 'getGitChanges', providerName: PREDEFINED_SHELL_TOOL_PROVIDER,
            getArgumentsShortLabel: () => ({ label: 'theia', hasMore: false })
        } as unknown as ToolRequest;
        expect(contribution.describe(context('getGitChanges', '{"repository": "theia"}', toolRequest)))
            .to.deep.equal({ kind: 'shell', label: 'getGitChanges(theia)', detail: 'getGitChanges(theia)' });
    });

    it('does not describe other tools', () => {
        expect(contribution.describe(context('runTask', '{"taskName": "build"}'))).to.be.undefined;
    });
});
