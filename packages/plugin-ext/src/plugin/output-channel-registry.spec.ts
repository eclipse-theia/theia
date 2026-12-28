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

import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { OutputChannelRegistryMain, PluginInfo } from '../common/plugin-api-rpc.js';
import { ProxyIdentifier, RPCProtocol } from '../common/rpc-protocol.js';
import { OutputChannelRegistryExtImpl } from './output-channel-registry.js';
import { LogLevel } from './types-impl.js';

describe('OutputChannelRegistryExtImpl', () => {

    const pluginInfo: PluginInfo = { id: 'test.plugin', name: 'Test Plugin' };
    let registeredLogChannels: string[];
    let disposedChannels: string[];
    let registry: OutputChannelRegistryExtImpl;

    const proxy = {
        $append: async () => { },
        $clear: async () => { },
        $dispose: async (name: string) => { disposedChannels.push(name); },
        $reveal: async () => { },
        $close: async () => { },
        $registerLogChannel: async (name: string) => { registeredLogChannels.push(name); }
    } as OutputChannelRegistryMain;

    const rpc = {
        getProxy<T>(_proxyId: ProxyIdentifier<T>): T {
            return proxy as unknown as T;
        }
    } as RPCProtocol;

    beforeEach(() => {
        registeredLogChannels = [];
        disposedChannels = [];
        const container = new Container();
        container.bind(RPCProtocol).toConstantValue(rpc);
        container.bind(OutputChannelRegistryExtImpl).toSelf();
        registry = container.get(OutputChannelRegistryExtImpl);
    });

    it('should register log channels with the main side', () => {
        registry.createOutputChannel('plain', pluginInfo);
        registry.createOutputChannel('log', pluginInfo, { log: true });
        expect(registeredLogChannels).to.deep.equal(['log']);
    });

    it('should create a new log channel for each call and register the name once', () => {
        const first = registry.createOutputChannel('log', pluginInfo, { log: true });
        const second = registry.createOutputChannel('log', pluginInfo, { log: true });
        expect(second).to.not.equal(first);
        expect(registeredLogChannels).to.deep.equal(['log']);
    });

    it('should set the log level of all channels of a name', () => {
        const first = registry.createOutputChannel('log', pluginInfo, { log: true });
        const second = registry.createOutputChannel('log', pluginInfo, { log: true });
        registry.$setLogLevel('log', LogLevel.Error);
        expect(first.logLevel).to.equal(LogLevel.Error);
        expect(second.logLevel).to.equal(LogLevel.Error);
    });

    it('should create a further channel of a name with the log level of the existing ones', () => {
        registry.createOutputChannel('log', pluginInfo, { log: true });
        registry.$setLogLevel('log', LogLevel.Trace);
        const second = registry.createOutputChannel('log', pluginInfo, { log: true });
        expect(second.logLevel).to.equal(LogLevel.Trace);
    });

    it('should keep the other channels of a name usable when one is disposed', () => {
        const previous = registry.createOutputChannel('log', pluginInfo, { log: true });
        const next = registry.createOutputChannel('log', pluginInfo, { log: true });
        registry.$setLogLevel('log', LogLevel.Trace);
        previous.dispose();
        expect(() => previous.info('message')).to.throw();
        expect(() => next.info('message')).to.not.throw();
        expect(next.logLevel).to.equal(LogLevel.Trace);
        registry.$setLogLevel('log', LogLevel.Error);
        expect(next.logLevel).to.equal(LogLevel.Error);
        expect(previous.logLevel).to.equal(LogLevel.Trace);
    });

    it('should dispose the channel of the main side with the last channel of a name', () => {
        const previous = registry.createOutputChannel('log', pluginInfo, { log: true });
        const next = registry.createOutputChannel('log', pluginInfo, { log: true });
        previous.dispose();
        previous.dispose();
        expect(disposedChannels).to.deep.equal([]);
        next.dispose();
        expect(disposedChannels).to.deep.equal(['log']);
        expect(registeredLogChannels).to.deep.equal(['log']);
    });

    it('should dispose the channel of the main side with the last channel of a name, whether log channel or not', () => {
        const plain = registry.createOutputChannel('shared', pluginInfo);
        const otherPlain = registry.createOutputChannel('shared', pluginInfo);
        const log = registry.createOutputChannel('shared', pluginInfo, { log: true });
        plain.dispose();
        plain.dispose();
        otherPlain.dispose();
        expect(disposedChannels).to.deep.equal([]);
        expect(() => plain.append('text')).to.throw();
        expect(() => log.info('message')).to.not.throw();
        log.dispose();
        expect(disposedChannels).to.deep.equal(['shared']);
    });

    it('should register a log channel that is created after another channel of its name', () => {
        registry.createOutputChannel('shared', pluginInfo);
        registry.createOutputChannel('shared', pluginInfo, { log: true });
        registry.createOutputChannel('shared', pluginInfo, { log: true });
        expect(registeredLogChannels).to.deep.equal(['shared']);
    });

    it('should register a log channel again when the ones before were disposed and another channel of its name is left', () => {
        registry.createOutputChannel('shared', pluginInfo);
        registry.createOutputChannel('shared', pluginInfo, { log: true }).dispose();
        registry.$setLogLevel('shared', LogLevel.Trace);
        const log = registry.createOutputChannel('shared', pluginInfo, { log: true });
        expect(disposedChannels).to.deep.equal([]);
        expect(registeredLogChannels).to.deep.equal(['shared', 'shared']);
        // the channel of the main side still exists, and so does its own log level
        expect(log.logLevel).to.equal(LogLevel.Trace);
    });

    it('should register a log channel again when it is created after all of its name were disposed', () => {
        registry.createOutputChannel('log', pluginInfo, { log: true }).dispose();
        registry.createOutputChannel('log', pluginInfo, { log: true });
        expect(registeredLogChannels).to.deep.equal(['log', 'log']);
    });

    it('should create log channels with the global log level', () => {
        registry.$setGlobalLogLevel(LogLevel.Debug);
        const channel = registry.createOutputChannel('log', pluginInfo, { log: true });
        expect(channel.logLevel).to.equal(LogLevel.Debug);
    });

    it('should fire onDidChangeGlobalLogLevel only when the level changes', () => {
        const events: LogLevel[] = [];
        registry.onDidChangeGlobalLogLevel(level => events.push(level));
        registry.$setGlobalLogLevel(LogLevel.Info);
        registry.$setGlobalLogLevel(LogLevel.Trace);
        expect(events).to.deep.equal([LogLevel.Trace]);
        expect(registry.globalLogLevel).to.equal(LogLevel.Trace);
    });

    it('should apply the global log level it is initialized with like one it is sent', () => {
        const events: LogLevel[] = [];
        registry.onDidChangeGlobalLogLevel(level => events.push(level));
        registry.setGlobalLogLevel(LogLevel.Debug);
        registry.$setGlobalLogLevel(LogLevel.Debug);
        expect(events).to.deep.equal([LogLevel.Debug]);
        expect(registry.createOutputChannel('log', pluginInfo, { log: true }).logLevel).to.equal(LogLevel.Debug);
    });

    it('should let the channels without an own log level follow the global one', () => {
        const following = registry.createOutputChannel('following', pluginInfo, { log: true });
        const own = registry.createOutputChannel('own', pluginInfo, { log: true });
        const events: LogLevel[] = [];
        following.onDidChangeLogLevel(level => events.push(level));
        registry.$setLogLevel('own', LogLevel.Error);
        registry.$setGlobalLogLevel(LogLevel.Debug);
        expect(following.logLevel).to.equal(LogLevel.Debug);
        expect(own.logLevel).to.equal(LogLevel.Error);
        expect(events).to.deep.equal([LogLevel.Debug]);
    });

    it('should let a channel follow the global log level again when its own one is removed', () => {
        const channel = registry.createOutputChannel('log', pluginInfo, { log: true });
        registry.$setLogLevel('log', LogLevel.Trace);
        registry.$setGlobalLogLevel(LogLevel.Warning);
        registry.$setLogLevel('log', undefined);
        expect(channel.logLevel).to.equal(LogLevel.Warning);
    });

    it('should create a channel with the own log level that was set for its name before', () => {
        registry.$setLogLevel('log', LogLevel.Trace);
        expect(registry.createOutputChannel('log', pluginInfo, { log: true }).logLevel).to.equal(LogLevel.Trace);
    });

    it('should forget the own log level of a name with its last channel', () => {
        const channel = registry.createOutputChannel('log', pluginInfo, { log: true });
        registry.$setLogLevel('log', LogLevel.Trace);
        channel.dispose();
        expect(registry.createOutputChannel('log', pluginInfo, { log: true }).logLevel).to.equal(LogLevel.Info);
    });

    it('should set the log level of a channel by name', () => {
        const channel = registry.createOutputChannel('log', pluginInfo, { log: true });
        registry.$setLogLevel('log', LogLevel.Error);
        expect(channel.logLevel).to.equal(LogLevel.Error);
    });

    it('should no longer update a disposed channel', () => {
        const channel = registry.createOutputChannel('log', pluginInfo, { log: true });
        channel.dispose();
        registry.$setLogLevel('log', LogLevel.Error);
        expect(channel.logLevel).to.equal(LogLevel.Info);
    });

});
