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
let disableJSDOM = enableJSDOM();

import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { Emitter } from '@theia/core';
import { IBuffer, IMarker, Terminal } from 'xterm';
import { TerminalBlock, TerminalBlockBoundary } from './base/terminal-widget.js';
import { TerminalBlockOverlayController, TerminalBlockOverlayOptions } from './terminal-block-overlay-controller.js';

disableJSDOM();

interface MockTerminalHandle {
    term: Terminal;
    scrollCalls: number[];
    switchBuffer(type: 'normal' | 'alternate'): void;
    fireResize(): void;
    fireScroll(): void;
    dispatchViewportScroll(): void;
    setViewportY(viewportY: number): void;
    setRows(rows: number, clientHeight?: number): void;
    createMarker(line: number): IMarker;
}

function createMockTerminal(): MockTerminalHandle {
    const root = document.createElement('div');
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    let screenClientHeight = 240;
    Object.defineProperty(screen, 'clientHeight', {
        get: () => screenClientHeight,
        configurable: true
    });
    const viewport = document.createElement('div');
    viewport.className = 'xterm-viewport';
    root.appendChild(screen);
    root.appendChild(viewport);

    const resizeEmitter = new Emitter<{ cols: number; rows: number }>();
    const bufferChangeEmitter = new Emitter<IBuffer>();
    const scrollEmitter = new Emitter<number>();

    const normalBuffer = {
        type: 'normal' as const,
        baseY: 0,
        cursorY: 5,
        cursorX: 0,
        viewportY: 0,
        length: 24
    } as unknown as IBuffer;

    const alternateBuffer = {
        type: 'alternate' as const,
        baseY: 0,
        cursorY: 0,
        cursorX: 0,
        viewportY: 0,
        length: 24
    } as unknown as IBuffer;

    const bufferNamespace = {
        normal: normalBuffer,
        alternate: alternateBuffer,
        active: normalBuffer,
        onBufferChange: bufferChangeEmitter.event
    };

    const createMarker = (line: number): IMarker => {
        const disposeEmitter = new Emitter<void>();
        const marker: IMarker = {
            id: line,
            line,
            isDisposed: false,
            onDispose: disposeEmitter.event,
            dispose: () => {
                if (!marker.isDisposed) {
                    (marker as { isDisposed: boolean }).isDisposed = true;
                    disposeEmitter.fire();
                    disposeEmitter.dispose();
                }
            }
        };
        return marker;
    };

    const scrollCalls: number[] = [];

    const term = {
        rows: 24,
        cols: 80,
        element: root,
        buffer: bufferNamespace,
        onResize: resizeEmitter.event,
        onScroll: scrollEmitter.event,
        scrollToLine: (line: number) => {
            scrollCalls.push(line);
        }
    } as unknown as Terminal;

    return {
        term,
        scrollCalls,
        switchBuffer: (type: 'normal' | 'alternate') => {
            const next = type === 'alternate' ? alternateBuffer : normalBuffer;
            bufferNamespace.active = next;
            bufferChangeEmitter.fire(next);
        },
        fireResize: () => resizeEmitter.fire({ cols: 80, rows: term.rows }),
        fireScroll: () => scrollEmitter.fire(bufferNamespace.active.viewportY),
        dispatchViewportScroll: () => {
            const EventCtor = viewport.ownerDocument.defaultView!.Event;
            viewport.dispatchEvent(new EventCtor('scroll'));
        },
        setViewportY: (viewportY: number) => {
            (normalBuffer as { viewportY: number }).viewportY = viewportY;
        },
        setRows: (rows: number, clientHeight?: number) => {
            (term as { rows: number }).rows = rows;
            if (clientHeight !== undefined) {
                screenClientHeight = clientHeight;
            }
        },
        createMarker
    };
}

