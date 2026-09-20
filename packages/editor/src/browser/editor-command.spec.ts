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
import { environment } from '@theia/core/shared/@theia/application-package/lib/environment';
import { KeybindingRegistry } from '@theia/core/lib/browser/keybinding';
import { EditorCommandContribution, EditorCommands } from './editor-command.js';
import { EditorKeybindingContribution } from './editor-keybinding.js';

disableJSDOM();

describe('EditorCommandContribution', () => {
    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());
    afterEach(() => sinon.restore());

    it('registers dedicated recently used editor commands', async () => {
        const contribution = new EditorCommandContribution();
        const openNext = sinon.stub().resolves(true);
        const openPrevious = sinon.stub().resolves(true);
        const canOpen = sinon.stub().returns(true);
        Object.assign(contribution, {
            editorManager: {
                openNextRecentlyUsedEditorInGroup: openNext,
                openPreviousRecentlyUsedEditorInGroup: openPrevious,
                canOpenRecentlyUsedEditorInGroup: canOpen
            }
        });
        const commands = new CommandRegistry({ getContributions: () => [] });
        contribution.registerCommands(commands);

        expect(commands.isEnabled(EditorCommands.OPEN_NEXT_RECENTLY_USED_EDITOR_IN_GROUP.id)).to.be.true;
        expect(commands.isEnabled(EditorCommands.OPEN_PREVIOUS_RECENTLY_USED_EDITOR_IN_GROUP.id)).to.be.true;
        await commands.executeCommand(EditorCommands.OPEN_NEXT_RECENTLY_USED_EDITOR_IN_GROUP.id);
        await commands.executeCommand(EditorCommands.OPEN_PREVIOUS_RECENTLY_USED_EDITOR_IN_GROUP.id);

        expect(openNext.calledOnce).to.be.true;
        expect(openPrevious.calledOnce).to.be.true;
    });

    describe('recently used editor keybindings', () => {
        function registerKeybindings(): sinon.SinonStub {
            const register = sinon.stub();
            const contribution = new EditorKeybindingContribution();
            contribution.registerKeybindings({ registerKeybindings: register } as unknown as KeybindingRegistry);
            return register;
        }

        it('registers Ctrl+Tab for the MRU quick pick in Electron', () => {
            sinon.stub(environment.electron, 'is').returns(true);

            const register = registerKeybindings();

            expect(register.callCount).to.equal(2);
            expect(register.secondCall.args).to.deep.equal([
                {
                    command: EditorCommands.QUICK_OPEN_PREVIOUS_RECENTLY_USED_EDITOR_IN_GROUP.id,
                    keybinding: 'ctrl+tab'
                },
                {
                    command: EditorCommands.QUICK_OPEN_LEAST_RECENTLY_USED_EDITOR_IN_GROUP.id,
                    keybinding: 'ctrl+shift+tab'
                }
            ]);
        });

        it('does not add a competing Ctrl+Tab binding in browsers', () => {
            sinon.stub(environment.electron, 'is').returns(false);

            const register = registerKeybindings();
            const bindings = register.firstCall.args as { keybinding: string }[];

            expect(register.callCount).to.equal(1);
            expect(bindings.some(binding => binding.keybinding === 'ctrl+tab' || binding.keybinding === 'ctrl+shift+tab')).to.be.false;
        });
    });
});
