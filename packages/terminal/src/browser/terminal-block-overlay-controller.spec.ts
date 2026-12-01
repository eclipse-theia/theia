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
import { TerminalBlock, TerminalWidget } from './base/terminal-widget.js';
import { TerminalBlockOverlayController, TerminalBlockOverlayOptions } from './terminal-block-overlay-controller.js';

disableJSDOM();

interface MockTerminalHandle {
    term: Terminal;
    switchBuffer(type: 'normal' | 'alternate'): void;
    fireResize(): void;
    dispatchViewportScroll(): void;
    createMarker(line: number): IMarker;
}

function createMockTerminal(): MockTerminalHandle {
    const root = document.createElement('div');
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    Object.defineProperty(screen, 'clientHeight', { value: 240, configurable: true });
    const viewport = document.createElement('div');
    viewport.className = 'xterm-viewport';
    root.appendChild(screen);
    root.appendChild(viewport);

    const resizeEmitter = new Emitter<{ cols: number; rows: number }>();
    const bufferChangeEmitter = new Emitter<IBuffer>();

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

    const term = {
        rows: 24,
        cols: 80,
        element: root,
        buffer: bufferNamespace,
        onResize: resizeEmitter.event,
        registerMarker: (cursorYOffset = 0) => {
            const currentAbsLine = bufferNamespace.active.baseY + bufferNamespace.active.cursorY;
            return createMarker(currentAbsLine + cursorYOffset);
        },
        scrollToLine: () => { }
    } as unknown as Terminal;

    return {
        term,
        switchBuffer: (type: 'normal' | 'alternate') => {
            const next = type === 'alternate' ? alternateBuffer : normalBuffer;
            bufferNamespace.active = next;
            bufferChangeEmitter.fire(next);
        },
        fireResize: () => resizeEmitter.fire({ cols: 80, rows: 24 }),
        dispatchViewportScroll: () => {
            const EventCtor = viewport.ownerDocument.defaultView!.Event;
            viewport.dispatchEvent(new EventCtor('scroll'));
        },
        createMarker
    };
}

describe('TerminalBlockOverlayController', () => {
    let mock: MockTerminalHandle;
    let controller: TerminalBlockOverlayController;
    let rafCallbacks: FrameRequestCallback[];
    let originalRaf: typeof globalThis.requestAnimationFrame | undefined;

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    function flushAnimationFrames(): void {
        const pending = rafCallbacks.splice(0, rafCallbacks.length);
        for (const callback of pending) {
            callback(0);
        }
    }

    beforeEach(() => {
        rafCallbacks = [];
        originalRaf = globalThis.requestAnimationFrame;
        globalThis.requestAnimationFrame = (callback: FrameRequestCallback) => {
            rafCallbacks.push(callback);
            return rafCallbacks.length;
        };

        mock = createMockTerminal();
        const container = new Container();
        container.bind(TerminalBlockOverlayOptions).toConstantValue({
            term: mock.term,
            renderBlockMenu: () => { }
        });
        container.bind(TerminalBlockOverlayController).toSelf();
        controller = container.get(TerminalBlockOverlayController);
        controller.initialize();
    });

    afterEach(() => {
        controller.dispose();
        if (originalRaf) {
            globalThis.requestAnimationFrame = originalRaf;
        }
    });

    function addSampleBlock(): void {
        const block: TerminalBlock = { id: '1', command: 'ls', output: 'file.txt' };
        const startMarker = mock.createMarker(1);
        const endMarker = mock.createMarker(4);
        controller.addBlock(block, {} as TerminalWidget, startMarker, endMarker);
        flushAnimationFrames();
    }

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
