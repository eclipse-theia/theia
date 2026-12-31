// *****************************************************************************
// Copyright (C) 2026 EclipseSource and others.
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
let disableJSDOM = enableJSDOM();

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }

import { expect } from 'chai';
import * as sinon from 'sinon';
import { CommandRegistry } from '@theia/core';
import { KeySequence } from '@theia/core/lib/common/keys';
import { EditorCommands } from './editor-command.js';
import { EditorContribution } from './editor-contribution.js';
import { QuickEditorService } from './quick-editor-service.js';

disableJSDOM();

describe('EditorContribution', () => {
    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());
    afterEach(() => sinon.restore());

    function createContribution(): {
        commands: CommandRegistry;
        open: sinon.SinonStub;
        getKeybindingsForCommand: sinon.SinonStub;
        resolved: KeySequence;
        getRecentlyUsedEditors: sinon.SinonStub;
    } {
        const contribution = new EditorContribution();
        const open = sinon.stub();
        const getKeybindingsForCommand = sinon.stub().callsFake((command: string) => [{ command, keybinding: 'ctrl+tab' }]);
        const resolved = KeySequence.parse('ctrl+tab');
        const resolveKeybinding = sinon.stub().returns(resolved);
        const getRecentlyUsedEditors = sinon.stub().returns([{}]);
        Object.assign(contribution, {
            quickInputService: { open },
            keybindingRegistry: { getKeybindingsForCommand, resolveKeybinding },
            editorManager: { getRecentlyUsedEditors },
            shell: { currentTabBar: {} }
        });
        const commands = new CommandRegistry({ getContributions: () => [] });
        contribution.registerCommands(commands);
        return { commands, open, getKeybindingsForCommand, resolved, getRecentlyUsedEditors };
    }

    it('opens the active-group MRU quick pick with quick navigation', async () => {
        const { commands, open, getKeybindingsForCommand, resolved } = createContribution();
        const previous = EditorCommands.QUICK_OPEN_PREVIOUS_RECENTLY_USED_EDITOR_IN_GROUP;
        const leastRecent = EditorCommands.QUICK_OPEN_LEAST_RECENTLY_USED_EDITOR_IN_GROUP;

        await commands.executeCommand(previous.id);
        await commands.executeCommand(leastRecent.id);

        expect(getKeybindingsForCommand.firstCall.args).to.deep.equal([previous.id]);
        expect(getKeybindingsForCommand.secondCall.args).to.deep.equal([leastRecent.id]);
        expect(open.firstCall.args).to.deep.equal([
            QuickEditorService.ACTIVE_GROUP_MRU_PREFIX,
            {
                quickNavigate: { keybindings: [resolved] },
                itemActivation: 'second',
                navigateNext: true
            }
        ]);
        expect(open.secondCall.args).to.deep.equal([
            QuickEditorService.ACTIVE_GROUP_MRU_PREFIX,
            {
                quickNavigate: { keybindings: [resolved] },
                itemActivation: 'last',
                navigateNext: false
            }
        ]);
    });

    it('disables quick-open commands without editors in the current group', () => {
        const { commands, getRecentlyUsedEditors } = createContribution();
        getRecentlyUsedEditors.returns([]);

        expect(commands.isEnabled(EditorCommands.QUICK_OPEN_PREVIOUS_RECENTLY_USED_EDITOR_IN_GROUP.id)).to.be.false;
        expect(commands.isEnabled(EditorCommands.QUICK_OPEN_LEAST_RECENTLY_USED_EDITOR_IN_GROUP.id)).to.be.false;
    });
});
