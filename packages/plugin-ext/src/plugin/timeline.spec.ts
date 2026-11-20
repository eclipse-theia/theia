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

import { Emitter } from '@theia/core/lib/common/event';
import * as chai from 'chai';
import * as theia from '@theia/plugin';
import type { TimelineChangeEvent, TimelineOptions } from '@theia/timeline/lib/common/timeline-model';
import { Plugin, PLUGIN_RPC_CONTEXT } from '../common/plugin-api-rpc.js';
import { ProxyIdentifier, RPCProtocol } from '../common/rpc-protocol.js';
import { CommandRegistryImpl } from './command-registry.js';
import { TimelineExtImpl } from './timeline.js';
import { ThemeIcon, TimelineItem, TimelineTriggerKind, URI } from './types-impl.js';

const expect = chai.expect;

describe('TimelineExtImpl', () => {

    const plugin = { model: { id: 'test.plugin' } } as Plugin;
    const fileUri = URI.parse('file:///workspace/file.txt');

    let registered: { id: string; label: string; scheme?: string | string[]; workspace: boolean }[];
    let unregistered: string[];
    let changeEvents: TimelineChangeEvent[];
    let timelineExt: TimelineExtImpl;
    let processArgument: (arg: unknown) => unknown;

    beforeEach(() => {
        registered = [];
        unregistered = [];
        changeEvents = [];
        const timelineMainMock = {
            $registerTimelineProvider: async (descriptor: { id: string; label: string; scheme: string | string[] }) => {
                registered.push({ ...descriptor, workspace: false });
            },
            $registerWorkspaceTimelineProvider: async (descriptor: { id: string; label: string }) => {
                registered.push({ ...descriptor, workspace: true });
            },
            $unregisterTimelineProvider: async (id: string) => {
                unregistered.push(id);
            },
            $unregisterWorkspaceTimelineProvider: async (id: string) => {
                unregistered.push(`workspace:${id}`);
            },
            $fireTimelineChanged: async (e: TimelineChangeEvent) => {
                changeEvents.push(e);
            }
        };
        const rpcMock = {
            getProxy<T>(proxyId: ProxyIdentifier<T>): T {
                return (proxyId.id === PLUGIN_RPC_CONTEXT.TIMELINE_MAIN.id
                    ? timelineMainMock
                    : new Proxy({}, { get: () => () => undefined })) as unknown as T;
            },
            set<T, R extends T>(_identifier: ProxyIdentifier<T>, instance: R): R {
                return instance;
            },
            dispose(): void { }
        } as RPCProtocol;
        const commandsMock = {
            registerArgumentProcessor: (processor: { processArgument: (arg: unknown) => unknown }) => {
                processArgument = arg => processor.processArgument(arg);
                return { dispose: () => undefined };
            },
            converter: { toSafeCommand: (command: theia.Command) => ({ id: command.command, title: command.title }) }
        } as unknown as CommandRegistryImpl;

        timelineExt = new TimelineExtImpl(rpcMock, commandsMock);
    });

    it('should register a timeline provider with id, label and scheme', () => {
        const disposable = timelineExt.registerTimelineProvider(plugin, 'test.timeline', 'Test', ['file', 'git'], {
            provideTimeline: () => ({ items: [] })
        });
        expect(registered).to.deep.equal([{ id: 'test.timeline', label: 'Test', scheme: ['file', 'git'], workspace: false }]);

        disposable.dispose();
        expect(unregistered).to.deep.equal(['test.timeline']);
    });

    it('should not register two timeline providers with the same id', () => {
        const provider = { provideTimeline: () => ({ items: [] }) };
        timelineExt.registerTimelineProvider(plugin, 'test.timeline', 'Test', 'file', provider);
        expect(() => timelineExt.registerTimelineProvider(plugin, 'test.timeline', 'Test', 'file', provider)).to.throw();
    });

    it('should allow a workspace timeline provider with the same id as a timeline provider', () => {
        timelineExt.registerTimelineProvider(plugin, 'test.timeline', 'Test', 'file', { provideTimeline: () => ({ items: [] }) });
        timelineExt.registerWorkspaceTimelineProvider(plugin, 'test.timeline', 'Test', { provideWorkspaceTimeline: () => ({ items: [] }) });
        expect(registered.map(r => r.workspace)).to.deep.equal([false, true]);
    });

    it('should pass the options with a trigger kind to the provider and return the cursor', async () => {
        let receivedOptions: theia.TimelineOptions | undefined;
        timelineExt.registerTimelineProvider(plugin, 'test.timeline', 'Test', 'file', {
            provideTimeline: (_uri, providerOptions) => {
                receivedOptions = providerOptions;
                return { items: [new TimelineItem('item', 1)], cursor: 'next' };
            }
        });

        const options: TimelineOptions = { cursor: 'start', limit: 20 };
        const timeline = await timelineExt.$getTimeline('test.timeline', fileUri, options);
        expect(receivedOptions).to.deep.equal({ cursor: 'start', limit: 20, triggerKind: TimelineTriggerKind.Automatic });
        expect(timeline?.paging?.cursor).to.equal('next');
        expect(timeline?.items.map(item => item.label)).to.deep.equal(['item']);
        expect(timeline?.items[0].uri).to.equal(fileUri.toString());
    });

    it('should derive the label and icon of an item without label from its resource', async () => {
        const resourceUri = URI.parse('git:///workspace/file.txt?ref=HEAD');
        const fileItem = new TimelineItem(resourceUri, 2);
        fileItem.iconPath = ThemeIcon.File;
        const labeledItem = new TimelineItem('labeled', 1);
        labeledItem.resourceUri = resourceUri;
        labeledItem.iconPath = new ThemeIcon('git-commit');
        timelineExt.registerTimelineProvider(plugin, 'test.timeline', 'Test', 'file', {
            provideTimeline: () => ({ items: [fileItem, labeledItem] })
        });

        const timeline = await timelineExt.$getTimeline('test.timeline', fileUri, {});
        const [derived, labeled] = timeline!.items;
        expect(derived.label).to.equal('file.txt');
        expect(derived.resourceUri).to.equal(resourceUri.toString());
        expect(derived.resourceIconKind).to.equal('file');
        expect(derived.icon).to.equal(undefined);
        expect(labeled.label).to.equal('labeled');
        expect(labeled.resourceIconKind).to.equal(undefined);
        expect(labeled.icon).to.deep.include({ id: 'git-commit' });
    });

    it('should drop the cached items of all URIs when the cache is reset', async () => {
        const otherUri = URI.parse('file:///workspace/other.txt');
        const workspaceItem = new TimelineItem('workspace', 1);
        workspaceItem.id = 'w';
        timelineExt.registerTimelineProvider(plugin, 'test.timeline', 'Test', 'file', {
            provideTimeline: uri => {
                const item = new TimelineItem(uri.path, 1);
                item.id = uri.path;
                return { items: [item] };
            }
        });
        timelineExt.registerWorkspaceTimelineProvider(plugin, 'test.timeline', 'Test', {
            provideWorkspaceTimeline: () => ({ items: [workspaceItem] })
        });
        const argOf = (uri: URI | undefined, id: string) => ({ timelineHandle: `test.timeline|${id}`, source: 'test.timeline', uri: uri?.toString() });

        await timelineExt.$getTimeline('test.timeline', fileUri, {}, { cacheResults: true, resetCache: false });
        await timelineExt.$getWorkspaceTimeline('test.timeline', {}, { cacheResults: true, resetCache: false });
        expect(processArgument(argOf(fileUri, fileUri.path))).to.be.instanceOf(TimelineItem);

        await timelineExt.$getTimeline('test.timeline', otherUri, {}, { cacheResults: true, resetCache: true });
        expect(processArgument(argOf(fileUri, fileUri.path))).to.equal(undefined);
        expect(processArgument(argOf(otherUri, otherUri.path))).to.be.instanceOf(TimelineItem);
        expect(processArgument(argOf(undefined, 'w'))).to.equal(workspaceItem);
    });

    it('should provide the workspace timeline without a URI', async () => {
        timelineExt.registerWorkspaceTimelineProvider(plugin, 'test.timeline', 'Test', {
            provideWorkspaceTimeline: (options: theia.TimelineOptions) => ({ items: [new TimelineItem(`trigger ${options.triggerKind}`, 1)] })
        });

        const timeline = await timelineExt.$getWorkspaceTimeline('test.timeline', { triggerKind: TimelineTriggerKind.Invoke });
        expect(timeline?.items.map(item => item.label)).to.deep.equal([`trigger ${TimelineTriggerKind.Invoke}`]);
        expect(timeline?.items[0].uri).to.equal(undefined);
    });

    it('should forward timeline changes for single, multiple and all URIs', () => {
        const onDidChangeTimeline = new Emitter<theia.Uri | theia.Uri[] | undefined>();
        const otherUri = URI.parse('file:///workspace/other.txt');
        timelineExt.registerTimelineProvider(plugin, 'test.timeline', 'Test', 'file', {
            onDidChangeTimeline: onDidChangeTimeline.event,
            provideTimeline: () => ({ items: [] })
        });

        onDidChangeTimeline.fire(fileUri);
        onDidChangeTimeline.fire([fileUri, otherUri]);
        onDidChangeTimeline.fire(undefined);
        expect(changeEvents.map(e => e.uri?.toString())).to.deep.equal([fileUri.toString(), fileUri.toString(), otherUri.toString(), undefined]);
        expect(changeEvents.every(e => e.id === 'test.timeline' && e.reset && !e.workspace)).to.be.true;
    });

    it('should forward workspace timeline changes', () => {
        const onDidChangeWorkspaceTimeline = new Emitter<void>();
        timelineExt.registerWorkspaceTimelineProvider(plugin, 'test.timeline', 'Test', {
            onDidChangeWorkspaceTimeline: onDidChangeWorkspaceTimeline.event,
            provideWorkspaceTimeline: () => ({ items: [] })
        });

        onDidChangeWorkspaceTimeline.fire();
        expect(changeEvents).to.deep.equal([{ id: 'test.timeline', uri: undefined, reset: true, workspace: true }]);
    });
});
