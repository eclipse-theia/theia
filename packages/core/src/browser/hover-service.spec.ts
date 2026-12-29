// *****************************************************************************
// Copyright (C) 2026 Safi Seid-Ahmad, K2view and others.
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

import { enableJSDOM } from './test/jsdom.js';
let disableJSDOM = enableJSDOM();

import { Container } from 'inversify';
import { expect } from 'chai';
import { HoverService } from './hover-service.js';
import { PreferenceService } from '../common/index.js';
import { CoreMarkdownRenderer } from './markdown-rendering/markdown-renderer.js';
import { OpenerService } from './opener-service.js';

disableJSDOM();

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('HoverService', () => {
    let container: Container;
    let hoverService: HoverService;
    let originalMatches: (selectors: string) => boolean;

    before(() => {
        disableJSDOM = enableJSDOM();
        // The hover service positions its host after waiting for an animation frame.
        // JSDOM (without pretendToBeVisual) does not provide requestAnimationFrame.
        (global as any).requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(cb, 0);
        // JSDOM implements neither the Popover API (showPopover/hidePopover) nor the
        // `:popover-open` pseudo-class: stub them, tracking the open state in an attribute.
        const elementPrototype = window.HTMLElement.prototype as any;
        elementPrototype.showPopover = function (this: HTMLElement): void { this.setAttribute('data-test-popover-open', 'true'); };
        elementPrototype.hidePopover = function (this: HTMLElement): void { this.removeAttribute('data-test-popover-open'); };
        originalMatches = elementPrototype.matches;
        elementPrototype.matches = function (this: HTMLElement, selectors: string): boolean {
            return selectors === ':popover-open' ? this.hasAttribute('data-test-popover-open') : originalMatches.call(this, selectors);
        };
    });

    after(() => {
        const elementPrototype = window.HTMLElement.prototype as any;
        delete elementPrototype.showPopover;
        delete elementPrototype.hidePopover;
        elementPrototype.matches = originalMatches;
        delete (global as any).requestAnimationFrame;
        disableJSDOM();
    });

    beforeEach(() => {
        container = new Container();
        container.bind(HoverService).toSelf().inSingletonScope();
        container.bind(PreferenceService).toConstantValue({ get: () => 0 } as any);
        container.bind(CoreMarkdownRenderer).toConstantValue({ render: () => ({ element: document.createElement('div'), dispose: () => { } }) } as any);
        container.bind(OpenerService).toConstantValue({} as any);
        hoverService = container.get(HoverService);
    });

    afterEach(() => {
        hoverService.cancelHover();
    });

    function waitForHover(): Promise<void> {
        // hover delay (0ms timeout) + animation frame (0ms timeout stub)
        return new Promise(resolve => setTimeout(resolve, 20));
    }

    function waitForMouseOutDismissal(): Promise<void> {
        // the mouse-out handler re-checks the hover state after quickMouseThresholdMillis (200ms)
        return new Promise(resolve => setTimeout(resolve, 250));
    }

    interface FakeSecondaryWindow {
        secondaryDocument: Document;
        fireEvent(type: string): void;
    }

    /**
     * Creates a document simulating one hosted in a secondary window: unlike a document from
     * `createHTMLDocument`, it has a `defaultView` window on which the hover service can listen
     * for the window going away.
     */
    function createSecondaryWindowDocument(options?: { closed?: boolean }): FakeSecondaryWindow {
        const secondaryDocument = document.implementation.createHTMLDocument('secondary window');
        const listeners = new Map<string, EventListener[]>();
        const fakeWindow = {
            closed: options?.closed ?? false,
            requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(cb, 0),
            addEventListener: (type: string, listener: EventListener) => {
                const forType = listeners.get(type) ?? [];
                forType.push(listener);
                listeners.set(type, forType);
            },
            removeEventListener: (type: string, listener: EventListener) => {
                const forType = listeners.get(type);
                const index = forType?.indexOf(listener) ?? -1;
                if (forType && index > -1) {
                    forType.splice(index, 1);
                }
            }
        };
        Object.defineProperty(secondaryDocument, 'defaultView', { value: fakeWindow, configurable: true });
        return {
            secondaryDocument,
            fireEvent: type => [...(listeners.get(type) ?? [])].forEach(listener => listener({ type } as Event))
        };
    }

    it('renders the hover in the document of the target element', async () => {
        const target = document.createElement('div');
        document.body.appendChild(target);
        hoverService.requestHover({ content: 'main window hover', target, position: 'right', skipHoverDelay: true });
        await waitForHover();
        expect(document.querySelector('.theia-hover'), 'hover should be in the main document').to.exist;
        target.remove();
    });

    it('renders the hover in a secondary window document if the target lives there', async () => {
        const { secondaryDocument } = createSecondaryWindowDocument();
        const target = secondaryDocument.createElement('div');
        secondaryDocument.body.appendChild(target);
        hoverService.requestHover({ content: 'secondary window hover', target, position: 'right', skipHoverDelay: true });
        await waitForHover();
        expect(document.querySelector('.theia-hover'), 'hover should not be in the main document').to.not.exist;
        expect(secondaryDocument.querySelector('.theia-hover'), 'hover should be in the secondary document').to.exist;
        target.remove();
    });

    it('creates the hover host in the document of the target instead of adopting it across documents', async () => {
        const mainTarget = document.createElement('div');
        document.body.appendChild(mainTarget);
        hoverService.requestHover({ content: 'main', target: mainTarget, position: 'right', skipHoverDelay: true });
        await waitForHover();
        const mainHost = document.querySelector('.theia-hover');
        expect(mainHost, 'hover should be in the main document').to.exist;

        const { secondaryDocument } = createSecondaryWindowDocument();
        const secondaryTarget = secondaryDocument.createElement('div');
        secondaryDocument.body.appendChild(secondaryTarget);
        hoverService.requestHover({ content: 'secondary', target: secondaryTarget, position: 'right', skipHoverDelay: true });
        await waitForHover();
        const secondaryHost = secondaryDocument.querySelector('.theia-hover');
        expect(secondaryHost, 'hover should be in the secondary document').to.exist;
        // moving a host into another document would make it outlive its window; a host must be
        // created in the document it is shown in
        expect(secondaryHost, 'the secondary host must not be the adopted main host').to.not.equal(mainHost);
        expect(secondaryHost!.ownerDocument).to.equal(secondaryDocument);
        mainTarget.remove();
        secondaryTarget.remove();
    });

    it('cancels the hover when the window hosting it is closed', async () => {
        const { secondaryDocument, fireEvent } = createSecondaryWindowDocument();
        const target = secondaryDocument.createElement('div');
        secondaryDocument.body.appendChild(target);
        hoverService.requestHover({ content: 'secondary window hover', target, position: 'right', skipHoverDelay: true });
        await waitForHover();
        expect(secondaryDocument.querySelector('.theia-hover'), 'hover should be in the secondary document').to.exist;

        fireEvent('pagehide');
        expect(secondaryDocument.querySelector('.theia-hover'), 'hover should be removed when its window closes').to.not.exist;

        // hovers in the main window must keep working afterwards
        const mainTarget = document.createElement('div');
        document.body.appendChild(mainTarget);
        hoverService.requestHover({ content: 'after window close', target: mainTarget, position: 'right', skipHoverDelay: true });
        await waitForHover();
        expect(document.querySelector('.theia-hover'), 'hover should be rendered in the main document afterwards').to.exist;
        target.remove();
        mainTarget.remove();
    });

    it('dismisses the hover when the pointer leaves its target in a secondary window', async () => {
        const { secondaryDocument } = createSecondaryWindowDocument();
        const target = secondaryDocument.createElement('div');
        secondaryDocument.body.appendChild(target);
        hoverService.requestHover({ content: 'secondary window hover', target, position: 'right', skipHoverDelay: true });
        await waitForHover();
        expect(secondaryDocument.querySelector('.theia-hover'), 'hover should be shown in the secondary document').to.exist;

        target.dispatchEvent(new window.Event('mouseout'));
        await waitForMouseOutDismissal();
        expect(secondaryDocument.querySelector('.theia-hover'), 'hover should be dismissed after the pointer left its target').to.not.exist;
        target.remove();
    });

    it('dismisses a non-interactive hover on mousedown in a secondary window', async () => {
        const { secondaryDocument } = createSecondaryWindowDocument();
        const target = secondaryDocument.createElement('div');
        secondaryDocument.body.appendChild(target);
        hoverService.requestHover({ content: 'secondary window hover', target, position: 'right', skipHoverDelay: true });
        await waitForHover();
        expect(secondaryDocument.querySelector('.theia-hover'), 'hover should be shown in the secondary document').to.exist;

        secondaryDocument.body.dispatchEvent(new window.Event('mousedown'));
        expect(secondaryDocument.querySelector('.theia-hover'), 'hover should be dismissed on mousedown outside of it').to.not.exist;
        target.remove();
    });

    it('shows at most one hover box in a secondary window across repeated hovers', async () => {
        const { secondaryDocument } = createSecondaryWindowDocument();
        const target = secondaryDocument.createElement('div');
        secondaryDocument.body.appendChild(target);
        for (let i = 0; i < 2; i++) {
            hoverService.requestHover({ content: `hover ${i}`, target, position: 'right', skipHoverDelay: true });
            await waitForHover();
            target.dispatchEvent(new window.Event('mouseout'));
            await waitForMouseOutDismissal();
        }
        hoverService.requestHover({ content: 'final hover', target, position: 'right', skipHoverDelay: true });
        await waitForHover();
        expect(secondaryDocument.querySelectorAll('.theia-hover').length, 'stale hover hosts must not pile up').to.equal(1);
        target.remove();
    });

    it('does not render a hover for a target in an already closed window', async () => {
        const { secondaryDocument } = createSecondaryWindowDocument({ closed: true });
        const target = secondaryDocument.createElement('div');
        secondaryDocument.body.appendChild(target);
        hoverService.requestHover({ content: 'closed window hover', target, position: 'right', skipHoverDelay: true });
        await waitForHover();
        expect(secondaryDocument.querySelector('.theia-hover'), 'no hover should be rendered in a closed window').to.not.exist;
        expect(document.querySelector('.theia-hover'), 'no hover should be rendered in the main document either').to.not.exist;
        target.remove();
    });

    it('keeps the hover host hidden until it has been positioned', async () => {
        // the host is appended (and the popover shown) at (0, 0) first and only positioned after an
        // animation frame; it must not be hittable in the meantime: a visible popover at (0, 0) can
        // cover the target, kick it out of the hover chain and retrigger mouseenter hovers in an
        // endless show/hide loop (e.g. for tabs at the top-left corner of a secondary window)
        const target = document.createElement('div');
        document.body.appendChild(target);
        const rendering = (hoverService as any).renderHover({ content: 'positioning', target, position: 'right' }) as Promise<void>;
        const host = document.querySelector('.theia-hover') as HTMLElement;
        expect(host, 'hover should be appended synchronously').to.exist;
        expect(host.style.visibility, 'hover must not be visible before it has been positioned').to.equal('hidden');
        await rendering;
        expect(host.style.visibility, 'hover should be revealed once positioned').to.not.equal('hidden');
        target.remove();
    });

    it('does not reveal a hover that was superseded while waiting to be positioned', async () => {
        const target = document.createElement('div');
        document.body.appendChild(target);
        const service = hoverService as any;
        const first = service.renderHover({ content: 'first', target, position: 'right' }) as Promise<void>;
        const second = service.renderHover({ content: 'second', target, position: 'right' }) as Promise<void>;
        await first;
        const host = document.querySelector('.theia-hover') as HTMLElement;
        expect(host.style.visibility, 'the superseded render must not reveal the host').to.equal('hidden');
        await second;
        expect(host.style.visibility, 'the latest render reveals the host').to.not.equal('hidden');
        target.remove();
    });

    it('does not leak css classes from a hover that was superseded while waiting to be positioned', async () => {
        const service = hoverService as any;
        // keep the first render stuck waiting for its animation frame so that a second hover supersedes it mid-render
        const originalAnimationFrame = service.hostAnimationFrame.bind(service);
        let releaseFirst: () => void;
        let animationFrameCalls = 0;
        service.hostAnimationFrame = (element: HTMLElement) => ++animationFrameCalls === 1
            ? new Promise<void>(resolve => { releaseFirst = resolve; })
            : originalAnimationFrame(element);
        const target = document.createElement('div');
        document.body.appendChild(target);
        hoverService.requestHover({ content: 'first', target, position: 'right', skipHoverDelay: true, cssClasses: ['first-hover-class'] });
        await waitForHover();
        hoverService.requestHover({ content: 'second', target, position: 'right', skipHoverDelay: true });
        await waitForHover();
        releaseFirst!(); // let the superseded render finish
        await waitForHover();
        const host = document.querySelector('.theia-hover');
        expect(host, 'second hover should be rendered').to.exist;
        expect(host!.classList.contains('first-hover-class'), 'the superseded hover must not leak its css classes').to.equal(false);
        target.remove();
    });

    it('recovers if the open hover can no longer be hidden', async () => {
        // simulate a hover whose document is no longer fully active, e.g. because the secondary
        // window hosting it was closed: hidePopover throws and must not break subsequent hovers
        const target = document.createElement('div');
        document.body.appendChild(target);
        hoverService.requestHover({ content: 'first', target, position: 'right', skipHoverDelay: true });
        await waitForHover();
        const host = document.querySelector('.theia-hover') as HTMLElement;
        expect(host, 'first hover should be rendered').to.exist;
        (host as any).hidePopover = () => { throw new Error('InvalidStateError: not fully active'); };

        const secondTarget = document.createElement('div');
        document.body.appendChild(secondTarget);
        hoverService.requestHover({ content: 'second', target: secondTarget, position: 'right', skipHoverDelay: true });
        await waitForHover();
        const secondHost = document.querySelector('.theia-hover');
        expect(secondHost, 'hover should be rendered again in the main document').to.exist;
        expect(secondHost!.textContent).to.equal('second');
        target.remove();
        secondTarget.remove();
    });

    describe('position fallback', () => {
        // simulated window: 400px wide, 600px high
        const windowWidth = 400;
        const windowHeight = 600;
        let target: HTMLElement;
        let originalBodyRect: () => DOMRect;

        function rect(left: number, top: number, width: number, height: number): DOMRect {
            return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => '' };
        }

        beforeEach(() => {
            target = document.createElement('div');
            document.body.appendChild(target);
            const host: HTMLElement = (hoverService as any).hoverHost;
            host.getBoundingClientRect = () => rect(0, 0, 300, 50);
            originalBodyRect = document.body.getBoundingClientRect.bind(document.body);
            document.body.getBoundingClientRect = () => rect(0, 0, windowWidth, windowHeight);
            Object.defineProperty(document.documentElement, 'scrollHeight', { value: windowHeight, configurable: true });
        });

        afterEach(() => {
            document.body.getBoundingClientRect = originalBodyRect;
            delete (document.documentElement as any).scrollHeight;
            target.remove();
        });

        function setHostPosition(position: 'left' | 'right' | 'top' | 'bottom'): string {
            const service = hoverService as any;
            return service.setHostPosition(target, service.hoverHost, position);
        }

        it('keeps the requested position when the hover fits', () => {
            target.getBoundingClientRect = () => rect(320, 100, 60, 20); // plenty of room on the left
            expect(setHostPosition('left')).to.equal('left');
        });

        it('falls back to bottom when a left hover fits on neither side of a full-width target', () => {
            target.getBoundingClientRect = () => rect(0, 100, windowWidth, 20);
            expect(setHostPosition('left')).to.equal('bottom');
        });

        it('falls back to top when the full-width target is near the bottom of the window', () => {
            target.getBoundingClientRect = () => rect(0, windowHeight - 30, windowWidth, 20);
            expect(setHostPosition('right')).to.equal('top');
        });

        it('keeps the requested direction when the perpendicular direction does not fit either', () => {
            const host: HTMLElement = (hoverService as any).hoverHost;
            host.getBoundingClientRect = () => rect(0, 0, 300, windowHeight); // hover as tall as the window
            target.getBoundingClientRect = () => rect(0, 100, windowWidth, 20);
            expect(setHostPosition('left')).to.equal('right');
        });
    });

    function waitFor(millis: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, millis));
    }

    function hoverHost(): HTMLElement | undefined {
        return document.querySelector('.theia-hover') as HTMLElement | undefined ?? undefined;
    }

    function moveMouse(clientX: number, clientY: number): void {
        document.dispatchEvent(new window.MouseEvent('mousemove', { clientX, clientY }));
    }

    describe('hovers at the cursor', () => {
        let target: HTMLElement;
        let originalBodyRect: () => DOMRect;

        beforeEach(() => {
            target = document.createElement('div');
            target.getBoundingClientRect = () => new window.DOMRect(100, 400, 50, 20);
            document.body.appendChild(target);
            const host: HTMLElement = (hoverService as any).hoverHost;
            host.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 60);
            originalBodyRect = document.body.getBoundingClientRect.bind(document.body);
            document.body.getBoundingClientRect = () => new window.DOMRect(0, 0, 1000, 800);
            Object.defineProperty(document.documentElement, 'scrollHeight', { value: 800, configurable: true });
        });

        afterEach(() => {
            document.body.getBoundingClientRect = originalBodyRect;
            delete (document.documentElement as any).scrollHeight;
            target.remove();
        });

        it('places the hover above and to the right of the pointer, clear of it', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
            await waitForHover();
            expect(hoverHost()?.style.left).to.equal(`${300 + 12}px`);
            expect(hoverHost()?.style.top).to.equal(`${500 - 12 - 60}px`);
        });

        it('places the hover below and to the left of the pointer where it does not fit above and to the right', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'cursor', pointer: { clientX: 950, clientY: 10 }, skipHoverDelay: true });
            await waitForHover();
            expect(hoverHost()?.style.left).to.equal(`${950 - 12 - 200}px`);
            expect(hoverHost()?.style.top).to.equal(`${10 + 12}px`);
        });

        it('keeps the hover inside the window where it fits neither above nor below the pointer', async () => {
            Object.defineProperty(document.documentElement, 'scrollHeight', { value: 100, configurable: true });
            hoverService.requestHover({ content: 'x', target, position: 'cursor', pointer: { clientX: 300, clientY: 50 }, skipHoverDelay: true });
            await waitForHover();
            expect(hoverHost()?.style.top).to.equal(`${100 - 60}px`);
        });

        it('follows the pointer while the hover waits to be shown', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'cursor', pointer: { clientX: 100, clientY: 400 }, delay: 30 });
            moveMouse(300, 500);
            await waitFor(60);
            expect(hoverHost()?.style.left).to.equal(`${300 + 12}px`);
        });

        it('stays where it is once shown', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
            await waitForHover();
            moveMouse(600, 500);
            await waitForHover();
            expect(hoverHost()?.style.left).to.equal(`${300 + 12}px`);
        });

        it('is placed at the top right corner of the target until the pointer moves, without a pointer location', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'cursor', skipHoverDelay: true });
            await waitForHover();
            expect(hoverHost()?.style.left).to.equal(`${150 + 12}px`);
        });

        it('forgets where the pointer was for a previous hover', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, delay: 30 });
            moveMouse(600, 500);
            hoverService.requestHover({ content: 'y', target, position: 'cursor', skipHoverDelay: true });
            await waitForHover();
            expect(hoverHost()?.style.left).to.equal(`${150 + 12}px`);
        });

        describe('updating in place', () => {
            async function showHover(): Promise<HTMLElement> {
                hoverService.requestHover({ id: 'h', content: 'x', target, position: 'cursor', pointer: { clientX: 100, clientY: 400 }, skipHoverDelay: true });
                await waitForHover();
                return hoverHost()!;
            }

            it('updates a shown hover requested again with its id, without rendering it again', async () => {
                const host = await showHover();
                const renders = (hoverService as any).renderSequence;
                hoverService.requestHover({ id: 'h', content: 'y', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
                expect(host.textContent).to.equal('y');
                expect(host.style.left).to.equal(`${300 + 12}px`);
                expect(host.isConnected, 'the hover stays on screen').to.equal(true);
                expect((hoverService as any).renderSequence).to.equal(renders);
            });

            it('only moves a shown hover requested again with the same content', async () => {
                const host = await showHover();
                hoverService.requestHover({ id: 'h', content: 'y', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
                let replaced = 0;
                const replaceChildren = host.replaceChildren.bind(host);
                host.replaceChildren = (...nodes) => {
                    replaced++;
                    replaceChildren(...nodes);
                };
                hoverService.requestHover({ id: 'h', content: 'y', target, position: 'cursor', pointer: { clientX: 350, clientY: 500 }, skipHoverDelay: true });
                expect(replaced).to.equal(0);
                expect(host.style.left).to.equal(`${350 + 12}px`);
            });

            it('releases the rendered markdown it replaces', async () => {
                let released = 0;
                (hoverService as any).markdownRenderer = {
                    render: () => ({ element: document.createElement('div'), dispose: () => released++ })
                };
                hoverService.requestHover({ id: 'h', content: { value: 'a' }, target, position: 'cursor', pointer: { clientX: 100, clientY: 400 }, skipHoverDelay: true });
                await waitForHover();
                hoverService.requestHover({ id: 'h', content: { value: 'b' }, target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
                expect(released).to.equal(1);
            });

            it('measures the updated hover away from the edge of the window', async () => {
                const host = await showHover();
                let measuredAt: string | undefined;
                host.getBoundingClientRect = () => {
                    measuredAt = `${host.style.left},${host.style.top}`;
                    return new window.DOMRect(0, 0, 200, 60);
                };
                hoverService.requestHover({ id: 'h', content: 'y', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
                expect(measuredAt).to.equal('0px,0px');
            });

            it('drops a hover whose target has gone rather than update it without a pointer location', async () => {
                hoverService.requestHover({ id: 'h', content: 'x', target, position: 'cursor', skipHoverDelay: true });
                await waitForHover();
                target.remove();
                hoverService.requestHover({ id: 'h', content: 'y', target, position: 'cursor', skipHoverDelay: true });
                await waitForHover();
                expect(hoverHost()).to.not.exist;
            });

            it('renders the updated content and its visual preview away from the edge of the window', async () => {
                const host = await showHover();
                let renderedAt: string | undefined;
                const visualPreview = () => {
                    renderedAt = `${host.style.left},${host.style.top}`;
                    return undefined;
                };
                hoverService.cancelHover();
                hoverService.requestHover({ id: 'h', content: 'x', target, position: 'cursor', pointer: { clientX: 100, clientY: 400 }, visualPreview, skipHoverDelay: true });
                await waitForHover();
                renderedAt = undefined;
                hoverService.requestHover({ id: 'h', content: 'y', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
                expect(renderedAt).to.equal('0px,0px');
            });

            it('updates a hover waiting to be shown without restarting its delay', async () => {
                hoverService.requestHover({ id: 'h', content: 'x', target, position: 'cursor', pointer: { clientX: 100, clientY: 400 }, delay: 50 });
                await waitFor(30);
                hoverService.requestHover({ id: 'h', content: 'y', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, delay: 50 });
                await waitFor(35);
                expect(hoverHost()?.textContent).to.equal('y');
                expect(hoverHost()?.style.left).to.equal(`${300 + 12}px`);
            });

            it('updates a hover being rendered without rendering it again', async () => {
                const service = hoverService as any;
                const originalAnimationFrame = service.hostAnimationFrame.bind(service);
                service.hostAnimationFrame = (element: HTMLElement) => {
                    service.hostAnimationFrame = originalAnimationFrame;
                    hoverService.requestHover({ id: 'h', content: 'y', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
                    return originalAnimationFrame(element);
                };
                const renders = service.renderSequence;
                hoverService.requestHover({ id: 'h', content: 'x', target, position: 'cursor', pointer: { clientX: 100, clientY: 400 }, skipHoverDelay: true });
                await waitForHover();
                expect(hoverHost()?.textContent).to.equal('y');
                expect(hoverHost()?.style.left).to.equal(`${300 + 12}px`);
                expect(service.renderSequence).to.equal(renders + 1);
            });

            it('renders a hover afresh once the browser has closed the shown one', async () => {
                const host = await showHover();
                const renders = (hoverService as any).renderSequence;
                host.dispatchEvent(Object.assign(new window.Event('toggle'), { newState: 'closed' }));
                expect(hoverHost(), 'cancelled when closed').to.not.exist;
                hoverService.requestHover({ id: 'h', content: 'y', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
                await waitForHover();
                expect(hoverHost()?.textContent).to.equal('y');
                expect((hoverService as any).renderSequence).to.equal(renders + 1);
            });

            it('renders a hover with another id afresh', async () => {
                await showHover();
                const renders = (hoverService as any).renderSequence;
                hoverService.requestHover({ id: 'other', content: 'y', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
                await waitForHover();
                expect((hoverService as any).renderSequence).to.equal(renders + 1);
            });

            it('renders a hover for another target afresh', async () => {
                await showHover();
                const renders = (hoverService as any).renderSequence;
                const otherTarget = document.createElement('div');
                document.body.appendChild(otherTarget);
                hoverService.requestHover({ id: 'h', content: 'y', target: otherTarget, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
                await waitForHover();
                expect((hoverService as any).renderSequence).to.equal(renders + 1);
                otherTarget.remove();
            });

            it('renders a hover afresh once the shown one has been cancelled', async () => {
                await showHover();
                const renders = (hoverService as any).renderSequence;
                hoverService.cancelHover();
                hoverService.requestHover({ id: 'h', content: 'y', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
                await waitForHover();
                expect((hoverService as any).renderSequence).to.equal(renders + 1);
            });
        });
    });

    describe('delay and cancellation', () => {
        let target: HTMLElement;

        beforeEach(() => {
            target = document.createElement('div');
            document.body.appendChild(target);
        });

        afterEach(() => {
            target.remove();
        });

        it('waits for the delay of the request rather than the preference', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'right', delay: 60 });
            await waitForHover();
            expect(hoverHost(), 'not shown before the delay').to.not.exist;
            await waitFor(80);
            expect(hoverHost(), 'shown after the delay').to.exist;
        });

        it('calls onHide for a hover cancelled before it was shown', () => {
            let hidden = 0;
            hoverService.requestHover({ content: 'x', target, position: 'right', delay: 50, onHide: () => hidden++ });
            hoverService.cancelHover();
            expect(hidden).to.equal(1);
        });

        it('calls onHide once for a shown hover', async () => {
            let hidden = 0;
            hoverService.requestHover({ content: 'x', target, position: 'right', skipHoverDelay: true, onHide: () => hidden++ });
            await waitForHover();
            expect(hidden, 'not while shown').to.equal(0);
            hoverService.cancelHover();
            expect(hidden, 'once hidden').to.equal(1);
        });

    });

    describe('detached targets', () => {
        let target: HTMLElement;

        beforeEach(() => {
            target = document.createElement('div');
            document.body.appendChild(target);
        });

        afterEach(() => {
            target.remove();
        });

        it('drops a hover whose target left the document before it was shown', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'right', delay: 30 });
            target.remove();
            await waitFor(60);
            expect(hoverHost()).to.not.exist;
        });

        it('calls onHide for a hover dropped because its target left the document', async () => {
            let hidden = 0;
            hoverService.requestHover({ content: 'x', target, position: 'right', delay: 30, onHide: () => hidden++ });
            target.remove();
            await waitFor(60);
            expect(hidden).to.equal(1);
        });

        it('drops a hover at the cursor waiting to be shown when the pointer moves after its target has gone', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, delay: 30 });
            target.remove();
            moveMouse(800, 500);
            await waitFor(60);
            expect(hoverHost()).to.not.exist;
        });

        it('drops a hover whose target left the document while it waited to be positioned', async () => {
            const service = hoverService as any;
            const originalAnimationFrame = service.hostAnimationFrame.bind(service);
            service.hostAnimationFrame = (element: HTMLElement) => {
                target.remove();
                return originalAnimationFrame(element);
            };
            hoverService.requestHover({ content: 'x', target, position: 'right', skipHoverDelay: true });
            await waitForHover();
            expect(hoverHost()).to.not.exist;
        });

        it('leaves a newer hover alone when an earlier one finds its target gone', async () => {
            const service = hoverService as any;
            const originalAnimationFrame = service.hostAnimationFrame.bind(service);
            const newerTarget = document.createElement('div');
            document.body.appendChild(newerTarget);
            let calls = 0;
            service.hostAnimationFrame = (element: HTMLElement) => {
                if (++calls === 1) {
                    hoverService.requestHover({ content: 'y', target: newerTarget, position: 'right', skipHoverDelay: true });
                    target.remove();
                }
                return originalAnimationFrame(element);
            };
            hoverService.requestHover({ content: 'x', target, position: 'right', skipHoverDelay: true });
            await waitForHover();
            expect(hoverHost()?.textContent).to.equal('y');
            newerTarget.remove();
        });

        it('shows a hover at a known pointer location whose target has gone, until the pointer moves away', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, delay: 30 });
            target.remove();
            await waitFor(60);
            expect(hoverHost(), 'shown').to.exist;
            moveMouse(600, 500);
            await waitForMouseOutDismissal();
            expect(hoverHost(), 'dismissed').to.not.exist;
        });

        it('dismisses a hover at the cursor whose target leaves once it is shown, when the pointer moves away', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
            await waitForHover();
            target.remove();
            moveMouse(600, 500);
            await waitForMouseOutDismissal();
            expect(hoverHost()).to.not.exist;
        });

        it('keeps a hover at the cursor whose target has gone while the pointer moves over it', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
            await waitForHover();
            target.remove();
            hoverHost()!.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 320, clientY: 450 }));
            await waitForMouseOutDismissal();
            expect(hoverHost()).to.exist;
        });

        it('dismisses a hover beside its target when the target leaves once it is shown and the pointer moves away', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'right', skipHoverDelay: true });
            await waitForHover();
            target.remove();
            moveMouse(600, 500);
            await waitForMouseOutDismissal();
            expect(hoverHost()).to.not.exist;
        });

        it('leaves a hover at the cursor to its target while the target stays', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'cursor', pointer: { clientX: 300, clientY: 500 }, skipHoverDelay: true });
            await waitForHover();
            moveMouse(600, 500);
            await waitForMouseOutDismissal();
            expect(hoverHost()).to.exist;
        });

        it('drops a hover at the cursor whose target has gone before the pointer location was known', async () => {
            hoverService.requestHover({ content: 'x', target, position: 'cursor', delay: 30 });
            target.remove();
            await waitFor(60);
            expect(hoverHost()).to.not.exist;
        });
    });
});
