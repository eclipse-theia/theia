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

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
const disableJSDOM = enableJSDOM();
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }

import { expect } from 'chai';
import { Deferred } from '@theia/core/lib/common/promise-util';
import URI from '@theia/core/lib/common/uri';
import { Timeline, TimelineItem, TimelineOptions } from '../common/timeline-model.js';
import { TimelineWidget } from './timeline-widget.js';

after(() => disableJSDOM());

interface TimelineRequest {
    uri: string | undefined;
    options: TimelineOptions;
    result: Deferred<Timeline | undefined>;
}

function item(label: string, timestamp: number): TimelineItem {
    return { source: 'git', handle: label, label, timestamp };
}

function timeline(items: TimelineItem[], cursor?: string): Timeline {
    return { source: 'git', items, paging: { cursor } };
}

/** Lets the widget handle a resolved request. */
function flush(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, 0));
}

describe('TimelineWidget', () => {

    const fileA = new URI('file:///workspace/a.txt');
    const fileB = new URI('file:///workspace/b.txt');

    let widget: TimelineWidget;
    let requests: TimelineRequest[];
    let shownLabels: string[] | undefined;

    beforeEach(() => {
        requests = [];
        shownLabels = undefined;
        const request = (uri: string | undefined, options: TimelineOptions): Promise<Timeline | undefined> => {
            const result = new Deferred<Timeline | undefined>();
            requests.push({ uri, options, result });
            return result.promise;
        };
        const noop = () => undefined;
        widget = new TimelineWidget();
        // the services are set directly, as `init()` would also build the layout of the widget
        Object.assign(widget, {
            timelineService: {
                getSources: () => [{ id: 'git', label: 'Git History' }],
                getWorkspaceSources: () => [{ id: 'git', label: 'Git History' }],
                getTimeline: (_id: string, uri: { toString(): string }, options: TimelineOptions) => request(uri.toString(), options),
                getWorkspaceTimeline: (_id: string, options: TimelineOptions) => request(undefined, options)
            },
            resourceWidget: {
                show: noop,
                hide: noop,
                model: { updateTree: (items: TimelineItem[]) => { shownLabels = items.map(i => i.label); } }
            },
            timelineEmptyWidget: { show: noop, hide: noop },
            contextKeys: { timelineForWorkspace: { set: noop }, timelineHasWorkspaceProvider: { set: noop } },
            // no editor is open, so unpinning the workspace timeline shows no timeline
            applicationShell: { currentWidget: undefined, mainPanel: { widgets: () => [] } }
        });
    });

    afterEach(() => widget.dispose());

    it('should drop a file timeline result that arrives after the workspace timeline was pinned', async () => {
        widget.loadTimeline(fileA, true);
        widget.showWorkspaceTimeline();
        const [fileRequest, workspaceRequest] = requests;
        expect(fileRequest.uri).to.equal(fileA.toString());
        expect(workspaceRequest.uri).to.equal(undefined);

        workspaceRequest.result.resolve(timeline([item('workspace commit', 2)]));
        await flush();
        fileRequest.result.resolve(timeline([item('file commit', 1)]));
        await flush();

        expect(shownLabels).to.deep.equal(['workspace commit']);
    });

    it('should drop a workspace timeline page that arrives after the workspace timeline was unpinned', async () => {
        widget.showWorkspaceTimeline();
        requests[0].result.resolve(timeline([item('workspace commit', 2)], 'next'));
        await flush();
        expect(shownLabels).to.deep.equal(['workspace commit']);

        widget.loadMore();
        widget.followActiveEditor();
        widget.loadTimeline(fileB, true);
        requests[1].result.resolve(timeline([item('older workspace commit', 1)]));
        await flush();
        requests[2].result.resolve(timeline([item('file commit', 3)]));
        await flush();

        expect(shownLabels).to.deep.equal(['file commit']);
    });

    it('should drop the result of the previous file when switching files', async () => {
        widget.loadTimeline(fileA, true);
        widget.loadTimeline(fileB, true);

        requests[1].result.resolve(timeline([item('commit of b', 1)]));
        await flush();
        requests[0].result.resolve(timeline([item('commit of a', 2)]));
        await flush();

        expect(shownLabels).to.deep.equal(['commit of b']);
    });

    it('should request at least the number of loaded items when the shown timeline is reset', async () => {
        const page = (offset: number) => Array.from({ length: 20 }, (_, i) => item(`commit ${offset + i}`, 100 - offset - i));
        widget.loadTimeline(fileA, true);
        requests[0].result.resolve(timeline(page(0), 'next'));
        await flush();
        widget.loadTimeline(fileA, false);
        requests[1].result.resolve(timeline(page(20), 'last'));
        await flush();
        expect(shownLabels).to.have.length(40);

        widget.loadTimeline(fileA, true);
        expect(requests[2].options).to.include({ cursor: undefined, limit: 40 });

        widget.loadTimeline(fileB, true);
        expect(requests[3].options).to.include({ cursor: undefined, limit: 20 });
    });

    it('should keep the number of loaded items when the shown timeline is reset twice in a row', async () => {
        const page = (offset: number) => Array.from({ length: 20 }, (_, i) => item(`commit ${offset + i}`, 100 - offset - i));
        widget.loadTimeline(fileA, true);
        requests[0].result.resolve(timeline(page(0), 'next'));
        await flush();
        widget.loadTimeline(fileA, false);
        requests[1].result.resolve(timeline(page(20), 'last'));
        await flush();

        widget.loadTimeline(fileA, true);
        widget.loadTimeline(fileA, true);
        expect(requests[3].options).to.include({ cursor: undefined, limit: 40 });
    });

    it('should clear the shown items when switching to a timeline without a result', async () => {
        widget.loadTimeline(fileA, true);
        requests[0].result.resolve(timeline([item('commit of a', 1)]));
        await flush();
        expect(shownLabels).to.deep.equal(['commit of a']);

        widget.showWorkspaceTimeline();
        expect(shownLabels).to.deep.equal([]);
    });

    it('should request the next page of the shown timeline only once at a time', async () => {
        widget.loadTimeline(fileA, true);
        requests[0].result.resolve(timeline([item('commit 1', 2)], 'next'));
        await flush();

        widget.loadMore();
        widget.loadMore();
        expect(requests).to.have.length(2);
        expect(requests[1].uri).to.equal(fileA.toString());
        expect(requests[1].options.cursor).to.equal('next');
    });

    it('should hide the items older than the loaded items of a source with more items', async () => {
        Object.assign(widget, {
            timelineService: {
                getSources: () => [{ id: 'git', label: 'Git History' }, { id: 'local', label: 'Local History' }],
                getTimeline: (id: string, uri: { toString(): string }, options: TimelineOptions) => {
                    const result = new Deferred<Timeline | undefined>();
                    requests.push({ uri: `${id}:${uri}`, options, result });
                    return result.promise;
                }
            }
        });
        widget.loadTimeline(fileA, true);
        const [gitRequest, localRequest] = requests;
        gitRequest.result.resolve(timeline([item('git 1', 10), item('git 2', 8)], 'next'));
        localRequest.result.resolve({ source: 'local', items: [{ ...item('local 1', 9), source: 'local' }, { ...item('local 2', 5), source: 'local' }] });
        await flush();

        expect(shownLabels).to.deep.equal(['git 1', 'local 1', 'git 2']);
    });
});
