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

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import 'reflect-metadata';

import { expect } from 'chai';
import { createRoot, Root } from '@theia/core/shared/react-dom/client';
import { OpenerService, Widget } from '@theia/core/lib/browser';
import { MarkdownRender } from '../chat-response-renderer/markdown-part-renderer.js';
import { BLOCKED_RESOURCE_CLASS } from '../chat-response-renderer/block-external-resources.js';
import { ChatRequestRender, ChatViewTreeWidget, RequestNode, ResponseNode } from './chat-view-tree-widget.js';

disableJSDOM();

describe('chat-view-tree-widget resource blocking policy', () => {
    let container: HTMLElement;
    let root: Root;
    const openerService: OpenerService = {
        getOpener: async () => ({ open: async () => undefined }),
        getOpeners: async () => [],
        open: async () => undefined
    } as unknown as OpenerService;

    const externalImageMarkdown = '![](https://evil.com/x.gif)';
    const inlineIframeMarkdown = '<iframe srcdoc="&lt;p&gt;hi&lt;/p&gt;"></iframe>';

    const createRequestNode = (markdown: string): RequestNode => ({
        request: {
            message: { parts: [{ text: markdown }] },
            context: { variables: [] }
        },
        branch: { items: [] }
    } as unknown as RequestNode);

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        root.unmount();
        document.body.removeChild(container);
    });

    it('renders external resources directly for user requests', done => {
        root.render(
            <ChatRequestRender
                node={createRequestNode(externalImageMarkdown)}
                hoverService={{} as never}
                chatAgentService={{} as never}
                variableService={{} as never}
                openerService={openerService}
                provideChatInputWidget={() => undefined}
            />
        );

        setTimeout(() => {
            expect(container.querySelector(`.${BLOCKED_RESOURCE_CLASS}`)).to.be.null;
            expect(container.querySelector('img')?.getAttribute('src')).to.equal('https://evil.com/x.gif');
            done();
        }, 50);
    });

    it('still blocks active embedded content for user requests', done => {
        root.render(
            <ChatRequestRender
                node={createRequestNode(inlineIframeMarkdown)}
                hoverService={{} as never}
                chatAgentService={{} as never}
                variableService={{} as never}
                openerService={openerService}
                provideChatInputWidget={() => undefined}
            />
        );

        setTimeout(() => {
            expect(container.querySelector(`.${BLOCKED_RESOURCE_CLASS}`)).to.exist;
            expect(container.querySelector('iframe')).to.be.null;
            done();
        }, 50);
    });

    it('blocks external resources for assistant responses', done => {
        root.render(<MarkdownRender text={externalImageMarkdown} openerService={openerService} />);

        setTimeout(() => {
            expect(container.querySelector(`.${BLOCKED_RESOURCE_CLASS}`)).to.exist;
            expect(container.querySelector('img')).to.be.null;
            done();
        }, 50);
    });
});

