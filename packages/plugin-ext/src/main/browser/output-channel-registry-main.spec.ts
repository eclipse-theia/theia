// *****************************************************************************
// Copyright (C) 2026 Kevin Gruber and others.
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
// `output-channel` transitively pulls in Monaco, which touches `document` at module-load time.
const disableJSDOM = enableJSDOM();
import { expect } from 'chai';
import { CommandService } from '@theia/core/lib/common/command';
import { Emitter } from '@theia/core/lib/common/event';
import { Container } from '@theia/core/shared/inversify';
import { OutputChannelLogLevel, OutputChannelManager } from '@theia/output/lib/browser/output-channel';
import { OutputCommands } from '@theia/output/lib/browser/output-commands';
import { PluginInfo } from '../../common/plugin-api-rpc.js';
import { RPCProtocol } from '../../common/rpc-protocol.js';
import { OutputChannelRegistryMainImpl } from './output-channel-registry-main.js';

after(() => disableJSDOM());

class FakeOutputChannel {

    text = '';
    logLevel: OutputChannelLogLevel | undefined;
    isLogChannel = false;

    constructor(readonly name: string) { }

    append(text: string): void {
        this.text += text;
    }

    markAsLogChannel(): void {
        this.isLogChannel = true;
    }
}

describe('OutputChannelRegistryMainImpl', () => {

    const pluginInfo: PluginInfo = { id: 'test.plugin', name: 'Test Plugin' };

    let channels: Map<string, FakeOutputChannel>;
    let createdChannels: string[];
    let forwardedLogLevels: [string, number][];
    let forwardedGlobalLogLevels: number[];
    let globalLogLevel: OutputChannelLogLevel;
    let globalLogLevelChanged: Emitter<OutputChannelLogLevel>;
    let channelAdded: Emitter<{ name: string }>;
    let channelDeleted: Emitter<{ name: string }>;
    let channelLogLevelChanged: Emitter<FakeOutputChannel>;
    let registry: OutputChannelRegistryMainImpl;

    const getChannel = (name: string): FakeOutputChannel => {
        let channel = channels.get(name);
        if (!channel) {
            channel = new FakeOutputChannel(name);
            channels.set(name, channel);
            createdChannels.push(name);
            channelAdded.fire(channel);
        }
        return channel;
    };

    const deleteChannel = (name: string): void => {
        if (channels.delete(name)) {
            channelDeleted.fire({ name });
        }
    };

    /** Lets the commands run, which the fake command service executes asynchronously like the real one. */
    const commandsExecuted = (): Promise<void> => new Promise(resolve => setTimeout(resolve));

    beforeEach(() => {
        channels = new Map();
        createdChannels = [];
        forwardedLogLevels = [];
        forwardedGlobalLogLevels = [];
        globalLogLevel = OutputChannelLogLevel.Info;
        globalLogLevelChanged = new Emitter();
        channelAdded = new Emitter();
        channelDeleted = new Emitter();
        channelLogLevelChanged = new Emitter();

        const container = new Container();
        container.bind(OutputChannelManager).toConstantValue({
            get globalLogLevel(): OutputChannelLogLevel { return globalLogLevel; },
            onDidChangeGlobalLogLevel: globalLogLevelChanged.event,
            onDidChangeChannelLogLevel: channelLogLevelChanged.event,
            onChannelAdded: channelAdded.event,
            onChannelDeleted: channelDeleted.event,
            getChannel,
            deleteChannel,
            getLogLevel: (channel: FakeOutputChannel) => channel.logLevel ?? globalLogLevel
        } as unknown as OutputChannelManager);
        container.bind(CommandService).toConstantValue({
            // the handlers do what the ones of the `OutputContribution` do
            executeCommand: async (commandId: string, { name, text }: { name: string, text?: string }) => {
                await Promise.resolve();
                if (commandId === OutputCommands.APPEND.id) {
                    getChannel(name).append(text!);
                } else if (commandId === OutputCommands.DISPOSE.id) {
                    deleteChannel(name);
                }
            }
        } as unknown as CommandService);
        container.bind(RPCProtocol).toConstantValue({
            getProxy<T>(_proxyId: unknown): T {
                return {
                    $setGlobalLogLevel: (logLevel: number) => { forwardedGlobalLogLevels.push(logLevel); },
                    $setLogLevel: (name: string, logLevel: number) => { forwardedLogLevels.push([name, logLevel]); }
                } as unknown as T;
            }
        } as RPCProtocol);
        container.bind(OutputChannelRegistryMainImpl).toSelf();
        registry = container.get(OutputChannelRegistryMainImpl);
    });

    it('should not send the global log level on construction, the plugin host gets it through $init', () => {
        expect(forwardedGlobalLogLevels).to.be.empty;
    });

    it('should send every change of the global log level to the plugin host', () => {
        globalLogLevelChanged.fire(OutputChannelLogLevel.Debug);
        globalLogLevelChanged.fire(OutputChannelLogLevel.Trace);
        expect(forwardedGlobalLogLevels).to.deep.equal([OutputChannelLogLevel.Debug, OutputChannelLogLevel.Trace]);
    });

    it('should delete a channel after the output that was appended before', async () => {
        registry.$append('channel', 'text', pluginInfo);
        registry.$dispose('channel');
        await commandsExecuted();
        expect(createdChannels).to.deep.equal(['channel']);
        expect(channels.has('channel')).to.be.false;
    });

    it('should mark a registered channel as log channel', async () => {
        await registry.$registerLogChannel('log');
        expect(channels.get('log')!.isLogChannel).to.be.true;
    });

    it('should keep the log flag of a channel that is registered again right after it was disposed', async () => {
        await registry.$registerLogChannel('log');
        registry.$dispose('log');
        registry.$registerLogChannel('log');
        await commandsExecuted();
        // the dispose deleted the channel after it was registered again, the next output creates it
        expect(channels.has('log')).to.be.false;
        registry.$append('log', 'text', pluginInfo);
        await commandsExecuted();
        expect(channels.get('log')!.isLogChannel).to.be.true;
    });

    it('should not mark a channel as log channel that is created again after it was disposed', async () => {
        await registry.$registerLogChannel('log');
        registry.$dispose('log');
        registry.$append('log', 'text', pluginInfo);
        await commandsExecuted();
        expect(channels.get('log')!.isLogChannel).to.be.false;
    });

    it('should reset the log level of the plugin host when a log channel is deleted that it still uses', async () => {
        await registry.$registerLogChannel('log');
        const channel = getChannel('log');
        channel.logLevel = OutputChannelLogLevel.Trace;
        channelLogLevelChanged.fire(channel);
        forwardedLogLevels = [];

        // e.g. the user disposes the channel in the output view, the plugin host is not involved
        deleteChannel('log');
        expect(forwardedLogLevels).to.deep.equal([['log', OutputChannelLogLevel.Info]]);

        registry.$append('log', 'text', pluginInfo);
        await commandsExecuted();
        expect(channels.get('log')!.isLogChannel).to.be.true;
        expect(channels.get('log')!.logLevel).to.be.undefined;
    });

    it('should send the global log level that changed while a log channel was deleted when it is created again', async () => {
        await registry.$registerLogChannel('log');
        deleteChannel('log');
        globalLogLevel = OutputChannelLogLevel.Debug;
        globalLogLevelChanged.fire(globalLogLevel);
        forwardedLogLevels = [];

        registry.$append('log', 'text', pluginInfo);
        await commandsExecuted();
        expect(forwardedLogLevels).to.deep.equal([['log', OutputChannelLogLevel.Debug]]);
    });

    it('should reset the log level of a channel that is registered again right after it was disposed', async () => {
        await registry.$registerLogChannel('log');
        getChannel('log').logLevel = OutputChannelLogLevel.Trace;
        forwardedLogLevels = [];
        registry.$dispose('log');
        registry.$registerLogChannel('log');
        await commandsExecuted();
        // the new channel of the plugin host got the level of the channel that was about to be deleted, and is reset with its deletion
        expect(forwardedLogLevels).to.deep.equal([['log', OutputChannelLogLevel.Trace], ['log', OutputChannelLogLevel.Info]]);
    });

    it('should not reset the log level of the plugin host when it disposed the channel itself', async () => {
        await registry.$registerLogChannel('log');
        forwardedLogLevels = [];
        registry.$dispose('log');
        await commandsExecuted();
        expect(forwardedLogLevels).to.be.empty;
    });

    it('should forward the log level of a log channel until it is disposed', async () => {
        await registry.$registerLogChannel('log');
        const channel = getChannel('log');
        channel.logLevel = OutputChannelLogLevel.Trace;
        channelLogLevelChanged.fire(channel);
        expect(forwardedLogLevels).to.deep.include(['log', OutputChannelLogLevel.Trace]);

        registry.$dispose('log');
        forwardedLogLevels = [];
        channelLogLevelChanged.fire(channel);
        expect(forwardedLogLevels).to.be.empty;
    });

});
