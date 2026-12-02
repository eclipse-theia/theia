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

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
const disableJSDOM = enableJSDOM();
// xterm.js (pulled in transitively via plugin-ext from VSXExtensionsModel) calls
// HTMLCanvasElement.prototype.getContext at module-load time. JSDOM's default impl
// throws 'Not implemented' without the optional `canvas` package; replace it with a
// no-op so the module graph evaluates.
const canvasProto = (globalThis as { HTMLCanvasElement?: { prototype: { getContext?: unknown } } }).HTMLCanvasElement?.prototype;
if (canvasProto) {
    canvasProto.getContext = () => undefined;
}
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }

import { expect } from 'chai';
import { QuickPickItem } from '@theia/core/lib/browser';
import { Command, CommandHandler, CommandRegistry } from '@theia/core/lib/common/command';
import { VSXExtension } from './vsx-extension.js';
import { VSXExtensionsCommands } from './vsx-extension-commands.js';
import { VSXExtensionsContribution } from './vsx-extensions-contribution.js';

after(() => disableJSDOM());

/** Records the handler registered for each command id so registered predicates can be asserted. */
class RecordingCommandRegistry {
    readonly handlers = new Map<string, CommandHandler>();
    registerCommand(command: Command, handler?: CommandHandler): void {
        if (handler) {
            this.handlers.set(command.id, handler);
        }
    }
}

function registerHandler(): CommandHandler {
    const contribution = new VSXExtensionsContribution();
    const registry = new RecordingCommandRegistry();
    contribution.registerCommands(registry as unknown as CommandRegistry);
    const handler = registry.handlers.get(VSXExtensionsCommands.INSTALL_ANOTHER_VERSION.id);
    expect(handler, 'INSTALL_ANOTHER_VERSION should be registered').to.not.equal(undefined);
    return handler!;
}

describe('VSXExtensionsContribution: "Install Specific Version" enablement', () => {

    it('is enabled for an installed extension even without downloadUrl (regression for #17607)', () => {
        const handler = registerHandler();
        // An already installed extension after a restart has no registry data, so downloadUrl is undefined.
        const extension = { builtin: false, downloadUrl: undefined } as unknown as VSXExtension;
        expect(handler.isEnabled!(extension)).to.equal(true);
    });

    it('is disabled for built-in extensions', () => {
        const handler = registerHandler();
        const extension = { builtin: true, downloadUrl: 'http://example.com/ext.vsix' } as unknown as VSXExtension;
        expect(handler.isEnabled!(extension)).to.equal(false);
    });
});

describe('VSXExtensionsContribution: "Install Specific Version" with no available versions', () => {

    it('shows a "No other versions are available." item instead of an empty quick pick', async () => {
        const contribution = new VSXExtensionsContribution();
        let shownItems: QuickPickItem[] | undefined;
        Object.assign(contribution, {
            // The extension is not on the registry (e.g. VSIX or private install), so no versions are returned.
            vsxRegistryService: {
                query: async () => ({ extensions: [] }),
                findLatestCompatibleExtension: async () => undefined
            },
            applicationServer: { getApplicationPlatform: async () => 'linux-x64' },
            quickInput: {
                showQuickPick: async (items: QuickPickItem[]) => {
                    shownItems = items;
                    return undefined;
                }
            }
        });
        const extension = { id: 'foo.bar', version: '1.0.0', builtin: false } as unknown as VSXExtension;
        await (contribution as unknown as { installAnotherVersion(e: VSXExtension): Promise<void> }).installAnotherVersion(extension);
        expect(shownItems, 'a quick pick should be shown').to.not.equal(undefined);
        expect(shownItems!).to.have.lengthOf(1);
        expect(shownItems![0].label).to.equal('No other versions are available.');
    });
});

