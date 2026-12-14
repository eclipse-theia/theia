// *****************************************************************************
// Copyright (C) 2019 Red Hat, Inc. and others.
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
import { Plugin, PLUGIN_RPC_CONTEXT, TimelineCommandArg, TimelineExt, TimelineMain } from '../common/index.js';
import { RPCProtocol } from '../common/rpc-protocol.js';
import { Disposable, ThemeIcon, TimelineTriggerKind, URI } from './types-impl.js';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { CommandRegistryImpl } from './command-registry.js';
import type {
    InternalTimelineOptions,
    Timeline,
    TimelineItem,
    TimelineOptions
} from '@theia/timeline/lib/common/timeline-model';
import * as theia from '@theia/plugin';
import { CancellationToken } from '@theia/core/lib/common/cancellation';
import { Utils } from '@theia/core/shared/vscode-uri';
import { UriComponents } from '../common/uri-components.js';
import { convertIconPath } from './type-converters.js';
import { PluginIconPath } from './plugin-icon-path.js';

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Shape of a timeline provider of the former proposed API, which defined its `id` and `label` and signaled changes with `onDidChange`.
 */
interface LegacyTimelineProvider {
    readonly onDidChange?: theia.Event<{ uri?: theia.Uri; reset?: boolean } | undefined>;
}

/**
 * Shape of a timeline result of the former proposed API, which returned the cursor in `paging`.
 */
interface LegacyTimeline {
    readonly paging?: { readonly cursor: string | undefined };
}

interface RegisteredTimelineProvider {
    readonly id: string;
    provideTimeline(uri: URI | undefined, options: TimelineOptions, internalOptions?: InternalTimelineOptions): Promise<Timeline | undefined>;
}

export class TimelineExtImpl implements TimelineExt {
    declare readonly _serviceBrand: undefined;

    private readonly proxy: TimelineMain;
    private readonly providers = new Map<string, RegisteredTimelineProvider>();
    private readonly workspaceProviders = new Map<string, RegisteredTimelineProvider>();

    /** Items by provider id, by URI of the timeline (`undefined` for the workspace timeline), by handle. */
    private readonly itemsBySourceAndUriMap = new Map<string, Map<string | undefined, Map<string, theia.TimelineItem>>>();

    constructor(readonly rpc: RPCProtocol, private readonly commands: CommandRegistryImpl) {
        this.proxy = rpc.getProxy(PLUGIN_RPC_CONTEXT.TIMELINE_MAIN);

        commands.registerArgumentProcessor({
            processArgument: arg => {
                if (!TimelineCommandArg.is(arg)) {
                    return arg;
                } else {
                    return this.itemsBySourceAndUriMap.get(arg.source)?.get(arg.uri || undefined)?.get(arg.timelineHandle);
                }
            }
        });
    }

    async $getTimeline(id: string, uri: UriComponents, options: TimelineOptions, internalOptions?: InternalTimelineOptions): Promise<Timeline | undefined> {
        return this.providers.get(id)?.provideTimeline(URI.revive(uri), options, internalOptions);
    }

    async $getWorkspaceTimeline(id: string, options: TimelineOptions, internalOptions?: InternalTimelineOptions): Promise<Timeline | undefined> {
        return this.workspaceProviders.get(id)?.provideTimeline(undefined, options, internalOptions);
    }

    registerTimelineProvider(plugin: Plugin, id: string, label: string, scheme: string | readonly string[], provider: theia.TimelineProvider): Disposable {
        if (this.providers.has(id)) {
            throw new Error(`Timeline Provider ${id} already exists.`);
        }
        const toDispose = new DisposableCollection();
        const fireChanged = (uri: theia.Uri | undefined, reset = true) => this.proxy.$fireTimelineChanged({ id, uri, reset });
        if (provider.onDidChangeTimeline) {
            toDispose.push(provider.onDidChangeTimeline(e => {
                if (Array.isArray(e)) {
                    e.forEach(uri => fireChanged(uri));
                } else {
                    fireChanged(e as theia.Uri | undefined);
                }
            }));
        } else {
            const legacyOnDidChange = (provider as LegacyTimelineProvider).onDidChange;
            if (legacyOnDidChange) {
                toDispose.push(legacyOnDidChange(e => fireChanged(e?.uri, e?.reset ?? true)));
            }
        }

        const ownsCacheKey = (uri: string | undefined) => uri !== undefined;
        this.providers.set(id, this.createRegisteredProvider(plugin, id, ownsCacheKey, toDispose,
            (uri, options, token) => provider.provideTimeline(uri!, options, token)));
        this.proxy.$registerTimelineProvider({ id, label, scheme: typeof scheme === 'string' ? scheme : [...scheme] });

        return Disposable.create(() => {
            this.clearItems(id, ownsCacheKey);
            this.providers.delete(id);
            this.proxy.$unregisterTimelineProvider(id);
            toDispose.dispose();
        });
    }