describe('TerminalBlockOverlayController', () => {
    let mock: MockTerminalHandle;
    let controller: TerminalBlockOverlayController;
    let rafCallbacks: FrameRequestCallback[];
    let originalRaf: typeof globalThis.requestAnimationFrame | undefined;
    let menuCalls: Array<{ event: MouseEvent; block: TerminalBlock }>;

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    function flushAnimationFrames(): void {
        const pending = rafCallbacks.splice(0, rafCallbacks.length);
        for (const callback of pending) {
            callback(0);
        }
    }

    function createController(term: Terminal): TerminalBlockOverlayController {
        const container = new Container();
        container.bind(TerminalBlockOverlayOptions).toConstantValue({
            term,
            renderBlockMenu: (event: MouseEvent, block: TerminalBlock) => {
                menuCalls.push({ event, block });
            }
        });
        container.bind(TerminalBlockOverlayController).toSelf();
        return container.get(TerminalBlockOverlayController);
    }

    beforeEach(() => {
        rafCallbacks = [];
        menuCalls = [];
        originalRaf = globalThis.requestAnimationFrame;
        globalThis.requestAnimationFrame = (callback: FrameRequestCallback) => {
            rafCallbacks.push(callback);
            return rafCallbacks.length;
        };

        mock = createMockTerminal();
        controller = createController(mock.term);
        controller.initialize();
    });

    afterEach(() => {
        controller.dispose();
        if (originalRaf) {
            globalThis.requestAnimationFrame = originalRaf;
        } else {
            delete (globalThis as Partial<typeof globalThis>).requestAnimationFrame;
        }
    });

    function addSampleBlock(startLine = 1, endLine = 4, id = '1'): { block: TerminalBlock; startMarker: IMarker; endMarker: IMarker } {
        const block: TerminalBlock = { id, command: 'ls', output: 'file.txt' };
        const startMarker = mock.createMarker(startLine);
        const endMarker = mock.createMarker(endLine);
        controller.addBlock(block, startMarker, endMarker);
        flushAnimationFrames();
        return { block, startMarker, endMarker };
    }

    describe('alternate buffer visibility', () => {
        it('hides the overlay container when switching to the alternate buffer and restores it on normal buffer', () => {
            addSampleBlock();
            const overlayContainer = mock.term.element!.querySelector('.terminal-block-overlay') as HTMLElement;
            const commandOverlay = overlayContainer.querySelector('.terminal-command-overlay') as HTMLElement;

            expect(overlayContainer.style.display).to.equal('');
            expect(commandOverlay.style.display).to.equal('flex');

            mock.switchBuffer('alternate');
            flushAnimationFrames();

            expect(overlayContainer.style.display).to.equal('none');

            mock.switchBuffer('normal');
            flushAnimationFrames();

            expect(overlayContainer.style.display).to.equal('');
            expect(commandOverlay.style.display).to.equal('flex');
        });

        it('keeps the overlay container hidden on resize and scroll while in the alternate buffer', () => {
            addSampleBlock();
            const overlayContainer = mock.term.element!.querySelector('.terminal-block-overlay') as HTMLElement;

            mock.switchBuffer('alternate');
            flushAnimationFrames();
            expect(overlayContainer.style.display).to.equal('none');

            mock.fireResize();
            flushAnimationFrames();
            expect(overlayContainer.style.display).to.equal('none');

            mock.dispatchViewportScroll();
            flushAnimationFrames();
            expect(overlayContainer.style.display).to.equal('none');
        });

        it('keeps the overlay container hidden when setEnabled(true) is called in the alternate buffer', () => {
            addSampleBlock();
            const overlayContainer = mock.term.element!.querySelector('.terminal-block-overlay') as HTMLElement;

            controller.setEnabled(false);
            mock.switchBuffer('alternate');
            flushAnimationFrames();

            controller.setEnabled(true);
            expect(overlayContainer.style.display).to.equal('none');

            flushAnimationFrames();
            expect(overlayContainer.style.display).to.equal('none');

            mock.switchBuffer('normal');
            flushAnimationFrames();
            expect(overlayContainer.style.display).to.equal('');
        });
    });

    describe('initialization and update scheduling', () => {
        it('initializes idempotently without duplicating the overlay container', () => {
            controller.initialize();
            const containers = mock.term.element!.querySelectorAll('.terminal-block-overlay');
            expect(containers.length).to.equal(1);
        });

        it('does not throw or create a container when term.element is undefined', () => {
            const headlessTerm = { ...mock.term, element: undefined } as unknown as Terminal;
            const headlessController = createController(headlessTerm);
            headlessController.initialize();
            headlessController.update();
            flushAnimationFrames();
            headlessController.dispose();
        });

        it('coalesces multiple update calls into a single animation frame', () => {
            controller.update();
            controller.update();
            controller.update();
            expect(rafCallbacks.length).to.equal(1);

            flushAnimationFrames();
            controller.update();
            expect(rafCallbacks.length).to.equal(1);
        });
    });

    describe('positioning, clipping, and marker eviction', () => {
        it('positions and sizes overlays from marker lines, viewportY, and rowHeight', () => {
            // 24 rows, 240px screen height => 10px per row
            addSampleBlock(2, 6);
            const commandOverlay = mock.term.element!.querySelector('.terminal-command-overlay') as HTMLElement;

            expect(commandOverlay.style.display).to.equal('flex');
            expect(commandOverlay.style.top).to.equal('20px');
            expect(commandOverlay.style.height).to.equal('40px');
        });

        it('clips overlays that extend above or below the visible viewport and hides those out of view', () => {
            // Block spans lines 10..30 (20 lines)
            addSampleBlock(10, 30);
            const commandOverlay = mock.term.element!.querySelector('.terminal-command-overlay') as HTMLElement;

            // viewportY = 0, visible lines 0..24 => block clipped to 10..24
            expect(commandOverlay.style.display).to.equal('flex');
            expect(commandOverlay.style.top).to.equal('100px');
            expect(commandOverlay.style.height).to.equal('140px');

            // viewportY = 15, visible lines 15..39 => block clipped at top to 15..30
            mock.setViewportY(15);
            mock.dispatchViewportScroll();
            flushAnimationFrames();
            expect(commandOverlay.style.display).to.equal('flex');
            expect(commandOverlay.style.top).to.equal('0px');
            expect(commandOverlay.style.height).to.equal('150px');

            // viewportY = 30 => completely above viewport
            mock.setViewportY(30);
            mock.dispatchViewportScroll();
            flushAnimationFrames();
            expect(commandOverlay.style.display).to.equal('none');

            // viewportY = 0, block at 30..35 => completely below viewport
            addSampleBlock(30, 35, '2');
            mock.setViewportY(0);
            mock.dispatchViewportScroll();
            flushAnimationFrames();
            const overlays = mock.term.element!.querySelectorAll('.terminal-command-overlay');
            expect((overlays[1] as HTMLElement).style.display).to.equal('none');
        });

        it('repositions overlays when the terminal scrolls without a viewport scroll event', () => {
            const { startMarker, endMarker } = addSampleBlock(5, 9);
            const commandOverlay = mock.term.element!.querySelector('.terminal-command-overlay') as HTMLElement;
            expect(commandOverlay.style.top).to.equal('50px');

            // A full scrollback trims the top lines while viewportY stays the same
            (startMarker as { line: number }).line = 3;
            (endMarker as { line: number }).line = 7;
            mock.fireScroll();
            flushAnimationFrames();

            expect(commandOverlay.style.top).to.equal('30px');
            expect(commandOverlay.style.height).to.equal('40px');
        });

        it('removes overlays whose tracked markers have been disposed', () => {
            const { startMarker, endMarker } = addSampleBlock(1, 4);
            expect(mock.term.element!.querySelectorAll('.terminal-command-overlay').length).to.equal(1);

            startMarker.dispose();
            controller.update();
            flushAnimationFrames();

            expect(mock.term.element!.querySelectorAll('.terminal-command-overlay').length).to.equal(0);
            expect(endMarker.isDisposed).to.equal(true);
        });

        it('bails out cleanly when terminal rows or screen height are zero', () => {
            addSampleBlock(1, 4);
            const commandOverlay = mock.term.element!.querySelector('.terminal-command-overlay') as HTMLElement;
            const prevTop = commandOverlay.style.top;

            mock.setRows(0);
            mock.setViewportY(2);
            controller.update();
            flushAnimationFrames();
            expect(commandOverlay.style.top).to.equal(prevTop);

            mock.setRows(24, 0);
            controller.update();
            flushAnimationFrames();
            expect(commandOverlay.style.top).to.equal(prevTop);
        });
    });

    describe('action button and hover interactions', () => {
        it('renders accessible action button and toggles active class on hover', () => {
            const { block } = addSampleBlock(1, 4);
            const overlay = mock.term.element!.querySelector('.terminal-command-overlay') as HTMLElement;
            const button = overlay.querySelector('button.terminal-block-actions-button') as HTMLButtonElement;

            expect(button).to.not.equal(undefined);
            expect(button.classList.contains('codicon-ellipsis')).to.equal(true);
            expect(button.title).to.equal('Terminal Block Actions');
            expect(button.getAttribute('aria-label')).to.equal('Terminal Block Actions');

            const MouseEventCtor = button.ownerDocument.defaultView!.MouseEvent;
            button.dispatchEvent(new MouseEventCtor('mouseenter'));
            expect(overlay.classList.contains('active')).to.equal(true);

            button.dispatchEvent(new MouseEventCtor('mouseleave'));
            expect(overlay.classList.contains('active')).to.equal(false);

            const clickEvent = new MouseEventCtor('click', { bubbles: true, cancelable: true });
            let propagationStopped = false;
            const origStopPropagation = clickEvent.stopPropagation.bind(clickEvent);
            clickEvent.stopPropagation = () => {
                propagationStopped = true;
                origStopPropagation();
            };

            button.dispatchEvent(clickEvent);

            expect(propagationStopped).to.equal(true);
            expect(clickEvent.defaultPrevented).to.equal(true);
            expect(menuCalls.length).to.equal(1);
            expect(menuCalls[0].block).to.equal(block);
        });
    });

    describe('addBlock guards and marker ownership', () => {
        it('tracks the given markers without disposing them', () => {
            const { startMarker, endMarker } = addSampleBlock(2, 6);

            expect(startMarker.isDisposed).to.equal(false);
            expect(endMarker.isDisposed).to.equal(false);
            expect(mock.term.element!.querySelectorAll('.terminal-command-overlay').length).to.equal(1);
        });

        it('ignores addBlock and disposes the given markers when disabled, disposed, or given disposed markers', () => {
            const block: TerminalBlock = { id: '1', command: 'ls', output: '' };
            const addWithMarkers = (startDisposed = false, endDisposed = false): IMarker[] => {
                const markers = [mock.createMarker(1), mock.createMarker(3)];
                if (startDisposed) {
                    markers[0].dispose();
                }
                if (endDisposed) {
                    markers[1].dispose();
                }
                controller.addBlock(block, markers[0], markers[1]);
                return markers;
            };

            const ignored = [...addWithMarkers(true), ...addWithMarkers(false, true)];

            controller.setEnabled(false);
            ignored.push(...addWithMarkers());
            controller.setEnabled(true);

            expect(mock.term.element!.querySelectorAll('.terminal-command-overlay').length).to.equal(0);

            controller.dispose();
            ignored.push(...addWithMarkers());
            expect(ignored.every(marker => marker.isDisposed)).to.equal(true);
        });
    });

    describe('scrollToBoundary', () => {
        it('scrolls to top and bottom boundaries for tall, short, and single-line blocks', () => {
            // rows = 24
            const { block: tallBlock } = addSampleBlock(10, 50, 'tall');
            const { block: shortBlock } = addSampleBlock(2, 8, 'short');
            const { block: singleLineBlock } = addSampleBlock(30, 30, 'single');

            controller.scrollToBoundary(tallBlock, TerminalBlockBoundary.Top);
            controller.scrollToBoundary(tallBlock, TerminalBlockBoundary.Bottom);
            controller.scrollToBoundary(shortBlock, TerminalBlockBoundary.Bottom);
            controller.scrollToBoundary(singleLineBlock, TerminalBlockBoundary.Bottom);

            // tall Top: 10
            // tall Bottom: max(0, (50 - 1) - (24 - 1)) = 26
            // short Bottom: max(0, (8 - 1) - 23) = 0
            // singleLine Bottom: lastBlockLine = max(30, 29) = 30 => 30 - 23 = 7
            expect(mock.scrollCalls).to.deep.equal([10, 26, 0, 7]);
        });

        it('is a no-op for unknown blocks or after clearBlocks', () => {
            const unknown: TerminalBlock = { id: 'missing', command: 'pwd', output: '' };
            controller.scrollToBoundary(unknown, TerminalBlockBoundary.Top);
            expect(mock.scrollCalls).to.deep.equal([]);

            const { block } = addSampleBlock(1, 5);
            controller.clearBlocks();
            controller.scrollToBoundary(block, TerminalBlockBoundary.Top);
            expect(mock.scrollCalls).to.deep.equal([]);
        });
    });

    describe('enablement and lifecycle cleanup', () => {
        it('hides individual command overlays when disabled and restores them when enabled', () => {
            addSampleBlock(1, 4);
            const overlayContainer = mock.term.element!.querySelector('.terminal-block-overlay') as HTMLElement;
            const commandOverlay = overlayContainer.querySelector('.terminal-command-overlay') as HTMLElement;

            controller.setEnabled(false);
            expect(overlayContainer.style.display).to.equal('none');
            expect(commandOverlay.style.display).to.equal('none');

            controller.setEnabled(true);
            flushAnimationFrames();
            expect(overlayContainer.style.display).to.equal('');
            expect(commandOverlay.style.display).to.equal('flex');
        });

        it('clearBlocks removes DOM elements and disposes tracked markers', () => {
            const { startMarker, endMarker } = addSampleBlock(1, 4);
            expect(mock.term.element!.querySelectorAll('.terminal-command-overlay').length).to.equal(1);

            controller.clearBlocks();

            expect(mock.term.element!.querySelectorAll('.terminal-command-overlay').length).to.equal(0);
            expect(startMarker.isDisposed).to.equal(true);
            expect(endMarker.isDisposed).to.equal(true);
        });

        it('dispose removes container, disposes markers, unsubscribes listeners, and is idempotent', () => {
            const { startMarker, endMarker } = addSampleBlock(1, 4);
            controller.dispose();
            controller.dispose();

            expect(mock.term.element!.querySelectorAll('.terminal-block-overlay').length).to.equal(0);
            expect(startMarker.isDisposed).to.equal(true);
            expect(endMarker.isDisposed).to.equal(true);

            mock.fireResize();
            mock.fireScroll();
            mock.switchBuffer('alternate');
            mock.dispatchViewportScroll();
            controller.update();
            controller.setEnabled(false);
            expect(rafCallbacks.length).to.equal(0);
        });
    });
});
