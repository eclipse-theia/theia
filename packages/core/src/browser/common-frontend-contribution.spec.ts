// *****************************************************************************
// Copyright (C) 2026 Safi Seid-Ahmad, K2view and others.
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

import { enableJSDOM } from './test/jsdom.js';
let disableJSDOM = enableJSDOM();

import { FrontendApplicationConfigProvider } from './frontend-application-config-provider.js';
FrontendApplicationConfigProvider.set({});

// jsdom does not implement queryCommandSupported, which common-frontend-contribution
// evaluates at module load to determine cut/copy/paste support.
document.queryCommandSupported = () => false;

import * as chai from 'chai';
import * as sinon from 'sinon';
import { Emitter } from '../common/event.js';
// Initialize the common barrel before common-frontend-contribution: its import graph contains
// cycles through the barrel (e.g. shell/tab-bar-toolbar) that leave injection tokens undefined
// when the contribution module itself is the entry point.
import '../common/index.js';
import { CLASSNAME_OS_LINUX, CLASSNAME_OS_MAC, CLASSNAME_OS_WINDOWS, CommonFrontendContribution } from './common-frontend-contribution.js';
import { CommonCommands } from './common-commands.js';
import { KeybindingRegistry } from './keybinding.js';
import { SecondaryWindowService } from './window/secondary-window-service.js';

disableJSDOM();

const expect = chai.expect;
const OS_CLASSNAMES = [CLASSNAME_OS_MAC, CLASSNAME_OS_WINDOWS, CLASSNAME_OS_LINUX];

describe('CommonFrontendContribution', () => {

    before(() => {
        disableJSDOM = enableJSDOM();
        document.queryCommandSupported = () => false;
    });

    after(() => {
        disableJSDOM();
    });

    describe('setOsClass', () => {

        let onWindowLoadedEmitter: Emitter<Window>;
        let contribution: CommonFrontendContribution;

        beforeEach(() => {
            document.body.classList.remove(...OS_CLASSNAMES);
            onWindowLoadedEmitter = new Emitter<Window>();
            // Bypass the constructor: setOsClass only uses the secondary window service,
            // and this keeps the test independent of the constructor's parameter list.
            contribution = Object.create(CommonFrontendContribution.prototype);
            /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
            (contribution as any).secondaryWindowService = <Partial<SecondaryWindowService>>{
                onWindowLoaded: onWindowLoadedEmitter.event
            };
        });

        it('adds the OS class to the main window body', () => {
            contribution['setOsClass']();
            expect(OS_CLASSNAMES.filter(c => document.body.classList.contains(c))).to.have.lengthOf(1);
        });

        it('adds the OS class to a secondary window body once its document is loaded', () => {
            contribution['setOsClass']();
            const osClass = OS_CLASSNAMES.find(c => document.body.classList.contains(c))!;

            const body = document.createElement('body');
            const win = <Partial<Window>>{ document: <Partial<Document>>{ body } };
            onWindowLoadedEmitter.fire(win as Window);
            expect(body.classList.contains(osClass), 'class must be added to the loaded window').to.be.true;
        });
    });

    describe('tab keybindings', () => {
        interface TabKeybinding {
            command: string;
            keybinding: string;
        }

        function tabKeybindings(electron: boolean): TabKeybinding[] {
            const contribution = Object.create(CommonFrontendContribution.prototype) as CommonFrontendContribution;
            Object.assign(contribution, {
                isElectron: () => electron,
                getOrdinalNumbers: () => []
            });
            const registerKeybindings = sinon.stub();
            contribution.registerKeybindings({
                registerKeybinding: sinon.stub(),
                registerKeybindings
            } as unknown as KeybindingRegistry);
            return registerKeybindings.firstCall.args as TabKeybinding[];
        }

        it('keeps positional Ctrl+Tab defaults in browsers', () => {
            const bindings = tabKeybindings(false);

            expect(bindings).to.deep.include({ command: CommonCommands.NEXT_TAB.id, keybinding: 'ctrl+tab' });
            expect(bindings).to.deep.include({ command: CommonCommands.PREVIOUS_TAB.id, keybinding: 'ctrl+shift+tab' });
        });

        it('leaves Ctrl+Tab to the dedicated editor quick-open commands in Electron', () => {
            const bindings = tabKeybindings(true);

            expect(bindings.some(binding => binding.keybinding === 'ctrl+tab' || binding.keybinding === 'ctrl+shift+tab')).to.be.false;
            expect(bindings).to.deep.include({ command: CommonCommands.NEXT_TAB.id, keybinding: 'ctrlcmd+alt+d' });
            expect(bindings).to.deep.include({ command: CommonCommands.PREVIOUS_TAB.id, keybinding: 'ctrlcmd+alt+a' });
        });
    });
});
