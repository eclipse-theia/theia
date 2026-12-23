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

import { injectable, inject, postConstruct } from '@theia/core/shared/inversify';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { OutputChannelManager } from '@theia/output/lib/browser/output-channel';
import { MAIN_RPC_CONTEXT, OutputChannelRegistryExt, OutputChannelRegistryMain, PluginInfo } from '../../common/plugin-api-rpc.js';
import { RPCProtocol } from '../../common/rpc-protocol.js';

@injectable()
export class OutputChannelRegistryMainImpl implements OutputChannelRegistryMain, Disposable {

    @inject(OutputChannelManager)
    protected readonly outputChannelManager: OutputChannelManager;

    @inject(RPCProtocol)
    protected readonly rpc: RPCProtocol;

    protected proxy: OutputChannelRegistryExt;

    /**
     * The names of the log channels created by the plugin host, whose log level changes are forwarded to it.
     */
    protected readonly logChannelNames = new Set<string>();

    protected readonly toDispose = new DisposableCollection();

    @postConstruct()
    protected init(): void {
        this.proxy = this.rpc.getProxy(MAIN_RPC_CONTEXT.OUTPUT_CHANNEL_REGISTRY_EXT);
        this.toDispose.push(this.outputChannelManager.onDidChangeGlobalLogLevel(logLevel => this.proxy.$setGlobalLogLevel(logLevel)));
        this.toDispose.push(this.outputChannelManager.onDidChangeChannelLogLevel(channel => {
            if (this.logChannelNames.has(channel.name)) {
                this.proxy.$setLogLevel(channel.name, channel.logLevel);
            }
        }));
        this.toDispose.push(this.outputChannelManager.onChannelAdded(({ name }) => {
            if (this.logChannelNames.has(name)) {
                this.outputChannelManager.getChannel(name).markAsLogChannel();
            }
        }));
        this.toDispose.push(this.outputChannelManager.onChannelDeleted(({ name }) => {
            if (this.logChannelNames.has(name)) {
                this.proxy.$setLogLevel(name, undefined);
            }
        }));
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    $append(name: string, text: string, pluginInfo: PluginInfo): PromiseLike<void> {
        if (text) {
            this.outputChannelManager.getChannel(name).append(text);
        }
        return Promise.resolve();
    }

    $clear(name: string): PromiseLike<void> {
        this.outputChannelManager.getChannel(name).clear();
        return Promise.resolve();
    }

    $dispose(name: string): PromiseLike<void> {
        this.logChannelNames.delete(name);
        this.outputChannelManager.deleteChannel(name);
        return Promise.resolve();
    }

    async $reveal(name: string, preserveFocus: boolean): Promise<void> {
        this.outputChannelManager.getChannel(name).show({ preserveFocus });
    }

    $close(name: string): PromiseLike<void> {
        this.outputChannelManager.getChannel(name).hide();
        return Promise.resolve();
    }

    async $registerLogChannel(name: string): Promise<void> {
        this.logChannelNames.add(name);
        const channel = this.outputChannelManager.getChannel(name);
        channel.markAsLogChannel();
        this.proxy.$setLogLevel(name, channel.logLevel);
    }

}
