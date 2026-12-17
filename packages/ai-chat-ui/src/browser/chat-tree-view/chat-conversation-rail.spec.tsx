// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH.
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

let disableJSDOM = enableJSDOM();

import { expect } from 'chai';
import { Emitter } from '@theia/core/lib/common/event';
import { flushSync } from '@theia/core/shared/react-dom';
import { createRoot, Root } from '@theia/core/shared/react-dom/client';
import { ChatConversationRail, getNextMarkerIndex } from './chat-conversation-rail.js';
import { HoverRequest, HoverService } from '@theia/core/lib/browser/hover-service';
import { ChatConversationRailMarker, ChatConversationRailPreview } from './chat-conversation-rail-service.js';

disableJSDOM();

describe('ChatConversationRail', () => {

    const markers: ChatConversationRailMarker[] = [
        { id: 'a', kind: 'request', nodeId: 'a', requestId: 'a' },
        { id: 'a-response:0', kind: 'error', nodeId: 'a-response', requestId: 'a', contentIndex: 0 },
        { id: 'b', kind: 'request', nodeId: 'b', requestId: 'b' }
    ];

    let container: HTMLElement;
    let root: Root;
    let activeRequestIds: ReadonlySet<string>;
    let onDidChangeActiveRequestIdsEmitter: Emitter<void>;
    let revealed: ChatConversationRailMarker[];
    let previews: Map<string, ChatConversationRailPreview>;
    let hoverRequests: HoverRequest[];
    let hoverCancelCount: number;
    const hoverService = {
        requestHover: (request: HoverRequest) => hoverRequests.push(request),
        cancelHover: () => hoverCancelCount++
    } as unknown as HoverService;

    const render = (): void => flushSync(() => root.render(<ChatConversationRail
        markers={markers}
        onReveal={marker => revealed.push(marker)}
        getPreview={marker => previews.get(marker.id)}
        hoverService={hoverService}
        getActiveRequestIds={() => activeRequestIds}
        onDidChangeActiveRequestIds={onDidChangeActiveRequestIdsEmitter.event}
    />));

    const setActiveRequestIds = (...ids: string[]): void => flushSync(() => {
        activeRequestIds = new Set(ids);
        onDidChangeActiveRequestIdsEmitter.fire();
    });

    const getButtons = (): HTMLButtonElement[] => Array.from(container.querySelectorAll('button'));
    const getActiveIds = (): (string | undefined)[] => getButtons().filter(button => button.classList.contains('active')).map(button => button.dataset.markerId);
    const getTabStopIds = (): (string | undefined)[] => getButtons().filter(button => button.tabIndex === 0).map(button => button.dataset.markerId);

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        activeRequestIds = new Set();
        onDidChangeActiveRequestIdsEmitter = new Emitter<void>();
        revealed = [];
        previews = new Map();
        hoverRequests = [];
        hoverCancelCount = 0;
    });

    afterEach(() => {
        root.unmount();
        document.body.removeChild(container);
        onDidChangeActiveRequestIdsEmitter.dispose();
    });

    it('renders a button per marker', () => {
        render();
        expect(getButtons().map(button => button.dataset.markerId)).to.deep.equal(['a', 'a-response:0', 'b']);
    });

    it('highlights all markers of the requests that are on screen', () => {
        activeRequestIds = new Set(['a']);
        render();
        expect(getActiveIds()).to.deep.equal(['a', 'a-response:0']);
    });

    it('follows the requests on screen without being rendered by its parent', () => {
        render();
        expect(getActiveIds()).to.deep.equal([]);
        setActiveRequestIds('b');
        expect(getActiveIds()).to.deep.equal(['b']);
    });

    it('reveals the marker that is clicked', () => {
        render();
        getButtons()[1].click();
        expect(revealed).to.deep.equal([markers[1]]);
    });

    it('is a single tab stop: the first marker, or else the first one on screen', () => {
        render();
        expect(getTabStopIds()).to.deep.equal(['a']);
        setActiveRequestIds('b');
        expect(getTabStopIds()).to.deep.equal(['b']);
    });

    it('moves the focus with the arrow keys and keeps the tab stop on the focused marker', () => {
        render();
        const buttons = getButtons();
        flushSync(() => buttons[0].focus());
        flushSync(() => buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
        expect(document.activeElement).to.equal(buttons[1]);
        expect(getTabStopIds()).to.deep.equal(['a-response:0']);
    });

    it('names the markers by the position of their request', () => {
        render();
        expect(getButtons().map(button => button.getAttribute('aria-label'))).to.deep.equal(['Go to request 1', 'Go to error of request 1', 'Go to request 2']);
    });

    it('shows the preview of a marker next to it when the mouse enters', () => {
        previews.set('b', { title: 'fix the tests', detail: 'Coder' });
        render();
        const button = getButtons()[2];
        // React listens for `mouseover` to detect that the mouse entered an element.
        flushSync(() => button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
        expect(hoverRequests).to.have.length(1);
        expect(hoverRequests[0].target).to.equal(button);
        expect(hoverRequests[0].position).to.equal('left');
        const content = hoverRequests[0].content as HTMLElement;
        expect(Array.from(content.children).map(child => child.textContent)).to.deep.equal(['fix the tests', 'Coder']);
    });

    it('shows the text of a preview as it is', () => {
        previews.set('a', { title: '<img src=x onerror=alert(1)> **bold**' });
        render();
        flushSync(() => getButtons()[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
        const content = hoverRequests[0].content as HTMLElement;
        expect(content.querySelectorAll('img')).to.have.length(0);
        expect(content.textContent).to.equal('<img src=x onerror=alert(1)> **bold**');
    });

    it('shows no hover for a marker without preview', () => {
        render();
        flushSync(() => getButtons()[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
        expect(hoverRequests).to.deep.equal([]);
    });

    it('shows the preview without delay when a marker gets the focus of the keyboard, and hides it on blur', () => {
        previews.set('a', { title: 'first' });
        render();
        const button = getButtons()[0];
        flushSync(() => button.focus());
        expect(hoverRequests.map(request => request.skipHoverDelay)).to.deep.equal([true]);
        flushSync(() => button.blur());
        expect(hoverCancelCount).to.equal(1);
    });

    describe('getNextMarkerIndex', () => {

        it('moves by one marker on the arrow keys and stops at the ends', () => {
            expect(getNextMarkerIndex('ArrowDown', 0, 3)).to.equal(1);
            expect(getNextMarkerIndex('ArrowDown', 2, 3)).to.equal(2);
            expect(getNextMarkerIndex('ArrowUp', 2, 3)).to.equal(1);
            expect(getNextMarkerIndex('ArrowUp', 0, 3)).to.equal(0);
        });

        it('moves to the first and the last marker on Home and End', () => {
            expect(getNextMarkerIndex('Home', 2, 3)).to.equal(0);
            expect(getNextMarkerIndex('End', 0, 3)).to.equal(2);
        });

        it('ignores any other key', () => {
            expect(getNextMarkerIndex('Enter', 1, 3)).to.equal(undefined);
        });
    });
});
