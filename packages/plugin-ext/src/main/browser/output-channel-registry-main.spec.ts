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
import { Emitter } from '@theia/core/lib/common/event';
import { Container } from '@theia/core/shared/inversify';
import { OutputChannelLogLevel, OutputChannelManager } from '@theia/output/lib/browser/output-channel';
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
    let forwardedLogLevels: [string, number | undefined][];
    let forwardedGlobalLogLevels: number[];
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

    beforeEach(() => {
        channels = new Map();
        createdChannels = [];
        forwardedLogLevels = [];
        forwardedGlobalLogLevels = [];
        globalLogLevelChanged = new Emitter();
        channelAdded = new Emitter();
        channelDeleted = new Emitter();
        channelLogLevelChanged = new Emitter();

        const container = new Container();
        container.bind(OutputChannelManager).toConstantValue({
            onDidChangeGlobalLogLevel: globalLogLevelChanged.event,
            onDidChangeChannelLogLevel: channelLogLevelChanged.event,
            onChannelAdded: channelAdded.event,
            onChannelDeleted: channelDeleted.event,
            getChannel,
            deleteChannel
        } as unknown as OutputChannelManager);
        container.bind(RPCProtocol).toConstantValue({
            getProxy<T>(_proxyId: unknown): T {
                return {
                    $setGlobalLogLevel: (logLevel: number) => { forwardedGlobalLogLevels.push(logLevel); },
                    $setLogLevel: (name: string, logLevel: number | undefined) => { forwardedLogLevels.push([name, logLevel]); }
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
        expect(forwardedLogLevels).to.be.empty;
    });

    it('should delete a channel after the output that was appended before', () => {
        registry.$append('channel', 'text', pluginInfo);
        expect(channels.get('channel')!.text).to.equal('text');
        registry.$dispose('channel');
        expect(createdChannels).to.deep.equal(['channel']);
        expect(channels.has('channel')).to.be.false;
    });

    it('should mark a registered channel as log channel and send that it has no own log level', () => {
        registry.$registerLogChannel('log');
        expect(channels.get('log')!.isLogChannel).to.be.true;
        expect(forwardedLogLevels).to.deep.equal([['log', undefined]]);
    });

    it('should send the own log level of a channel that exists when it is registered', () => {
        getChannel('log').logLevel = OutputChannelLogLevel.Trace;
        registry.$registerLogChannel('log');
        expect(forwardedLogLevels).to.deep.equal([['log', OutputChannelLogLevel.Trace]]);
    });

    it('should create a new log channel when it is registered again right after it was disposed', () => {
        registry.$registerLogChannel('log');
        getChannel('log').logLevel = OutputChannelLogLevel.Trace;
        forwardedLogLevels = [];
        registry.$dispose('log');
        registry.$registerLogChannel('log');
        expect(createdChannels).to.deep.equal(['log', 'log']);
        expect(channels.get('log')!.isLogChannel).to.be.true;
        expect(forwardedLogLevels).to.deep.equal([['log', undefined]]);
    });

    it('should not mark a channel as log channel that is created again after it was disposed', () => {
        registry.$registerLogChannel('log');
        registry.$dispose('log');
        registry.$append('log', 'text', pluginInfo);
        expect(channels.get('log')!.isLogChannel).to.be.false;
    });

    it('should send the own log level of a log channel when it changes, until the channel is disposed', () => {
        registry.$registerLogChannel('log');
        const channel = getChannel('log');
        forwardedLogLevels = [];
        channel.logLevel = OutputChannelLogLevel.Trace;
        channelLogLevelChanged.fire(channel);
        channel.logLevel = undefined;
        channelLogLevelChanged.fire(channel);
        expect(forwardedLogLevels).to.deep.equal([['log', OutputChannelLogLevel.Trace], ['log', undefined]]);

        registry.$dispose('log');
        forwardedLogLevels = [];
        channelLogLevelChanged.fire(channel);
        expect(forwardedLogLevels).to.be.empty;
    });

    it('should drop the own log level of a log channel that is deleted while the plugin host still uses it', () => {
        registry.$registerLogChannel('log');
        getChannel('log').logLevel = OutputChannelLogLevel.Trace;
        forwardedLogLevels = [];

        // e.g. the user disposes the channel in the output view, the plugin host is not involved
        deleteChannel('log');
        expect(forwardedLogLevels).to.deep.equal([['log', undefined]]);

        registry.$append('log', 'text', pluginInfo);
        expect(channels.get('log')!.isLogChannel).to.be.true;
        expect(channels.get('log')!.logLevel).to.be.undefined;
    });

    it('should not send a log level for a channel that the plugin host disposed itself', () => {
        registry.$registerLogChannel('log');
        forwardedLogLevels = [];
        registry.$dispose('log');
        expect(forwardedLogLevels).to.be.empty;
    });

});
