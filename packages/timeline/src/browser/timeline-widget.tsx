// *****************************************************************************
// Copyright (C) 2020 RedHat and others.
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

import { Message } from '@theia/core/shared/@lumino/messaging';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import {
    ApplicationShell,
    BaseWidget,
    MessageLoop, Navigatable,
    NavigatableWidget,
    Panel,
    PanelLayout
} from '@theia/core/lib/browser';
import { TimelineTreeWidget } from './timeline-tree-widget.js';
import { TimelineService, TimelineAggregate } from './timeline-service.js';
import { CommandRegistry, MenuPath, SelectionService } from '@theia/core/lib/common';
import { TimelineEmptyWidget } from './timeline-empty-widget.js';
import { toArray } from '@theia/core/shared/@lumino/algorithm';
import URI from '@theia/core/lib/common/uri';
import { URI as CodeURI } from '@theia/core/shared/vscode-uri';
import { nls } from '@theia/core/lib/common/nls';
import { TimelineTriggerKind } from '../common/timeline-model.js';
import { TimelineContextKeyService } from './timeline-context-key-service.js';

/** Menu path of the `timeline/title` contribution point of VS Code extensions. */
export const TIMELINE_TITLE_MENU: MenuPath = ['plugin_timeline/title'];

const WORKSPACE_TIMELINE = 'workspace';

@injectable()
export class TimelineWidget extends BaseWidget {

    protected panel: Panel;
    static ID = 'timeline-view';

    private readonly timelinesBySource = new Map<string, TimelineAggregate>();

    @inject(TimelineTreeWidget) protected readonly resourceWidget: TimelineTreeWidget;
    @inject(TimelineService) protected readonly timelineService: TimelineService;
    @inject(CommandRegistry) protected readonly commandRegistry: CommandRegistry;
    @inject(ApplicationShell) protected readonly applicationShell: ApplicationShell;
    @inject(TimelineEmptyWidget) protected readonly timelineEmptyWidget: TimelineEmptyWidget;
    @inject(SelectionService) protected readonly selectionService: SelectionService;
    @inject(TimelineContextKeyService) protected readonly contextKeys: TimelineContextKeyService;

    /**
     * `true` if the workspace timeline is pinned, i.e. shown instead of the timeline of the current editor.
     */
    protected workspaceTimelinePinned = false;

    /**
     * Incremented whenever the shown timeline is reset, so that the results of outdated requests are dropped.
     */
    protected loadGeneration = 0;

    /**
     * The URI of the shown timeline, `'workspace'` for the workspace timeline, or `undefined` if no timeline is shown.
     */
    protected shownTimeline: string | undefined;

    /**
     * The number of items to request per source after the shown timeline was reset, until the result of the source arrives.
     * Keeps the loaded items if the timeline is reset again while a request is still pending.
     */
    protected pendingItemCounts = new Map<string, number>();

    /**
     * The generation of the pending request per source, so that overlapping requests for the next page are skipped.
     */
    protected readonly pendingRequests = new Map<string, number>();

    constructor() {
        super();
        this.id = TimelineWidget.ID;
        this.title.label = nls.localizeByDefault('Timeline');
        this.title.caption = this.title.label;
        this.addClass('theia-timeline');
    }

    @postConstruct()
    protected init(): void {
        const layout = new PanelLayout();
        this.layout = layout;
        this.panel = new Panel({ layout: new PanelLayout({}) });
        this.panel.node.tabIndex = -1;
        layout.addWidget(this.panel);
        this.containerLayout!.addWidget(this.resourceWidget);
        this.containerLayout!.addWidget(this.timelineEmptyWidget);

        this.refresh();
        this.toDispose.push(this.timelineService.onDidChangeTimeline(event => {
            if (this.workspaceTimelinePinned) {
                if (event.workspace) {
                    this.loadWorkspaceTimeline(event.reset);
                }
            } else if (!event.workspace) {
                const shownUri = this.shownUri;
                // skip changes of other resources, a provider may fire one event per changed URI
                if (shownUri && (!event.uri || event.uri.toString() === shownUri.toString())) {
                    this.loadTimeline(shownUri, event.reset);
                }
            }
        })
        );
        this.toDispose.push(this.selectionService.onSelectionChanged(selection => {
            if (!this.workspaceTimelinePinned && Array.isArray(selection) && !!selection[0] && 'uri' in selection[0]) {
                this.refresh(selection[0].uri);
            }
        }));
        this.toDispose.push(this.applicationShell.onDidChangeCurrentWidget(async e => {
            if (!this.workspaceTimelinePinned && ((e.newValue && Navigatable.is(e.newValue)) || !this.suitableWidgetsOpened())) {
                this.refresh();
            }
        }));
        this.toDispose.push(this.applicationShell.onDidRemoveWidget(widget => {
            if (!this.workspaceTimelinePinned && NavigatableWidget.is(widget)) {
                this.refresh();
            }
        }));
        this.toDispose.push(this.timelineService.onDidChangeProviders(() => {
            this.contextKeys.timelineHasWorkspaceProvider.set(this.timelineService.hasWorkspaceProviders());
            if (this.workspaceTimelinePinned && !this.timelineService.hasWorkspaceProviders()) {
                this.followActiveEditor();
            } else {
                this.refresh();
            }
        }));
        this.contextKeys.timelineHasWorkspaceProvider.set(this.timelineService.hasWorkspaceProviders());
    }

