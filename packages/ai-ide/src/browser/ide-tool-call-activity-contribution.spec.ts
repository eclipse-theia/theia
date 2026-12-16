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
import { IdeToolCallActivityContribution } from './ide-tool-call-activity-contribution.js';

disableJSDOM();

describe('IdeToolCallActivityContribution', () => {

    const contribution = new IdeToolCallActivityContribution();

    function describeCall(name: string, args: string): ReturnType<IdeToolCallActivityContribution['describe']> {
        const context: ChatToolCallActivityContext = { name, arguments: args, serverTool: false };
        return contribution.describe(context);
    }

    it('describes file edits by the file name, also while the content streams in', () => {
        expect(describeCall('writeFileContent', '{"path": "theia/src/parser.ts", "content": "export const'))
            .to.deep.equal({ kind: 'editFile', label: 'Edit parser.ts', detail: 'theia/src/parser.ts' });
        expect(describeCall('simpleSuggestFileReplacements', '{"pa')).to.deep.equal({ kind: 'editFile', label: 'Edit a file' });
    });

    it('describes reading files, searching and running tasks', () => {
        expect(describeCall('getFileContent', '{"file": "package.json"}')).to.include({ kind: 'readFile', label: 'Read package.json' });
        expect(describeCall('searchInWorkspace', '{"query": "parseConfig", "useRegExp": false}'))
            .to.deep.equal({ kind: 'search', label: 'Search for parseConfig', detail: 'parseConfig' });
        expect(describeCall('runTask', '{"taskName": "build"}')).to.include({ kind: 'task', label: 'Run task build' });
        expect(describeCall('queryDom', '{"selector": "#login"}')).to.include({ kind: 'browser', label: 'Query the DOM of #login' });
    });

    it('describes a plan update', () => {
        expect(describeCall('todoWrite', '{"todos": [')).to.deep.equal({ kind: 'plan', label: 'Update the plan' });
    });

    it('describes a user interaction by its title, as a tool that does not wait for the user yet', () => {
        expect(describeCall('userInteraction', '{"interactions": [{"title": "Migration steps"}]}'))
            .to.deep.equal({ kind: 'tool', label: 'Review: Migration steps', detail: 'Migration steps' });
    });

    it('does not describe other tools', () => {
        expect(describeCall('shellExecute', '{"command": "ls"}')).to.be.undefined;
    });
});
