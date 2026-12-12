// *****************************************************************************
// Copyright (C) 2026 STMicroelectronics and others.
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

import { CommandRegistry } from '@theia/core/lib/common/command';
import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { expect } from 'chai';
import type { TerminalWidget as TerminalWidgetType } from './base/terminal-widget.js';

describe('TerminalFrontendContribution', () => {

    let disableJSDOM: () => void;
    let TerminalWidget: typeof import('./base/terminal-widget.js').TerminalWidget;
    let TerminalCommands: typeof import('./terminal-frontend-contribution.js').TerminalCommands;
    let TerminalFrontendContribution: typeof import('./terminal-frontend-contribution.js').TerminalFrontendContribution;

    before(async () => {
        // the contribution's modules need the DOM when they are loaded
        disableJSDOM = enableJSDOM();
        ({ TerminalWidget } = await import('./base/terminal-widget.js'));
        ({ TerminalCommands, TerminalFrontendContribution } = await import('./terminal-frontend-contribution.js'));
    });

    after(() => {
        disableJSDOM();
    });

    it('adds the terminal of the default layout without waiting for the preferences or starting its process', async () => {
        const contribution = new TerminalFrontendContribution();
        const preferencesReady = new Deferred<void>();
        const startRequested = new Deferred<void>();
        let started = false;
        const widget = {
            start: async () => { started = true; },
            startWhenShown: () => startRequested.resolve()
        } as unknown as TerminalWidgetType;
        const added: unknown[] = [];
        Object.assign(contribution, {
            preferenceService: { ready: preferencesReady.promise, get: () => undefined },
            shell: { addWidget: (candidate: unknown, options: unknown) => { added.push([candidate, options]); } },
            logger: new MockLogger(),
            newTerminal: async () => widget
        });
        contribution.initializeLayout();
        expect(added).to.deep.equal([]);

        preferencesReady.resolve();
        await startRequested.promise;
        expect(added).to.deep.equal([[widget, { area: 'bottom' }]]);
        expect(started).to.equal(false);
    });

    describe('Toggle Terminal', () => {
        function terminal(kind: string, isVisible: boolean): TerminalWidgetType {
            return Object.create(TerminalWidget.prototype, {
                kind: { value: kind },
                isVisible: { value: isVisible }
            });
        }

        async function toggle(widgets: TerminalWidgetType[], activeWidget?: TerminalWidgetType): Promise<string[]> {
            const contribution = new TerminalFrontendContribution();
            const actions: string[] = [];
            Object.assign(contribution, {
                openTerminal: () => actions.push('open'),
                shell: {
                    getWidgets: () => widgets,
                    isExpanded: () => true,
                    activeWidget,
                    bottomPanel: { activateWidget: (widget: TerminalWidgetType) => actions.push('activate ' + widget.kind) },
                    collapsePanel: () => actions.push('collapse')
                }
            });
            const commands = new CommandRegistry({ getContributions: () => [] });
            contribution.registerCommands(commands);
            await commands.executeCommand(TerminalCommands.TOGGLE_TERMINAL.id);
            return actions;
        }

        it('opens an interactive terminal if the only bottom terminal is a task terminal', async () => {
            expect(await toggle([terminal('task', true)])).to.deep.equal(['open']);
        });

        it('focuses an existing interactive terminal instead of the visible task terminal', async () => {
            const task = terminal('task', true);
            expect(await toggle([task, terminal('user', false)], task)).to.deep.equal(['activate user']);
        });

        it('continues to focus terminals contributed by extensions', async () => {
            expect(await toggle([terminal('custom', true)])).to.deep.equal(['activate custom']);
        });

        it('still collapses the panel when the interactive terminal is focused', async () => {
            const interactive = terminal('user', true);
            expect(await toggle([interactive], interactive)).to.deep.equal(['collapse']);
        });
    });

    it('merges the profile settings once after the workspace trust is known', async () => {
        const contribution = new TerminalFrontendContribution();
        const trust = new Deferred<boolean>();
        let merges = 0;
        Object.assign(contribution, {
            workspaceTrustService: { getWorkspaceTrust: () => trust.promise },
            mergePreferences: async () => { merges++; },
            logger: new MockLogger()
        });
        const first = contribution.whenProfilesApplied();
        const second = contribution.whenProfilesApplied();
        await new Promise(resolve => setTimeout(resolve));
        expect(merges).to.equal(0);
        trust.resolve(true);
        await Promise.all([first, second]);
        expect(merges).to.equal(1);
    });

    it('merges the profile settings after an earlier merge failed', async () => {
        const contribution = new TerminalFrontendContribution();
        let merges = 0;
        Object.assign(contribution, {
            workspaceTrustService: { getWorkspaceTrust: async () => true },
            mergePreferences: async () => {
                if (merges++ === 0) {
                    throw new Error('variable not resolved');
                }
            },
            logger: new MockLogger()
        });
        const failed = (contribution as unknown as { queueMergePreferences(): Promise<void> }).queueMergePreferences();
        await failed.catch(() => undefined);
        // resolves, without the error of the earlier merge
        await (contribution as unknown as { queueMergePreferences(): Promise<void> }).queueMergePreferences();
        expect(merges).to.equal(2);
    });
});
