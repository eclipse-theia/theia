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
// `output-contribution` pulls in Monaco, which touches `document` at module-load time.
const disableJSDOM = enableJSDOM();
import { expect } from 'chai';
import { Command, CommandHandler, CommandRegistry } from '@theia/core/lib/common/command';
import { Event } from '@theia/core/lib/common/event';
import { QuickPickService } from '@theia/core/lib/common/quick-pick-service';
import { OutputPreferences } from '../common/output-preferences.js';
import { OutputUri } from '../common/output-uri.js';
import { OutputChannel, OutputChannelLogLevel, OutputChannelManager } from './output-channel.js';
import { OutputCommands } from './output-commands.js';
import { OutputContribution } from './output-contribution.js';
import { OutputResource } from './output-resource.js';
disableJSDOM();

interface TestQuickPickItem {
    label: string;
    description?: string;
    value?: unknown;
}

/** Picks an item of a quick pick, `undefined` cancels it. */
type TestPick = (items: TestQuickPickItem[]) => TestQuickPickItem | undefined;

class TestOutputChannelManager extends OutputChannelManager {

    protected override readonly preferences = {
        'output.maxChannelHistory': 1000,
        onPreferenceChanged: Event.None
    } as unknown as OutputPreferences;

    override getChannel(name: string): OutputChannel {
        let channel = this.channels.get(name);
        if (!channel) {
            // the text model is not needed for the log levels
            channel = this.createChannel({ uri: OutputUri.create(name), dispose: () => { } } as unknown as OutputResource);
            this.channels.set(name, channel);
        }
        return channel;
    }

}

class TestOutputContribution extends OutputContribution {

    constructor(outputChannelManager: OutputChannelManager, quickPickService: QuickPickService) {
        super();
        Object.assign(this, { outputChannelManager, quickPickService });
    }

}

describe('OutputContribution', () => {

    let manager: OutputChannelManager;
    let picks: TestPick[];
    let shownItems: TestQuickPickItem[][];
    let setLogLevel: () => Promise<void>;

    const pickValue = (value: unknown): TestPick => items => items.find(item => item.value === value);
    const cancel: TestPick = () => undefined;

    const createLogChannel = (name: string): OutputChannel => {
        const channel = manager.getChannel(name);
        channel.markAsLogChannel();
        return channel;
    };

    beforeEach(() => {
        manager = new TestOutputChannelManager();
        picks = [];
        shownItems = [];
        const quickPickService = {
            show: async (items: TestQuickPickItem[]) => {
                shownItems.push(items);
                return picks.shift()!(items);
            }
        } as unknown as QuickPickService;
        const handlers = new Map<string, CommandHandler>();
        const contribution = new TestOutputContribution(manager, quickPickService);
        contribution.registerCommands({
            registerCommand: (command: Command, handler: CommandHandler) => { handlers.set(command.id, handler); }
        } as unknown as CommandRegistry);
        setLogLevel = async () => handlers.get(OutputCommands.SET_LOG_LEVEL.id)!.execute();
    });

    it('should set the global log level', async () => {
        const channel = createLogChannel('log');
        picks.push(pickValue(OutputChannelLogLevel.Debug));
        await setLogLevel();
        expect(manager.globalLogLevel).to.equal(OutputChannelLogLevel.Debug);
        expect(channel.logLevel).to.be.undefined;
        expect(shownItems).to.have.length(1);
    });

    it('should offer the log channels only, sorted by name', async () => {
        manager.getChannel('plain');
        const second = createLogChannel('b');
        const first = createLogChannel('a');
        picks.push(cancel);
        await setLogLevel();
        const channels = shownItems[0].map(item => item.value).filter(value => value instanceof OutputChannel);
        expect(channels).to.deep.equal([first, second]);
    });

    it('should set the own log level of a log channel', async () => {
        const channel = createLogChannel('log');
        picks.push(pickValue(channel), pickValue(OutputChannelLogLevel.Trace));
        await setLogLevel();
        expect(channel.logLevel).to.equal(OutputChannelLogLevel.Trace);
        expect(manager.globalLogLevel).to.equal(OutputChannelLogLevel.Info);
    });

    it('should set the own log level Off of a log channel', async () => {
        const channel = createLogChannel('log');
        picks.push(pickValue(channel), pickValue(OutputChannelLogLevel.Off));
        await setLogLevel();
        expect(channel.logLevel).to.equal(OutputChannelLogLevel.Off);
    });

    it('should let a log channel follow the global log level when that level is picked for it', async () => {
        const channel = createLogChannel('log');
        channel.logLevel = OutputChannelLogLevel.Trace;
        picks.push(pickValue(channel), pickValue(OutputChannelLogLevel.Info));
        await setLogLevel();
        expect(channel.logLevel).to.be.undefined;
        manager.globalLogLevel = OutputChannelLogLevel.Error;
        expect(manager.getLogLevel(channel)).to.equal(OutputChannelLogLevel.Error);
    });

    it('should keep the log levels when a quick pick is cancelled', async () => {
        const channel = createLogChannel('log');
        channel.logLevel = OutputChannelLogLevel.Trace;
        picks.push(cancel);
        await setLogLevel();
        picks.push(pickValue(channel), cancel);
        await setLogLevel();
        expect(channel.logLevel).to.equal(OutputChannelLogLevel.Trace);
        expect(manager.globalLogLevel).to.equal(OutputChannelLogLevel.Info);
    });

    it('should mark the current log level in the quick picks', async () => {
        const channel = createLogChannel('log');
        channel.logLevel = OutputChannelLogLevel.Trace;
        picks.push(pickValue(channel), cancel);
        await setLogLevel();
        const marked = (items: TestQuickPickItem[]): unknown[] => items.filter(item => item.label.startsWith('$(check) ')).map(item => item.value);
        expect(marked(shownItems[0])).to.deep.equal([OutputChannelLogLevel.Info]);
        expect(marked(shownItems[1])).to.deep.equal([OutputChannelLogLevel.Trace]);
        expect(shownItems[0].find(item => item.value === channel)!.description).to.equal('Trace');
    });

});