    /**
     * Pins the workspace timeline: it is shown instead of the timeline of the current editor.
     */
    showWorkspaceTimeline(): void {
        this.workspaceTimelinePinned = true;
        this.contextKeys.timelineForWorkspace.set(true);
        this.refresh();
    }

    /**
     * Shows the timeline of the current editor again, after the workspace timeline was pinned.
     */
    followActiveEditor(): void {
        this.workspaceTimelinePinned = false;
        this.contextKeys.timelineForWorkspace.set(false);
        this.refresh();
    }

    get isWorkspaceTimelinePinned(): boolean {
        return this.workspaceTimelinePinned;
    }

    /**
     * The URI of the shown timeline, `undefined` if the workspace timeline or no timeline is shown.
     */
    get shownUri(): URI | undefined {
        return this.shownTimeline !== undefined && this.shownTimeline !== WORKSPACE_TIMELINE ? new URI(this.shownTimeline) : undefined;
    }

    protected async loadTimelineForSource(
        source: string, uri: CodeURI | undefined, reset: boolean, triggerKind: TimelineTriggerKind = TimelineTriggerKind.Automatic, limit?: number
    ): Promise<void> {
        const generation = this.loadGeneration;
        const key = this.getTimelineKey(source, uri);
        if (reset) {
            this.timelinesBySource.delete(key);
        }
        let timeline = this.timelinesBySource.get(key);
        if (!reset && timeline && !timeline.cursor) {
            // all items of this source are loaded already
            return;
        }
        if (!reset && this.pendingRequests.get(key) === generation) {
            // e.g. "Load more" was clicked twice, the second request would read the same cursor
            return;
        }
        const cursor = timeline?.cursor;
        const options = { cursor: reset ? undefined : cursor, limit: Math.max(limit ?? 0, TimelineTreeWidget.PAGE_SIZE), triggerKind };
        const internalOptions = { cacheResults: true, resetCache: reset };
        this.pendingRequests.set(key, generation);
        let timelineResult;
        try {
            timelineResult = uri
                ? await this.timelineService.getTimeline(source, uri, options, internalOptions)
                : await this.timelineService.getWorkspaceTimeline(source, options, internalOptions);
        } finally {
            if (this.pendingRequests.get(key) === generation) {
                this.pendingRequests.delete(key);
            }
        }
        if (generation !== this.loadGeneration) {
            // the shown timeline was reset in the meantime, e.g. because the workspace timeline was pinned
            return;
        }
        this.pendingItemCounts.delete(key);
        if (timelineResult) {
            const items = timelineResult.items;
            if (items) {
                if (timeline) {
                    timeline.add(items);
                    timeline.cursor = timelineResult.paging?.cursor;
                } else {
                    timeline = new TimelineAggregate(timelineResult);
                }
                this.timelinesBySource.set(key, timeline);
                this.updateTree();
            }
        }
    }

    /**
     * Shows the items of all sources, ordered from newest to oldest.
     *
     * As in VS Code, items older than the oldest loaded item of a source with more items are hidden.
     * Otherwise, "Load more" would insert the next page of that source above them.
     */
    protected updateTree(): void {
        const timelines = [...this.timelinesBySource.values()];
        let mostRecentEnd = -Infinity;
        for (const timeline of timelines) {
            if (timeline.cursor && timeline.items.length > 0) {
                const end = timeline.items.reduce((oldest, item) => Math.min(oldest, item.timestamp), Infinity);
                mostRecentEnd = Math.max(mostRecentEnd, end);
            }
        }
        const items = timelines.flatMap(timeline => timeline.items)
            .filter(item => item.timestamp >= mostRecentEnd)
            .sort((a, b) => b.timestamp - a.timestamp);
        this.resourceWidget.model.updateTree(items, timelines.some(timeline => !!timeline.cursor));
    }

