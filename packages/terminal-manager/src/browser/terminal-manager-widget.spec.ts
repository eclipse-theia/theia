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
import { Widget } from '@theia/core/lib/browser/widgets/widget';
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
        disableJSDOM();
    });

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
});
