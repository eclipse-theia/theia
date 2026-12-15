// *****************************************************************************
// Copyright (C) 2018 Red Hat, Inc. and others.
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

import * as theia from '@theia/plugin';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { PLUGIN_RPC_CONTEXT as Ext, OutputChannelRegistryExt, OutputChannelRegistryMain, PluginInfo } from '../common/plugin-api-rpc.js';
import { RPCProtocol } from '../common/rpc-protocol.js';
import { isObject } from '../common/types.js';
import { LogLevel } from './types-impl.js';
import { LogOutputChannelImpl } from './output-channel/log-output-channel.js';
import { OutputChannelImpl } from './output-channel/output-channel-item.js';

@injectable()
export class OutputChannelRegistryExtImpl implements OutputChannelRegistryExt {

    @inject(RPCProtocol)
    protected readonly rpc: RPCProtocol;

    proxy: OutputChannelRegistryMain;

    /**
     * The log channels by name. Each `createOutputChannel` call returns its own channel object,
     * so that disposing one does not close the others of the same name.
     */
    protected readonly logChannels = new Map<string, Set<LogOutputChannelImpl>>();

    /**
     * The own log levels of the log channels by name. A channel without one follows the global log level.
     */
    protected readonly logLevels = new Map<string, theia.LogLevel>();

    protected _globalLogLevel: theia.LogLevel = LogLevel.Info;
    protected readonly globalLogLevelChangeEmitter = new Emitter<theia.LogLevel>();
    readonly onDidChangeGlobalLogLevel: Event<theia.LogLevel> = this.globalLogLevelChangeEmitter.event;

    @postConstruct()
    protected init(): void {
        this.proxy = this.rpc.getProxy(Ext.OUTPUT_CHANNEL_REGISTRY_MAIN);
    }

    get globalLogLevel(): theia.LogLevel {
        return this._globalLogLevel;
    }

    createOutputChannel(name: string, pluginInfo: PluginInfo): theia.OutputChannel;
    createOutputChannel(name: string, pluginInfo: PluginInfo, options: { log: true; }): theia.LogOutputChannel;
    createOutputChannel(name: string, pluginInfo: PluginInfo, options?: { log: true; }): theia.OutputChannel | theia.LogOutputChannel {
        name = name.trim();
        if (!name) {
            throw new Error('illegal argument \'name\'. must not be falsy');
        }
        const isLogOutput = options && isObject(options);
        return isLogOutput
            ? this.doCreateLogOutputChannel(name, pluginInfo)
            : this.doCreateOutputChannel(name, pluginInfo);
    }

    private doCreateOutputChannel(name: string, pluginInfo: PluginInfo): OutputChannelImpl {
        return new OutputChannelImpl(name, this.proxy, pluginInfo);
    }

    private doCreateLogOutputChannel(name: string, pluginInfo: PluginInfo): LogOutputChannelImpl {
        let channels = this.logChannels.get(name);
        if (!channels) {
            channels = new Set();
            this.logChannels.set(name, channels);
        }
        const channel: LogOutputChannelImpl = new LogOutputChannelImpl(name, this.proxy, pluginInfo, this.getLogLevel(name), () => this.handleLogChannelDisposed(name, channel));
        channels.add(channel);
        if (channels.size === 1) {
            this.proxy.$registerLogChannel(name);
        }
        return channel;
    }

    protected handleLogChannelDisposed(name: string, channel: LogOutputChannelImpl): void {
        const channels = this.logChannels.get(name);
        if (channels?.delete(channel) && channels.size === 0) {
            this.logChannels.delete(name);
            this.logLevels.delete(name);
            this.proxy.$dispose(name);
        }
    }

    /**
     * The log level the log channels of the given name use: their own level, or the global one.
     */
    getLogLevel(name: string): theia.LogLevel {
        return this.logLevels.get(name) ?? this._globalLogLevel;
    }

    protected updateLogChannels(name: string): void {
        const logLevel = this.getLogLevel(name);
        for (const channel of this.logChannels.get(name) ?? []) {
            channel.setLogLevel(logLevel);
        }
    }

    $setLogLevel(channelName: string, logLevel: number | undefined): void {
        if (typeof logLevel === 'number') {
            this.logLevels.set(channelName, logLevel);
        } else {
            this.logLevels.delete(channelName);
        }
        this.updateLogChannels(channelName);
    }

    $setGlobalLogLevel(logLevel: number): void {
        this.setGlobalLogLevel(logLevel);
    }

    setGlobalLogLevel(logLevel: theia.LogLevel): void {
        if (this._globalLogLevel !== logLevel) {
            this._globalLogLevel = logLevel;
            this.globalLogLevelChangeEmitter.fire(logLevel);
            for (const name of this.logChannels.keys()) {
                this.updateLogChannels(name);
            }
        }
    }
}