    async loadTimeline(uri: URI, reset: boolean, triggerKind?: TimelineTriggerKind): Promise<void> {
        const codeUri = CodeURI.parse(uri.toString());
        const loadedItemCounts = reset ? this.resetTimelines(uri.toString()) : undefined;
        for (const source of this.timelineService.getSources().map(s => s.id)) {
            this.loadTimelineForSource(source, codeUri, reset, triggerKind, loadedItemCounts?.get(this.getTimelineKey(source, codeUri)));
        }
    }

    async loadWorkspaceTimeline(reset: boolean, triggerKind?: TimelineTriggerKind): Promise<void> {
        const loadedItemCounts = reset ? this.resetTimelines(WORKSPACE_TIMELINE) : undefined;
        for (const source of this.timelineService.getWorkspaceSources().map(s => s.id)) {
            this.loadTimelineForSource(source, undefined, reset, triggerKind, loadedItemCounts?.get(this.getTimelineKey(source, undefined)));
        }
    }

    /**
     * Drops the loaded items and the results of pending requests.
     * @param timeline the URI of the timeline to show next, `'workspace'` for the workspace timeline, or `undefined` if none is shown
     * @returns the number of items loaded per source if the same timeline is shown again, so that a refresh keeps them
     */
    protected resetTimelines(timeline: string | undefined): Map<string, number> {
        const loadedItemCounts = new Map<string, number>();
        const sameTimeline = timeline !== undefined && timeline === this.shownTimeline;
        if (sameTimeline) {
            // the requests of a previous reset may still be pending, their sources have no loaded items yet
            for (const [key, count] of this.pendingItemCounts) {
                loadedItemCounts.set(key, count);
            }
            for (const [key, aggregate] of this.timelinesBySource) {
                loadedItemCounts.set(key, Math.max(aggregate.items.length, loadedItemCounts.get(key) ?? 0));
            }
        }
        this.pendingItemCounts = loadedItemCounts;
        this.timelinesBySource.clear();
        this.shownTimeline = timeline;
        this.loadGeneration++;
        if (!sameTimeline) {
            // don't show the items of the previous timeline, a provider may not answer for the new one
            this.updateTree();
        }
        return new Map(loadedItemCounts);
    }

    protected getTimelineKey(source: string, uri: CodeURI | undefined): string {
        return uri ? source : `${WORKSPACE_TIMELINE}:${source}`;
    }

    /**
     * Loads the next page of the shown timeline.
     */
    async loadMore(): Promise<void> {
        if (this.shownTimeline === WORKSPACE_TIMELINE) {
            return this.loadWorkspaceTimeline(false);
        }
        const uri = this.shownUri;
        if (uri) {
            return this.loadTimeline(uri, false);
        }
    }

    refresh(uri?: URI, triggerKind?: TimelineTriggerKind): void {
        if (this.workspaceTimelinePinned) {
            this.timelineEmptyWidget.hide();
            this.resourceWidget.show();
            this.loadWorkspaceTimeline(true, triggerKind);
            return;
        }
        if (!uri) {
            uri = this.getCurrentWidgetUri();
        }
        if (uri) {
            this.timelineEmptyWidget.hide();
            this.resourceWidget.show();
            this.loadTimeline(uri, true, triggerKind);
        } else if (!this.suitableWidgetsOpened() || this.shownTimeline === WORKSPACE_TIMELINE) {
            // also after unpinning the workspace timeline while e.g. the Settings editor is current
            this.resetTimelines(undefined);
            this.timelineEmptyWidget.show();
            this.resourceWidget.hide();
        }
    }

    private suitableWidgetsOpened(): boolean {
        return !!toArray(this.applicationShell.mainPanel.widgets()).find(widget => {
            if (NavigatableWidget.is(widget)) {
                const uri = widget.getResourceUri();
                if (uri?.scheme && this.timelineService.getSchemas().indexOf(uri?.scheme) > -1) {
                    return true;
                }
            }
        });
    }

    private getCurrentWidgetUri(): URI | undefined {
        let current = this.applicationShell.currentWidget;
        if (!NavigatableWidget.is(current)) {
            current = toArray(this.applicationShell.mainPanel.widgets()).find(widget => {
                if (widget.isVisible && !widget.isHidden) {
                    return widget;
                }
            });
        }
        return NavigatableWidget.is(current) ? current.getResourceUri() : undefined;
    }

    protected get containerLayout(): PanelLayout | undefined {
        return this.panel.layout as PanelLayout;
    }

    protected override onUpdateRequest(msg: Message): void {
        MessageLoop.sendMessage(this.resourceWidget, msg);
        MessageLoop.sendMessage(this.timelineEmptyWidget, msg);
        this.refresh();
        super.onUpdateRequest(msg);
    }

    protected override onAfterAttach(msg: Message): void {
        this.node.appendChild(this.resourceWidget.node);
        this.node.appendChild(this.timelineEmptyWidget.node);
        super.onAfterAttach(msg);
        this.update();
    }

}