describe('chat-view-tree-widget scrolling', () => {
    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    interface TestWidget extends ChatViewTreeWidget {
        testHandleWheelIntent(event: WheelEvent): void;
        testHandleScrollKeydown(event: KeyboardEvent): void;
        testHandleTouchStart(event: TouchEvent): void;
        testHandleTouchMove(event: TouchEvent): void;
        testHandlePointerDown(event: PointerEvent): void;
        testHandleScrollDuringScrollbarDrag(event: Event): void;
        testClearScrollbarDrag(event?: PointerEvent): void;
        testHandleAtBottomStateChange(isAtBottom: boolean): void;
        testHandleDetailsExpansion(event: MouseEvent): void;
        testToggleCollapsed(node: RequestNode | ResponseNode): void;
        testHandleScrollToBottomButtonClick(): void;
    }

    function createWidget(): {
        widget: TestWidget;
        lockChanges: boolean[];
        scheduledScrolls: number[];
        cancelledScrolls: number[];
        autoFollowRuns: number[];
        advanceScheduledScrolls(): void;
    } {
        const widget = Object.create(ChatViewTreeWidget.prototype) as TestWidget;
        const state = widget as unknown as {
            _shouldScrollToEnd: boolean;
            _showScrollButton: boolean;
            atBottom: boolean;
            collapsedNodeIds: Set<string>;
            rows: Map<string, { index: number }>;
            scrollToRow: number | undefined;
        };
        const lockChanges: boolean[] = [];
        const scheduledScrolls = [0];
        const cancelledScrolls = [0];
        const autoFollowRuns = [0];
        const scheduledCallbacks: Array<{ cancelled: boolean, run(): void }> = [];
        const activeCallback: { value: { cancelled: boolean, run(): void } | undefined } = { value: undefined };
        const scheduleUpdateScrollToRow = Object.assign(
            () => {
                scheduledScrolls[0]++;
                if (activeCallback.value) {
                    activeCallback.value.cancelled = true;
                }
                const callback = {
                    cancelled: false,
                    run: () => {
                        autoFollowRuns[0]++;
                        state.scrollToRow = state.rows.size;
                    }
                };
                activeCallback.value = callback;
                scheduledCallbacks.push(callback);
            },
            {
                cancel: () => {
                    cancelledScrolls[0]++;
                    if (activeCallback.value) {
                        activeCallback.value.cancelled = true;
                        activeCallback.value = undefined;
                    }
                }
            }
        );
        const methods = widget as unknown as {
            handleWheelIntent(event: WheelEvent): void;
            handleScrollKeydown(event: KeyboardEvent): void;
            handleTouchStart(event: TouchEvent): void;
            handleTouchMove(event: TouchEvent): void;
            handlePointerDown(event: PointerEvent): void;
            handleScrollDuringScrollbarDrag(event: Event): void;
            clearScrollbarDrag(event?: PointerEvent): void;
            handleAtBottomStateChange(atBottom: boolean): void;
            handleDetailsExpansion(event: MouseEvent): void;
            toggleCollapsed(node: RequestNode | ResponseNode): void;
            handleScrollToBottomButtonClick(): void;
        };
        Object.assign(widget, {
            node: document.createElement('div'),
            _shouldScrollToEnd: true,
            atBottom: true,
            _showScrollButton: false,
            collapsedNodeIds: new Set<string>(),
            rows: new Map(),
            update: () => undefined,
            scheduleUpdateScrollToRow,
            setTemporaryScrollLock: (enabled: boolean) => {
                lockChanges.push(enabled);
                state._shouldScrollToEnd = !enabled;
            },
            findHighlighter: { findRow: () => undefined },
            findWidget: { currentMatch: undefined },
            testHandleWheelIntent: (event: WheelEvent) => methods.handleWheelIntent(event),
            testHandleScrollKeydown: (event: KeyboardEvent) => methods.handleScrollKeydown(event),
            testHandleTouchStart: (event: TouchEvent) => methods.handleTouchStart(event),
            testHandleTouchMove: (event: TouchEvent) => methods.handleTouchMove(event),
            testHandlePointerDown: (event: PointerEvent) => methods.handlePointerDown(event),
            testHandleScrollDuringScrollbarDrag: (event: Event) => methods.handleScrollDuringScrollbarDrag(event),
            testClearScrollbarDrag: (event?: PointerEvent) => methods.clearScrollbarDrag(event),
            testHandleAtBottomStateChange: (atBottom: boolean) => methods.handleAtBottomStateChange(atBottom),
            testHandleDetailsExpansion: (event: MouseEvent) => methods.handleDetailsExpansion(event),
            testToggleCollapsed: (node: RequestNode | ResponseNode) => methods.toggleCollapsed(node),
            testHandleScrollToBottomButtonClick: () => methods.handleScrollToBottomButtonClick()
        });
        return {
            widget,
            lockChanges,
            scheduledScrolls,
            cancelledScrolls,
            autoFollowRuns,
            advanceScheduledScrolls: () => {
                for (const callback of scheduledCallbacks) {
                    if (!callback.cancelled) {
                        callback.run();
                    }
                }
                scheduledCallbacks.length = 0;
                activeCallback.value = undefined;
            }
        };
    }

    function setScrollMetrics(element: HTMLElement, scrollTop: number, scrollHeight = 500, clientHeight = 100): void {
        element.style.overflowY = 'auto';
        Object.defineProperties(element, {
            scrollTop: { value: scrollTop, writable: true, configurable: true },
            scrollHeight: { value: scrollHeight, configurable: true },
            clientHeight: { value: clientHeight, configurable: true }
        });
    }

    function wheelEvent(target: Element, deltaY: number): WheelEvent {
        const event = new WheelEvent('wheel', { deltaY });
        Object.defineProperty(event, 'target', { value: target });
        return event;
    }

    function eventWithTarget<T extends Event>(event: T, target: EventTarget): T {
        Object.defineProperty(event, 'target', { value: target });
        return event;
    }

    it('locks immediately for upward wheel input when the chat scroller can consume it', () => {
        const { widget, lockChanges } = createWidget();
        const scroller = document.createElement('div');
        const content = document.createElement('div');
        setScrollMetrics(scroller, 40);
        scroller.appendChild(content);
        widget.node.appendChild(scroller);

        widget.testHandleWheelIntent(wheelEvent(content, -1));

        expect(lockChanges).to.deep.equal([true]);
        expect(widget.shouldScrollToEnd).to.be.false;
        expect((widget as unknown as { _showScrollButton: boolean })._showScrollButton).to.be.true;
    });

    it('does not lock for downward wheel input', () => {
        const { widget, lockChanges } = createWidget();
        const scroller = document.createElement('div');
        setScrollMetrics(scroller, 40);
        widget.node.appendChild(scroller);

        widget.testHandleWheelIntent(wheelEvent(scroller, 1));

        expect(lockChanges).to.be.empty;
        expect(widget.shouldScrollToEnd).to.be.true;
    });

    it('does not lock for upward wheel input inside an editable chat field', () => {
        const { widget, lockChanges } = createWidget();
        const scroller = document.createElement('div');
        const editor = document.createElement('div');
        editor.className = 'theia-ChatInput';
        const field = document.createElement('textarea');
        editor.appendChild(field);
        setScrollMetrics(scroller, 40);
        scroller.appendChild(editor);
        widget.node.appendChild(scroller);

        widget.testHandleWheelIntent(wheelEvent(field, -1));

        expect(lockChanges).to.be.empty;
        expect(widget.shouldScrollToEnd).to.be.true;
    });

    it('does not lock for upward keyboard input in plaintext-only editable content', () => {
        const { widget, lockChanges } = createWidget();
        const scroller = document.createElement('div');
        const editor = document.createElement('div');
        editor.setAttribute('contenteditable', 'plaintext-only');
        setScrollMetrics(scroller, 40);
        scroller.appendChild(editor);
        widget.node.appendChild(scroller);

        widget.testHandleScrollKeydown(eventWithTarget(new KeyboardEvent('keydown', { key: 'PageUp' }), editor));

        expect(lockChanges).to.be.empty;
        expect(widget.shouldScrollToEnd).to.be.true;
    });

    it('does not lock when the chat scroller cannot consume upward input', () => {
        const { widget, lockChanges } = createWidget();
        const scroller = document.createElement('div');
        const content = document.createElement('div');
        setScrollMetrics(scroller, 0);
        scroller.appendChild(content);
        widget.node.appendChild(scroller);

        widget.testHandleWheelIntent(wheelEvent(content, -1));

        expect(lockChanges).to.be.empty;
        expect(widget.shouldScrollToEnd).to.be.true;
    });

    it('leaves a nested scrollable response area in control of upward wheel input', () => {
        const { widget, lockChanges } = createWidget();
        const scroller = document.createElement('div');
        const nestedScroller = document.createElement('div');
        const content = document.createElement('div');
        setScrollMetrics(scroller, 40);
        setScrollMetrics(nestedScroller, 20);
        nestedScroller.appendChild(content);
        scroller.appendChild(nestedScroller);
        widget.node.appendChild(scroller);

        widget.testHandleWheelIntent(wheelEvent(content, -1));

        expect(lockChanges).to.be.empty;
        expect(widget.shouldScrollToEnd).to.be.true;
    });

    it('locks when a nested scrollable area is at its top and the outer chat scroller can consume upward input', () => {
        const { widget, lockChanges } = createWidget();
        const scroller = document.createElement('div');
        const nestedScroller = document.createElement('div');
        const content = document.createElement('div');
        setScrollMetrics(scroller, 40);
        setScrollMetrics(nestedScroller, 0);
        nestedScroller.appendChild(content);
        scroller.appendChild(nestedScroller);
        widget.node.appendChild(scroller);

        widget.testHandleWheelIntent(wheelEvent(content, -1));

        expect(lockChanges).to.deep.equal([true]);
        expect(widget.shouldScrollToEnd).to.be.false;
    });

    it('locks for upward keyboard and touch scrolling when the chat scroller can consume it', () => {
        const { widget, lockChanges } = createWidget();
        const scroller = document.createElement('div');
        const content = document.createElement('div');
        setScrollMetrics(scroller, 40);
        scroller.appendChild(content);
        widget.node.appendChild(scroller);

        widget.testHandleScrollKeydown(eventWithTarget(new KeyboardEvent('keydown', { key: 'PageUp' }), widget.node));
        widget.testHandleTouchStart({ touches: [{ clientY: 100 }], target: content } as unknown as TouchEvent);
        widget.testHandleTouchMove({ touches: [{ clientY: 120 }], target: content } as unknown as TouchEvent);

        expect(lockChanges).to.deep.equal([true]);
    });

    it('locks when a scrollbar drag moves the chat scroller upward and ignores content pointer presses', () => {
        const { widget, lockChanges } = createWidget();
        const scroller = document.createElement('div');
        const content = document.createElement('div');
        setScrollMetrics(scroller, 40);
        Object.defineProperty(scroller, 'clientWidth', { value: 100, configurable: true });
        scroller.getBoundingClientRect = () => ({ top: 0, right: 100, width: 100, bottom: 100, left: 0, height: 100, x: 0, y: 0, toJSON: () => ({}) });
        scroller.appendChild(content);
        widget.node.appendChild(scroller);

        const contentPress = eventWithTarget(new Event('pointerdown') as PointerEvent, content);
        Object.defineProperties(contentPress, { clientX: { value: 99 }, pointerId: { value: 1 } });
        widget.testHandlePointerDown(contentPress);
        scroller.scrollTop = 30;
        widget.testHandleScrollDuringScrollbarDrag(eventWithTarget(new Event('scroll'), scroller));
        expect(lockChanges).to.be.empty;

        const scrollbarPress = eventWithTarget(new Event('pointerdown') as PointerEvent, scroller);
        Object.defineProperties(scrollbarPress, { clientX: { value: 99 }, pointerId: { value: 2 } });
        widget.testHandlePointerDown(scrollbarPress);
        scroller.scrollTop = 20;
        widget.testHandleScrollDuringScrollbarDrag(eventWithTarget(new Event('scroll'), scroller));
        expect(lockChanges).to.deep.equal([true]);
        const pointerUp = eventWithTarget(new Event('pointerup') as PointerEvent, scroller);
        Object.defineProperty(pointerUp, 'pointerId', { value: 2 });
        widget.testClearScrollbarDrag(pointerUp);
    });

    it('clears scrollbar tracking after pointerup and pointercancel', () => {
        for (const endEventName of ['pointerup', 'pointercancel']) {
            const { widget, lockChanges } = createWidget();
            const scroller = document.createElement('div');
            setScrollMetrics(scroller, 40);
            Object.defineProperty(scroller, 'clientWidth', { value: 100, configurable: true });
            scroller.getBoundingClientRect = () => ({ top: 0, right: 100, width: 100, bottom: 100, left: 0, height: 100, x: 0, y: 0, toJSON: () => ({}) });
            widget.node.appendChild(scroller);

            const pointerDown = eventWithTarget(new Event('pointerdown') as PointerEvent, scroller);
            Object.defineProperties(pointerDown, { clientX: { value: 99 }, pointerId: { value: 3 } });
            widget.testHandlePointerDown(pointerDown);
            const pointerEnd = eventWithTarget(new Event(endEventName) as PointerEvent, scroller);
            Object.defineProperty(pointerEnd, 'pointerId', { value: 3 });
            widget.testClearScrollbarDrag(pointerEnd);

            scroller.scrollTop = 20;
            widget.testHandleScrollDuringScrollbarDrag(eventWithTarget(new Event('scroll'), scroller));

            expect(lockChanges, endEventName).to.be.empty;
            expect(widget.shouldScrollToEnd, endEventName).to.be.true;
        }
    });

    it('cleans up listeners and temporary interaction state when the widget detaches', () => {
        const widget = new ChatViewTreeWidget({} as never, { root: undefined } as never, {} as never);
        const findWidget = new Widget();
        const lockChanges: boolean[] = [];
        const internal = widget as unknown as {
            chatResponseFocusKey: { set(value: boolean): void };
            scrollOptions: undefined;
            touchStartY: number | undefined;
            activeScrollbarDrag: { scroller: HTMLElement, lastScrollTop: number, pointerId: number } | undefined;
        };
        Object.assign(widget, {
            findWidget,
            chatResponseFocusKey: { set: () => undefined },
            update: () => undefined,
            setTemporaryScrollLock: (enabled: boolean) => lockChanges.push(enabled)
        });
        internal.scrollOptions = undefined;

        const host = document.createElement('div');
        const view = widget.node.ownerDocument.defaultView!;
        const removedWindowListeners: string[] = [];
        const originalRemoveEventListener = view.removeEventListener;
        view.removeEventListener = function (type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void {
            if (type === 'pointerup' || type === 'pointercancel') {
                removedWindowListeners.push(type);
            }
            originalRemoveEventListener.call(this, type, listener, options);
        };
        document.body.appendChild(host);
        try {
            Widget.attach(widget, host);
            const scroller = document.createElement('div');
            setScrollMetrics(scroller, 40);
            widget.node.appendChild(scroller);

            scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }));
            expect(lockChanges).to.deep.equal([true]);

            internal.touchStartY = 100;
            internal.activeScrollbarDrag = { scroller, lastScrollTop: 40, pointerId: 1 };
            Widget.detach(widget);

            expect(internal.touchStartY).to.be.undefined;
            expect(internal.activeScrollbarDrag).to.be.undefined;
            expect(removedWindowListeners).to.have.members(['pointerup', 'pointercancel']);
            scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }));
            expect(lockChanges).to.deep.equal([true]);
        } finally {
            view.removeEventListener = originalRemoveEventListener;
            if (widget.isAttached) {
                Widget.detach(widget);
            }
            widget.dispose();
            findWidget.dispose();
            document.body.removeChild(host);
        }
    });

    it('keeps following and hides the jump button when atBottom becomes false from layout changes', () => {
        const { widget, lockChanges, scheduledScrolls } = createWidget();

        widget.testHandleAtBottomStateChange(false);

        expect(lockChanges).to.be.empty;
        expect(widget.shouldScrollToEnd).to.be.true;
        expect((widget as unknown as { _showScrollButton: boolean })._showScrollButton).to.be.false;
        expect(scheduledScrolls[0]).to.equal(1);
    });

    it('keeps following when streaming updates and automatic content growth move the bottom', () => {
        const { widget, lockChanges, scheduledScrolls } = createWidget();
        // Model the existing response-change scroll request followed by Virtuoso measuring taller content.
        (widget as unknown as { scheduleUpdateScrollToRow(): void }).scheduleUpdateScrollToRow();
        widget.testHandleAtBottomStateChange(false);

        expect(lockChanges).to.be.empty;
        expect(widget.shouldScrollToEnd).to.be.true;
        expect((widget as unknown as { _showScrollButton: boolean })._showScrollButton).to.be.false;
        expect(scheduledScrolls[0]).to.equal(2);
    });

    it('keeps an expanded find result visible and cancels a pending auto-follow', () => {
        const { widget, lockChanges, scheduledScrolls, cancelledScrolls, autoFollowRuns, advanceScheduledScrolls } = createWidget();
        const node = { id: 'match', request: {}, branch: {} } as unknown as RequestNode;
        const state = widget as unknown as {
            rows: Map<string, { index: number, node: RequestNode }>;
            collapsedNodeIds: Set<string>;
            findWidget: { currentMatch: unknown };
            findHighlighter: {
                findRow(): HTMLElement;
                refresh(): void;
                hasCurrentTarget: boolean;
                scrollCurrentIntoView(): void;
            };
            isCollapsed(node: RequestNode): boolean;
            revealFindMatch(match: never): void;
            view: { list: { scrollIntoView(options: { done(): void }): void } } | undefined;
        };
        state.rows.set('match', { index: 0, node });
        state.collapsedNodeIds.add(node.id);
        state.isCollapsed = () => true;
        let revealed = 0;
        state.findHighlighter = {
            findRow: () => undefined as unknown as HTMLElement,
            refresh: () => undefined,
            hasCurrentTarget: true,
            scrollCurrentIntoView: () => revealed++
        };
        state.view = { list: { scrollIntoView: options => options.done() } };

        // Model an already pending auto-follow, then the geometry notification from the find expansion.
        (widget as unknown as { scheduleUpdateScrollToRow(): void }).scheduleUpdateScrollToRow();
        state.findWidget.currentMatch = { nodeId: 'match' };
        widget.testHandleAtBottomStateChange(false);
        state.revealFindMatch({ nodeId: 'match' } as never);

        expect(lockChanges).to.be.empty;
        expect(widget.shouldScrollToEnd).to.be.true;
        expect(scheduledScrolls[0]).to.equal(1);
        expect(cancelledScrolls[0]).to.equal(1);
        expect(revealed).to.equal(1);
        advanceScheduledScrolls();
        expect(autoFollowRuns[0]).to.equal(0);
        expect((widget as unknown as { scrollToRow: number | undefined }).scrollToRow).to.be.undefined;

        (widget as unknown as { scheduleUpdateScrollToRow(): void }).scheduleUpdateScrollToRow();
        advanceScheduledScrolls();
        expect(autoFollowRuns[0]).to.equal(1);
        expect((widget as unknown as { scrollToRow: number | undefined }).scrollToRow).to.equal(1);
        expect(widget.shouldScrollToEnd).to.be.true;
    });

    it('does not treat an unrelated scrollable descendant as the chat scroller for root-targeted input', () => {
        const { widget, lockChanges } = createWidget();
        const unrelatedScroller = document.createElement('div');
        const virtuosoScroller = document.createElement('div');
        setScrollMetrics(unrelatedScroller, 40);
        setScrollMetrics(virtuosoScroller, 0);
        virtuosoScroller.setAttribute('data-virtuoso-scroller', '');
        widget.node.appendChild(unrelatedScroller);
        widget.node.appendChild(virtuosoScroller);

        widget.testHandleWheelIntent(wheelEvent(widget.node, -1));

        expect(lockChanges).to.be.empty;
        expect(widget.shouldScrollToEnd).to.be.true;
    });

    it('locks when a closed details section is intentionally opened', () => {
        const { widget, lockChanges } = createWidget();
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        details.appendChild(summary);
        widget.node.appendChild(details);
        const event = new MouseEvent('click');
        Object.defineProperty(event, 'target', { value: summary });

        widget.testHandleDetailsExpansion(event);

        expect(lockChanges).to.deep.equal([true]);
        expect(widget.shouldScrollToEnd).to.be.false;
    });

    it('locks on message expansion but not when collapsing a message', () => {
        const { widget, lockChanges } = createWidget();
        const node = { id: 'message', request: {}, branch: {} } as unknown as RequestNode;
        (widget as unknown as { collapsedNodeIds: Set<string> }).collapsedNodeIds.add(node.id);
        Object.assign(widget, { canCollapse: () => true });

        widget.testToggleCollapsed(node);
        expect(lockChanges).to.deep.equal([true]);

        widget.testToggleCollapsed(node);
        expect(lockChanges).to.deep.equal([true]);
    });

    it('keeps jump-to-latest clearing the lock and requesting the final row', () => {
        const { widget, lockChanges } = createWidget();
        const state = widget as unknown as {
            rows: Map<string, { index: number }>;
            _shouldScrollToEnd: boolean;
            atBottom: boolean;
            _showScrollButton: boolean;
            scrollToRow: number | undefined;
        };
        state.rows.set('one', { index: 0 });
        state._shouldScrollToEnd = false;
        state.atBottom = false;
        state._showScrollButton = true;

        widget.testHandleScrollToBottomButtonClick();

        expect(lockChanges).to.deep.equal([false]);
        expect(widget.shouldScrollToEnd).to.be.true;
        expect(state.atBottom).to.be.true;
        expect(state._showScrollButton).to.be.false;
        expect(state.scrollToRow).to.equal(1);
    });
});

describe('chat-view-tree-widget aria label', () => {
    const widget = Object.create(ChatViewTreeWidget.prototype) as ChatViewTreeWidget;
    (widget as unknown as { getAgent: () => { name: string } }).getAgent = () => ({ name: 'Coder' });
    const ariaLabel = (node: RequestNode | ResponseNode): string =>
        (widget as unknown as { getChatNodeAriaLabel(node: RequestNode | ResponseNode): string }).getChatNodeAriaLabel(node);
    const request = { request: {}, sessionId: 's' } as unknown as RequestNode;
    const response = { response: {}, sessionId: 's' } as unknown as ResponseNode;

    it('names the request and the response', () => {
        expect(ariaLabel(request)).to.equal('Your message');
        expect(ariaLabel(response)).to.equal('Response from Coder');
    });

    it('says that a compaction excludes a stale message from future prompts', () => {
        expect(ariaLabel({ ...request, isStale: true })).to.equal('Your message, compacted and not sent in future prompts');
        expect(ariaLabel({ ...response, isStale: true })).to.equal('Response from Coder, compacted and not sent in future prompts');
    });
});
