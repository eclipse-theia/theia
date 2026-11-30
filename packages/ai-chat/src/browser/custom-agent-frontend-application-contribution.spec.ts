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

import 'reflect-metadata';

import { expect } from 'chai';
import { CommandRegistry, Emitter, URI } from '@theia/core';
import { CustomAgentPromptOverrideMergeReport } from '@theia/ai-core';
import {
    AICustomAgentsFrontendApplicationContribution, MERGE_CUSTOM_AGENT_PROMPT_OVERRIDES_COMMAND
} from './custom-agent-frontend-application-contribution.js';

disableJSDOM();

class TestContribution extends AICustomAgentsFrontendApplicationContribution {
    refresh(): Promise<void> {
        return this.refreshCustomAgents();
    }
    /** Resolves once the merge offer started by the last refresh, if any, has been handled. */
    get offer(): Promise<void> {
        return this.promptOverrideMergeOfferInProgress ?? Promise.resolve();
    }
}

describe('AICustomAgentsFrontendApplicationContribution - prompt override merge', () => {
    const MERGE = 'Merge';
    const NOT_NOW = 'Not Now';
    const DONT_SHOW_AGAIN = "Don't Show Again";

    let pending: boolean;
    let mergeReports: CustomAgentPromptOverrideMergeReport[];
    let merges: number;
    let choice: string | undefined;
    let offers: { message: string, actions: string[] }[];
    let summaries: { severity: string, message: string }[];
    let stored: Map<string, unknown>;
    let changed: Emitter<void>;
    let contribution: TestContribution;

    function report(merged: number, failed: number): CustomAgentPromptOverrideMergeReport {
        return { scope: new URI('file:///ws/.agents'), merged, failed };
    }

    function createContribution(): TestContribution {
        const result = new TestContribution();
        const messageService = {
            info: async (message: string, ...rest: unknown[]): Promise<string | undefined> => {
                const actions = rest.filter((item): item is string => typeof item === 'string');
                if (actions.length > 0) {
                    offers.push({ message, actions });
                    return choice;
                }
                summaries.push({ severity: 'info', message });
                return undefined;
            },
            warn: async (message: string): Promise<undefined> => {
                summaries.push({ severity: 'warn', message });
                return undefined;
            }
        };
        Object.assign(result, {
            customizationService: {
                getCustomAgents: async () => [],
                onDidChangeCustomAgents: changed.event,
                hasPendingCustomAgentPromptOverrides: async () => pending,
                mergeCustomAgentPromptOverrides: async () => {
                    merges++;
                    pending = false;
                    return mergeReports;
                }
            },
            messageService,
            storageService: {
                getData: async (key: string) => stored.get(key),
                setData: async (key: string, value: unknown) => { stored.set(key, value); }
            },
            logger: { warn(): void { }, error(): void { }, debug(): void { }, info(): void { } }
        });
        return result;
    }

    async function refresh(): Promise<void> {
        await contribution.refresh();
        await contribution.offer;
    }

    beforeEach(() => {
        pending = true;
        mergeReports = [report(1, 0)];
        merges = 0;
        choice = undefined;
        offers = [];
        summaries = [];
        stored = new Map();
        changed = new Emitter<void>();
        contribution = createContribution();
    });

    afterEach(() => changed.dispose());

    it('offers Merge, Not Now and Don\'t Show Again when prompt overrides are pending', async () => {
        await refresh();

        expect(offers).to.have.lengthOf(1);
        expect(offers[0].actions).to.deep.equal([MERGE, NOT_NOW, DONT_SHOW_AGAIN]);
        expect(offers[0].message).to.contain('agent.md');
    });

    it('does not offer a merge when no prompt overrides are pending', async () => {
        pending = false;

        await refresh();

        expect(offers).to.be.empty;
    });

    it('offers a merge at most once per session', async () => {
        await refresh();
        await refresh();

        expect(offers).to.have.lengthOf(1);
    });

    it('checks again on a later refresh while nothing was pending', async () => {
        pending = false;
        await refresh();
        pending = true;

        await refresh();

        expect(offers).to.have.lengthOf(1);
    });

    it('merges and shows a summary on Merge', async () => {
        choice = MERGE;
        mergeReports = [report(2, 0), report(1, 0)];

        await refresh();

        expect(merges).to.equal(1);
        expect(summaries).to.have.lengthOf(1);
        expect(summaries[0].severity).to.equal('info');
        expect(summaries[0].message).to.equal('Custom-agent prompt overrides: 3 merged into agent.md, 0 failed.');
    });

    it('shows a warning summary when a merge fails', async () => {
        choice = MERGE;
        mergeReports = [report(1, 2)];

        await refresh();

        expect(summaries).to.have.lengthOf(1);
        expect(summaries[0].severity).to.equal('warn');
        expect(summaries[0].message).to.equal('Custom-agent prompt overrides: 1 merged into agent.md, 2 failed.');
    });

    it('neither merges nor persists anything on Not Now', async () => {
        choice = NOT_NOW;

        await refresh();

        expect(merges).to.equal(0);
        expect(stored.size).to.equal(0);
    });

    it('neither merges nor persists anything when the notification is dismissed', async () => {
        await refresh();

        expect(merges).to.equal(0);
        expect(stored.size).to.equal(0);
    });

    it('persists Don\'t Show Again and no longer offers a merge in later sessions', async () => {
        choice = DONT_SHOW_AGAIN;
        await refresh();
        expect(merges).to.equal(0);
        expect(stored.size).to.equal(1);

        contribution = createContribution();
        await refresh();

        expect(offers).to.have.lengthOf(1);
    });

    it('does not block loading custom agents while the offer is open', async () => {
        let answer: (value: string | undefined) => void = () => { };
        Object.assign(contribution, {
            messageService: { info: () => new Promise<string | undefined>(resolve => { answer = resolve; }) }
        });

        // Times out if loading the agents waits for the user's answer.
        await contribution.refresh();

        answer(undefined);
        await contribution.offer;
    });

    describe('command', () => {
        function registerCommand(): CommandRegistry {
            const registry = new CommandRegistry({ getContributions: () => [] });
            contribution.registerCommands(registry);
            return registry;
        }

        it('merges and shows a summary even after Don\'t Show Again', async () => {
            choice = DONT_SHOW_AGAIN;
            await refresh();

            await registerCommand().executeCommand(MERGE_CUSTOM_AGENT_PROMPT_OVERRIDES_COMMAND.id);

            expect(merges).to.equal(1);
            expect(summaries).to.have.lengthOf(1);
        });

        it('reports that there is nothing to merge', async () => {
            pending = false;
            mergeReports = [];

            await registerCommand().executeCommand(MERGE_CUSTOM_AGENT_PROMPT_OVERRIDES_COMMAND.id);

            expect(summaries).to.have.lengthOf(1);
            expect(summaries[0].message).to.contain('No');
        });
    });
});
