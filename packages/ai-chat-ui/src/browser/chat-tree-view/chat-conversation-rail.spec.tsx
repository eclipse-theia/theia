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
import { ChatConversationRail, getHiddenMarkerIndexes, getMostImportantMarkerKind, getNextMarkerIndex } from './chat-conversation-rail.js';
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
    let dimmedMarkerIds: Set<string>;
    let shownMarkers: ChatConversationRailMarker[];
    let hoverRequests: HoverRequest[];
    let hoverCancelCount: number;
    const hoverService = {
        requestHover: (request: HoverRequest) => hoverRequests.push(request),
        cancelHover: () => hoverCancelCount++
    } as unknown as HoverService;

    const render = (): void => flushSync(() => root.render(<ChatConversationRail
        markers={shownMarkers}
        dimmedMarkerIds={dimmedMarkerIds}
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

    const getButtons = (): HTMLButtonElement[] => Array.from(container.querySelectorAll('button.theia-ChatConversationRail-marker'));
    const getIndicators = (): HTMLButtonElement[] => Array.from(container.querySelectorAll('button.theia-ChatConversationRail-indicator'));

    const getActiveIds = (): (string | undefined)[] => getButtons().filter(button => button.classList.contains('active')).map(button => button.dataset.markerId);
    const getTabStopIds = (): (string | undefined)[] => getButtons().filter(button => button.tabIndex === 0).map(button => button.dataset.markerId);

    /** Waits until React has rendered the state that the rail set outside of an event of the user, e.g. after it measured itself. */
    const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 20));

    /** Lays the markers out at a height of 20 pixels each in a rail of the given height, and scrolls the rail to the given offset. */
    const scrollRail = async (height: number, scrollTop: number): Promise<void> => {
        await settle();
        const scroller = container.querySelector<HTMLElement>('.theia-ChatConversationRail-markers')!;
        getButtons().forEach((button, index) => Object.defineProperties(button, {
            offsetTop: { value: index * 20, configurable: true },
            offsetHeight: { value: 20, configurable: true }
        }));
        Object.defineProperties(scroller, {
            clientHeight: { value: height, configurable: true },
            scrollTop: { value: scrollTop, configurable: true }
        });
        // `Event` is the one of Node.js here, which jsdom does not accept.
        scroller.dispatchEvent(new UIEvent('scroll'));
        await settle();
    };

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
        dimmedMarkerIds = new Set();
        shownMarkers = markers;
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

    it('dims the markers that point into a collapsed message', () => {
        dimmedMarkerIds.add('a-response:0');
        render();
        expect(getButtons().filter(button => button.classList.contains('dimmed')).map(button => button.dataset.markerId)).to.deep.equal(['a-response:0']);
    });

    describe('indicators', () => {

        const marker = (id: string, kind: ChatConversationRailMarker['kind']): ChatConversationRailMarker => ({ id, kind, nodeId: id, requestId: id });

        beforeEach(() => {
            shownMarkers = [marker('r1', 'error'), marker('r2', 'request'), marker('r3', 'request'), marker('r4', 'request'), marker('r5', 'waiting'), marker('r6', 'error')];
        });

        it('shows no indicator while all markers fit into the rail', async () => {
            render();
            await scrollRail(120, 0);
            expect(getIndicators()).to.deep.equal([]);
        });

        it('shows an indicator in each direction in which markers are scrolled out', async () => {
            render();
            await scrollRail(40, 0);
            expect(getIndicators().map(indicator => indicator.getAttribute('aria-label'))).to.deep.equal(['More markers below']);
            await scrollRail(40, 40);
            expect(getIndicators().map(indicator => indicator.getAttribute('aria-label'))).to.deep.equal(['More markers above', 'More markers below']);
            await scrollRail(40, 80);
            expect(getIndicators().map(indicator => indicator.getAttribute('aria-label'))).to.deep.equal(['More markers above']);
        });

        it('gives an indicator the color of the most important marker in its direction', async () => {
            render();
            // r1 (error) and r2 are above, r5 (waiting) and r6 (error) are below.
            await scrollRail(40, 40);
            const [above, below] = getIndicators();
            expect(above.classList.contains('error')).to.equal(true);
            expect(below.classList.contains('waiting')).to.equal(true);
            // Only r2 and r3 are above, r6 (error) is below.
            shownMarkers = [marker('r2', 'request'), marker('r3', 'request'), marker('r4', 'request'), marker('r5', 'request'), marker('r6', 'error')];
            render();
            await scrollRail(40, 40);
            expect(getIndicators()[0].className).to.not.match(/waiting|error/);
            expect(getIndicators()[1].classList.contains('error')).to.equal(true);
        });

        it('reveals the nearest marker of the indicated kind when an indicator is clicked', async () => {
            render();
            await scrollRail(40, 40);
            const [above, below] = getIndicators();
            flushSync(() => below.click());
            flushSync(() => above.click());
            expect(revealed.map(revealedMarker => revealedMarker.id)).to.deep.equal(['r5', 'r1']);
        });

        it('reveals the nearest marker when no marker in the direction is important', async () => {
            shownMarkers = [marker('r1', 'request'), marker('r2', 'decision'), marker('r3', 'request'), marker('r4', 'request'), marker('r5', 'request')];
            render();
            await scrollRail(20, 40);
            const [above, below] = getIndicators();
            expect(above.className).to.not.match(/waiting|error/);
            flushSync(() => above.click());
            flushSync(() => below.click());
            expect(revealed.map(revealedMarker => revealedMarker.id)).to.deep.equal(['r2', 'r4']);
        });

        it('is not a tab stop', async () => {
            render();
            await scrollRail(40, 40);
            expect(getIndicators().map(indicator => indicator.tabIndex)).to.deep.equal([-1, -1]);
            expect(getTabStopIds()).to.have.length(1);
        });
    });

    describe('getHiddenMarkerIndexes', () => {

        const positions = [{ top: 0, bottom: 20 }, { top: 20, bottom: 40 }, { top: 40, bottom: 60 }, { top: 60, bottom: 80 }];

        it('returns nothing when all markers are in the visible range', () => {
            expect(getHiddenMarkerIndexes(positions, 0, 80)).to.deep.equal({ above: [], below: [] });
        });

        it('returns the markers that are above and below the visible range', () => {
            expect(getHiddenMarkerIndexes(positions, 20, 60)).to.deep.equal({ above: [0], below: [3] });
        });

        it('does not consider a marker hidden that is partly visible', () => {
            expect(getHiddenMarkerIndexes(positions, 10, 50)).to.deep.equal({ above: [], below: [3] });
        });
    });

    describe('getMostImportantMarkerKind', () => {

        const marker = (kind: ChatConversationRailMarker['kind']): ChatConversationRailMarker => ({ id: kind, kind, nodeId: kind, requestId: kind });

        it('prefers a pending decision over an error', () => {
            expect(getMostImportantMarkerKind([marker('error'), marker('waiting'), marker('request')])).to.equal('waiting');
        });

        it('returns an error when there is no pending decision', () => {
            expect(getMostImportantMarkerKind([marker('request'), marker('error'), marker('decision')])).to.equal('error');
        });

        it('returns nothing for requests and decisions', () => {
            expect(getMostImportantMarkerKind([marker('request'), marker('decision')])).to.equal(undefined);
            expect(getMostImportantMarkerKind([])).to.equal(undefined);
        });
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