    registerWorkspaceTimelineProvider(plugin: Plugin, id: string, label: string, provider: theia.WorkspaceTimelineProvider): Disposable {
        if (this.workspaceProviders.has(id)) {
            throw new Error(`Workspace Timeline Provider ${id} already exists.`);
        }
        const toDispose = new DisposableCollection();
        if (provider.onDidChangeWorkspaceTimeline) {
            toDispose.push(provider.onDidChangeWorkspaceTimeline(() =>
                this.proxy.$fireTimelineChanged({ id, uri: undefined, reset: true, workspace: true })));
        }

        const ownsCacheKey = (uri: string | undefined) => uri === undefined;
        this.workspaceProviders.set(id, this.createRegisteredProvider(plugin, id, ownsCacheKey, toDispose,
            (_uri, options, token) => provider.provideWorkspaceTimeline(options, token)));
        this.proxy.$registerWorkspaceTimelineProvider({ id, label });

        return Disposable.create(() => {
            this.clearItems(id, ownsCacheKey);
            this.workspaceProviders.delete(id);
            this.proxy.$unregisterWorkspaceTimelineProvider(id);
            toDispose.dispose();
        });
    }

    private createRegisteredProvider(
        plugin: Plugin,
        id: string,
        ownsCacheKey: (uri: string | undefined) => boolean,
        toDispose: DisposableCollection,
        provide: (uri: URI | undefined, options: theia.TimelineOptions, token: CancellationToken) => theia.ProviderResult<theia.Timeline>
    ): RegisteredTimelineProvider {
        let commandDisposables = new DisposableCollection();
        toDispose.push(Disposable.create(() => commandDisposables.dispose()));
        return {
            id,
            provideTimeline: async (uri, options, internalOptions) => {
                if (internalOptions?.resetCache) {
                    commandDisposables.dispose();
                    commandDisposables = new DisposableCollection();
                    // all commands of the provider are disposed, so drop all of its cached items
                    this.clearItems(id, ownsCacheKey);
                }

                const result = await provide(uri, this.toTimelineOptions(options), CancellationToken.None);
                if (!result) {
                    return undefined;
                }

                const convertItem = this.convertTimelineItem(plugin, id, uri, commandDisposables, internalOptions);
                return {
                    source: id,
                    items: result.items.map(convertItem),
                    paging: { cursor: result.cursor ?? (result as LegacyTimeline).paging?.cursor }
                };
            }
        };
    }

    private toTimelineOptions(options: TimelineOptions): theia.TimelineOptions {
        return {
            cursor: options.cursor,
            limit: typeof options.limit === 'number' ? options.limit : undefined,
            triggerKind: options.triggerKind ?? TimelineTriggerKind.Automatic
        };
    }

    private clearItems(source: string, uriFilter: (uri: string | undefined) => boolean): void {
        const itemsByUri = this.itemsBySourceAndUriMap.get(source);
        if (itemsByUri) {
            for (const uri of [...itemsByUri.keys()]) {
                if (uriFilter(uri)) {
                    itemsByUri.delete(uri);
                }
            }
        }
    }

    private convertTimelineItem(
        plugin: Plugin, source: string, uri: URI | undefined, disposables: DisposableCollection, options?: InternalTimelineOptions
    ): (item: theia.TimelineItem) => TimelineItem {
        let items: Map<string, theia.TimelineItem> | undefined;
        if (options?.cacheResults) {
            let itemsByUri = this.itemsBySourceAndUriMap.get(source);
            if (itemsByUri === undefined) {
                itemsByUri = new Map();
                this.itemsBySourceAndUriMap.set(source, itemsByUri);
            }

            const uriKey = uri?.toString();
            items = itemsByUri.get(uriKey);
            if (items === undefined) {
                items = new Map();
                itemsByUri.set(uriKey, items);
            }
        }

        return (item: theia.TimelineItem): TimelineItem => {
            const { iconPath, resourceUri, label, command, ...props } = item;

            const handle = `${source}|${item.id ?? item.timestamp}`;
            if (items) {
                items.set(handle, item);
            }

            const themeIcon = ThemeIcon.get(iconPath);
            // Without a label, the item represents its resource: label and icon are derived from it
            const representsResource = !label && !!resourceUri;
            const resourceIconKind = representsResource && (!iconPath || themeIcon?.id === ThemeIcon.File.id || themeIcon?.id === ThemeIcon.Folder.id)
                ? themeIcon?.id === ThemeIcon.Folder.id ? 'folder' : 'file'
                : undefined;
            return {
                ...props,
                label: label || (resourceUri ? Utils.basename(resourceUri) : ''),
                uri: uri?.toString(),
                resourceUri: resourceUri?.toString(),
                resourceIconKind,
                id: props.id ?? undefined,
                handle,
                source,
                command: command ? this.commands.converter.toSafeCommand(command, disposables) : undefined,
                icon: resourceIconKind ? undefined : themeIcon ?? PluginIconPath.toUrl(convertIconPath(iconPath), plugin)
            };
        };
    }
}