describe('VSXExtensionsContribution: extension updates', () => {

    interface Fixture {
        contribution: VSXExtensionsContribution;
        handler(id: string): CommandHandler;
        infos: string[];
        warnings: string[];
        search: { query: string };
        outdatedIds: string[];
        checkResult: boolean;
        attempted: string[];
        failing: Set<string>;
        progress: Array<{ message: string; locationId: string | undefined }>;
    }

    function createFixture(): Fixture {
        const contribution = new VSXExtensionsContribution();
        const fixture: Fixture = {
            contribution,
            handler: id => handlers.get(id)!,
            infos: [],
            warnings: [],
            search: { query: '' },
            outdatedIds: [],
            checkResult: true,
            attempted: [],
            failing: new Set(),
            progress: []
        };
        const extension = (id: string): unknown => ({
            id,
            displayName: id.toUpperCase(),
            installUpdate: async () => {
                fixture.attempted.push(id);
                return !fixture.failing.has(id);
            }
        });
        Object.assign(contribution, {
            updateService: {
                checkForUpdates: async () => fixture.checkResult,
                getOutdatedIds: () => fixture.outdatedIds
            },
            model: {
                search: fixture.search,
                getExtension: (id: string) => id === 'missing.ext' ? undefined : extension(id)
            },
            messageService: {
                info: async (message: string) => { fixture.infos.push(message); },
                warn: async (message: string) => { fixture.warnings.push(message); }
            },
            progressService: {
                withProgress: async (message: string, locationId: string | undefined, task: () => Promise<unknown>) => {
                    fixture.progress.push({ message, locationId });
                    return task();
                }
            },
            logger: { warn: () => { } },
            openView: async () => undefined
        });
        const registry = new RecordingCommandRegistry();
        contribution.registerCommands(registry as unknown as CommandRegistry);
        handlers = registry.handlers;
        return fixture;
    }

    let handlers: Map<string, CommandHandler>;

    it('Check for Extension Updates reports when everything is up to date', async () => {
        const fixture = createFixture();
        await fixture.handler(VSXExtensionsCommands.CHECK_FOR_UPDATES.id).execute();
        expect(fixture.infos).to.deep.equal(['All extensions are up to date.']);
        expect(fixture.progress).to.deep.equal([{ message: '', locationId: 'extensions' }]);
        expect(fixture.search.query).to.equal('');
    });

    it('Check for Extension Updates warns when not every extension was checked', async () => {
        const fixture = createFixture();
        fixture.checkResult = false;
        await fixture.handler(VSXExtensionsCommands.CHECK_FOR_UPDATES.id).execute();
        expect(fixture.warnings).to.deep.equal(['Could not check all extensions for updates.']);
        expect(fixture.infos).to.deep.equal([]);
        expect(fixture.search.query).to.equal('');
    });

    it('Check for Extension Updates shows the updates it found although not every extension was checked', async () => {
        const fixture = createFixture();
        fixture.checkResult = false;
        fixture.outdatedIds = ['a.b'];
        await fixture.handler(VSXExtensionsCommands.CHECK_FOR_UPDATES.id).execute();
        expect(fixture.warnings).to.deep.equal(['Could not check all extensions for updates.']);
        expect(fixture.search.query).to.equal('@outdated');
    });

    it('Check for Extension Updates shows the outdated section otherwise', async () => {
        const fixture = createFixture();
        fixture.outdatedIds = ['a.b'];
        await fixture.handler(VSXExtensionsCommands.CHECK_FOR_UPDATES.id).execute();
        expect(fixture.search.query).to.equal('@outdated');
        expect(fixture.infos).to.deep.equal([]);
        expect(fixture.warnings).to.deep.equal([]);
    });

    it('Show Outdated Extensions shows the outdated section', async () => {
        const fixture = createFixture();
        await fixture.handler(VSXExtensionsCommands.SHOW_OUTDATED.id).execute();
        expect(fixture.search.query).to.equal('@outdated');
    });

    it('Update All Extensions updates every outdated extension and continues after a failure', async () => {
        const fixture = createFixture();
        fixture.outdatedIds = ['a.b', 'missing.ext', 'c.d', 'e.f'];
        fixture.failing.add('c.d');
        await fixture.handler(VSXExtensionsCommands.UPDATE_ALL.id).execute();
        expect(fixture.attempted).to.deep.equal(['a.b', 'c.d', 'e.f']);
    });

    it('Update All Extensions is disabled when nothing is outdated', () => {
        const fixture = createFixture();
        const handler = fixture.handler(VSXExtensionsCommands.UPDATE_ALL.id);
        expect(handler.isEnabled!()).to.equal(false);
        fixture.outdatedIds = ['a.b'];
        expect(handler.isEnabled!()).to.equal(true);
    });
});
