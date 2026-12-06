// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH and others.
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
import { Deferred } from '@theia/core/lib/common/promise-util';
import { MessageLoop, SplitLayout, SplitPanel, Widget } from '@theia/core/lib/browser/widgets/widget';
import { TerminalCollection, TerminalWidget } from '@theia/terminal/lib/browser/base/terminal-widget';
import { expect } from 'chai';
import * as sinon from 'sinon';
import type { TerminalManagerWidget } from './terminal-manager-widget.js';
import { TerminalManagerTreeTypes } from './terminal-manager-types.js';

describe('TerminalManagerWidget', () => {

    let disableJSDOM: () => void;
    let TerminalManagerWidgetClass: typeof TerminalManagerWidget;

    before(async () => {
        // the widget's modules need the DOM when they are loaded
        disableJSDOM = enableJSDOM();
        // jsdom has no animation frames.
        globalThis.requestAnimationFrame = callback => setTimeout(() => callback(Date.now())) as unknown as number;
        const { FrontendApplicationConfigProvider } = await import('@theia/core/lib/browser/frontend-application-config-provider');
        FrontendApplicationConfigProvider.set({});
        // The widget imports xterm, which probes the canvas API during module loading.
        // These tests do not render a terminal, and JSDOM has no canvas backend.
        const canvasContext = sinon.stub(HTMLCanvasElement.prototype, 'getContext');
        try {
            ({ TerminalManagerWidget: TerminalManagerWidgetClass } = await import('./terminal-manager-widget.js'));
        } finally {
            canvasContext.restore();
        }
    });

    after(() => {
        delete (globalThis as Partial<typeof globalThis>).requestAnimationFrame;
        disableJSDOM();
    });

    interface TestWidgetAccess {
        createPageAndTreeLayout(): Promise<void>;
        panel: SplitPanel;
        pageAndTreeLayout: SplitLayout;
        treeWidget: Widget;
        terminalPanelWrapper: Widget;
    }

    function createWidget(profilesApplied: Promise<void>, created: unknown[]): TerminalManagerWidget {
        const widget = Object.create(TerminalManagerWidgetClass.prototype) as TerminalManagerWidget;
        Object.assign(widget, {
            stateIsSet: false,
            terminalWidgets: new Map(),
            terminalFrontendContribution: { whenProfilesApplied: () => profilesApplied },
            onDidChangeTrackableWidgetsEmitter: { fire: () => { } },
            getTrackableWidgets: () => [],
            createTerminalWidget: async () => {
                const terminal = {};
                created.push(terminal);
                return terminal;
            },
            addTerminalPage: (terminal: unknown) => {
                (widget as unknown as { terminalWidgets: Map<unknown, unknown> }).terminalWidgets.set(terminal, terminal);
            }
        });
        return widget;
    }

    function createLayoutWidget(): TerminalManagerWidget {
        const widget = new TerminalManagerWidgetClass();
        const access = widget as unknown as TestWidgetAccess & {
            terminalManagerPreferences: { ready: Promise<void>; get: (name: string) => unknown };
            terminalFrontendContribution: { whenProfilesApplied: () => Promise<void> };
        };
        access.treeWidget = new Widget();
        access.terminalManagerPreferences = {
            ready: Promise.resolve(),
            get: (name: string) => name === 'terminal.grouping.treeViewLocation' ? 'left' : undefined,
        };
        // attaching the widget triggers populateLayout; never resolve so that no default terminal is created
        access.terminalFrontendContribution = { whenProfilesApplied: () => new Promise(() => { }) };
        return widget;
    }

    it('should create one default terminal for the calls made while the profiles are not applied', async () => {
        const profilesApplied = new Deferred<void>();
        const created: unknown[] = [];
        const widget = createWidget(profilesApplied.promise, created);
        const calls = [widget.populateLayout(), widget.populateLayout()];
        profilesApplied.resolve();
        await Promise.all(calls);
        expect(created).to.have.lengthOf(1);
    });

    it('should not create a default terminal once the widget is closed', async () => {
        const profilesApplied = new Deferred<void>();
        const created: unknown[] = [];
        const widget = createWidget(profilesApplied.promise, created);
        const populated = widget.populateLayout();
        Object.defineProperty(widget, 'isDisposed', { value: true });
        profilesApplied.resolve();
        await populated;
        expect(created).to.be.empty;
    });

    it('should not wait for the profiles if the layout has a terminal', async () => {
        const created: unknown[] = [];
        const widget = createWidget(new Promise(() => { }), created);
        Object.assign(widget, { stateIsSet: true });
        await widget.populateLayout();
        expect(created).to.be.empty;
    });

    describe('placeTerminal', () => {
        const tasksPageId = TerminalManagerTreeTypes.toCollectionPageId('tasks');
        let placements: { pageId?: string, collection?: TerminalCollection }[];
        let widget: TerminalManagerWidget;

        beforeEach(() => {
            placements = [];
            widget = Object.create(TerminalManagerWidgetClass.prototype);
            widget.addTerminalPage = (_widget: Widget, pageId?: string, collection?: TerminalCollection) => {
                placements.push({ pageId, collection });
            };
        });

        const taskTerminal = (collection?: TerminalCollection): TerminalWidget => ({ kind: 'task', collection } as TerminalWidget);

        it('places a terminal on the page of its collection', () => {
            const collection = { id: 'tasks', label: 'Tasks' };
            widget.placeTerminal(taskTerminal(collection));
            expect(placements).to.deep.equal([{ pageId: tasksPageId, collection }]);
        });

        it('places a new terminal without a collection on a new page, whatever its kind', () => {
            widget.placeTerminal(taskTerminal());
            expect(placements).to.deep.equal([{ pageId: undefined, collection: undefined }]);
        });

        it('infers the collection of a terminal without one from its kind when asked to', () => {
            widget.placeTerminal(taskTerminal(), true);
            expect(placements).to.have.length(1);
            expect(placements[0].pageId).to.equal(tasksPageId);
            expect(placements[0].collection?.id).to.equal('tasks');
        });
    });

    it('keeps the tree width when the panel is resized, e.g. when a side panel is moved', async () => {
        const widget = createLayoutWidget();
        const access = widget as unknown as TestWidgetAccess;
        await access.createPageAndTreeLayout();

        // the tree side must not stretch, the terminal side absorbs size changes
        expect(SplitPanel.getStretch(access.treeWidget)).to.equal(0);
        expect(SplitPanel.getStretch(access.terminalPanelWrapper)).to.equal(1);

        Widget.attach(widget, document.body);
        let width = 0;
        Object.defineProperty(access.panel.node, 'offsetWidth', { configurable: true, get: () => width });
        Object.defineProperty(access.panel.node, 'offsetHeight', { configurable: true, get: () => 400 });
        const relayout = (newWidth: number): void => {
            width = newWidth;
            MessageLoop.sendMessage(access.panel, Widget.Msg.FitRequest);
            MessageLoop.sendMessage(access.panel, Widget.Msg.UpdateRequest);
        };

        relayout(1200);
        access.pageAndTreeLayout.setRelativeSizes([0.2, 0.6]);
        relayout(1200);
        const treeWidthBefore = access.pageAndTreeLayout.absoluteSizes()[0];
        expect(treeWidthBefore).to.be.greaterThan(0);

        // a side panel is widened, so the bottom panel becomes narrower
        relayout(600);
        const treeWidthAfter = access.pageAndTreeLayout.absoluteSizes()[0];
        expect(treeWidthAfter).to.be.closeTo(treeWidthBefore, 1);

        widget.dispose();
    });

    it('re-applies the relative sizes once the panel has a real width after being restored without one', async () => {
        const widget = createLayoutWidget();
        const access = widget as unknown as TestWidgetAccess;
        await access.createPageAndTreeLayout();
        await new Promise(resolve => setTimeout(resolve, 0)); // let the initial requestAnimationFrame run

        Widget.attach(widget, document.body);
        let width = 0;
        Object.defineProperty(access.panel.node, 'offsetWidth', { configurable: true, get: () => width });
        Object.defineProperty(access.panel.node, 'offsetHeight', { configurable: true, get: () => 400 });
        const relayout = (newWidth: number): void => {
            width = newWidth;
            MessageLoop.sendMessage(access.panel, Widget.Msg.FitRequest);
            MessageLoop.sendMessage(access.panel, Widget.Msg.UpdateRequest);
        };

        // the widget is restored in a hidden tab: the panel has no width when the sizes are applied,
        // so the relative sizes are scaled by zero and lost
        relayout(0);
        access.pageAndTreeLayout.setRelativeSizes([0.2, 0.6]);
        relayout(0);
        relayout(1200);
        expect(access.pageAndTreeLayout.absoluteSizes()[0]).to.equal(0);

        // the tab is revealed: the widget is resized with a real width
        MessageLoop.sendMessage(widget, new Widget.ResizeMessage(1200, 400));
        await new Promise(resolve => setTimeout(resolve, 0)); // let the requestAnimationFrame stub run
        MessageLoop.sendMessage(access.panel, Widget.Msg.UpdateRequest);

        const sizes = access.pageAndTreeLayout.absoluteSizes();
        expect(sizes[0]).to.be.closeTo(0.25 * 1198, 1);
        expect(sizes[1]).to.be.closeTo(0.75 * 1198, 1);

        widget.dispose();
    });
});
