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
import { CommandRegistry, SelectionService } from '@theia/core/lib/common';
import { TimelineEmptyWidget } from './timeline-empty-widget.js';
import { toArray } from '@theia/core/shared/@lumino/algorithm';
import URI from '@theia/core/lib/common/uri';
import { URI as CodeURI } from '@theia/core/shared/vscode-uri';
import { nls } from '@theia/core/lib/common/nls';
import { TimelineTriggerKind } from '../common/timeline-model.js';
import { TimelineContextKeyService } from './timeline-context-key-service.js';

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
                const currentWidgetUri = this.getCurrentWidgetUri();
                // skip changes of other resources, a provider may fire one event per changed URI
                if (currentWidgetUri && (!event.uri || event.uri.toString() === currentWidgetUri.toString())) {
                    this.loadTimeline(currentWidgetUri, event.reset);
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

    protected async loadTimelineForSource(
        source: string, uri: CodeURI | undefined, reset: boolean, triggerKind: TimelineTriggerKind = TimelineTriggerKind.Automatic
    ): Promise<void> {
        const key = uri ? source : `workspace:${source}`;
        if (reset) {
            this.timelinesBySource.delete(key);
        }
        let timeline = this.timelinesBySource.get(key);
        if (!reset && timeline && !timeline.cursor) {
            // all items of this source are loaded already
            return;
        }
        const cursor = timeline?.cursor;
        const options = { cursor: reset ? undefined : cursor, limit: TimelineTreeWidget.PAGE_SIZE, triggerKind };
        const internalOptions = { cacheResults: true, resetCache: reset };
        const timelineResult = uri
            ? await this.timelineService.getTimeline(source, uri, options, internalOptions)
            : await this.timelineService.getWorkspaceTimeline(source, options, internalOptions);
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
     */
    protected updateTree(): void {
        const timelines = [...this.timelinesBySource.values()];
        const items = timelines.flatMap(timeline => timeline.items).sort((a, b) => b.timestamp - a.timestamp);
        this.resourceWidget.model.updateTree(items, timelines.some(timeline => !!timeline.cursor));
    }

    async loadTimeline(uri: URI, reset: boolean, triggerKind?: TimelineTriggerKind): Promise<void> {
        if (reset) {
            this.timelinesBySource.clear();
        }
        for (const source of this.timelineService.getSources().map(s => s.id)) {
            this.loadTimelineForSource(source, CodeURI.parse(uri.toString()), reset, triggerKind);
        }
    }

    async loadWorkspaceTimeline(reset: boolean, triggerKind?: TimelineTriggerKind): Promise<void> {
        if (reset) {
            this.timelinesBySource.clear();
        }
        for (const source of this.timelineService.getWorkspaceSources().map(s => s.id)) {
            this.loadTimelineForSource(source, undefined, reset, triggerKind);
        }
    }

    /**
     * Loads the next page of the shown timeline.
     */
    async loadMore(): Promise<void> {
        if (this.workspaceTimelinePinned) {
            return this.loadWorkspaceTimeline(false);
        }
        const uri = this.getCurrentWidgetUri();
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
        } else if (!this.suitableWidgetsOpened()) {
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
