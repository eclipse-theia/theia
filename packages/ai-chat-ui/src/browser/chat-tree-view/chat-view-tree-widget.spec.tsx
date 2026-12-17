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
import { OpenerService } from '@theia/core/lib/browser';
import { MarkdownRender } from '../chat-response-renderer/markdown-part-renderer.js';
import { BLOCKED_RESOURCE_CLASS } from '../chat-response-renderer/block-external-resources.js';
import { TreeModel, TreeProps, TreeWidget } from '@theia/core/lib/browser/tree';
import { ContextMenuRenderer } from '@theia/core/lib/browser/context-menu-renderer';
import { ChatFindHighlighter } from '../chat-find/chat-find-highlighter.js';
import { ChatConversationRailMarker } from './chat-conversation-rail-service.js';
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

describe('chat-view-tree-widget conversation rail', () => {

    interface ScrollLocation { index: number, align: string, done?: () => void }

    class TestChatViewTreeWidget extends ChatViewTreeWidget {
        readonly scrolledToIndex: ScrollLocation[] = [];
        readonly scrolledIntoView: ScrollLocation[] = [];
        updateCount = 0;

        constructor() {
            super({} as TreeProps, {} as TreeModel, {} as ContextMenuRenderer);
            (this as unknown as { findHighlighter: Partial<ChatFindHighlighter> }).findHighlighter = {
                findRow: (root, nodeId) => root.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`) ?? undefined
            };
            this.view = {
                list: {
                    scrollToIndex: (location: ScrollLocation) => this.scrolledToIndex.push(location),
                    scrollIntoView: (location: ScrollLocation) => this.scrolledIntoView.push(location)
                }
            } as unknown as TreeWidget.View;
        }

        override update(): void {
            this.updateCount++;
        }

        addRow(node: RequestNode | ResponseNode, index: number): void {
            this.rows.set(node.id, { index, node, depth: 0 });
        }

        collapse(node: ResponseNode): void {
            this.collapsedNodeIds.add(node.id);
        }

        override isCollapsed(node: RequestNode | ResponseNode): boolean {
            return super.isCollapsed(node);
        }

        override isMessageCollapsed(nodeId: string): boolean {
            return super.isMessageCollapsed(nodeId);
        }

        override findResponsePartElement(nodeId: string, contentIndex: number): HTMLElement | undefined {
            return super.findResponsePartElement(nodeId, contentIndex);
        }

        reveal(marker: ChatConversationRailMarker): void {
            this.revealRailMarker(marker);
        }
    }

    const responseNode = { id: 'response', response: { isComplete: true } } as unknown as ResponseNode;
    const requestMarker: ChatConversationRailMarker = { id: 'request', kind: 'request', nodeId: 'request', requestId: 'request' };
    const partMarker: ChatConversationRailMarker = { id: 'response:1', kind: 'decision', nodeId: 'response', requestId: 'request', contentIndex: 1 };

    let widget: TestChatViewTreeWidget;
    let frames: (() => void)[];
    const originalRequestAnimationFrame = globalThis.requestAnimationFrame;

    /** Runs the pending frames. Returns how many frames ran until none was requested anymore. */
    const runFrames = (): number => {
        let count = 0;
        while (frames.length) {
            frames.shift()!();
            count++;
        }
        return count;
    };

    /** Renders the row of the response: a nested response of a delegated agent in the first part, then two more parts. */
    const mountResponseRow = (): HTMLElement => {
        const scroller = document.createElement('div');
        scroller.setAttribute('data-virtuoso-scroller', 'true');
        scroller.innerHTML = `<div class="theia-ChatNode" data-node-id="response">
            <div class="theia-ChatNodeHeader"></div>
            <div class="theia-ResponseNode">
                <div class="theia-ResponseNode-Content" id="part-0">
                    <div class="theia-ResponseNode"><div class="theia-ResponseNode-Content" id="nested"></div></div>
                </div>
                <div class="theia-ResponseNode-Content" id="part-1"></div>
                <div class="theia-ResponseNode-Content" id="part-2"></div>
            </div>
        </div>`;
        widget.node.appendChild(scroller);
        return scroller;
    };

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    beforeEach(() => {
        frames = [];
        globalThis.requestAnimationFrame = callback => frames.push(() => callback(0));
        widget = new TestChatViewTreeWidget();
        widget.addRow({ id: 'request', request: {} } as unknown as RequestNode, 3);
        widget.addRow(responseNode, 4);
    });

    afterEach(() => {
        widget.dispose();
        globalThis.requestAnimationFrame = originalRequestAnimationFrame;
    });

    it('finds the part of a response by its index, without the parts of a nested response', () => {
        mountResponseRow();
        expect(widget.findResponsePartElement('response', 0)?.id).to.equal('part-0');
        expect(widget.findResponsePartElement('response', 1)?.id).to.equal('part-1');
        expect(widget.findResponsePartElement('response', 3)).to.equal(undefined);
    });

    it('reveals the start of the row for a marker without a part', () => {
        widget.reveal(requestMarker);
        expect(widget.scrolledToIndex).to.deep.equal([{ index: 3, align: 'start' }]);
    });

    it('ignores a marker whose row does not exist', () => {
        widget.reveal({ ...requestMarker, nodeId: 'unknown' });
        expect(widget.scrolledToIndex).to.deep.equal([]);
        expect(widget.scrolledIntoView).to.deep.equal([]);
    });

    it('scrolls the part of a rendered response below the header of its message', () => {
        const scroller = mountResponseRow();
        Object.defineProperties(scroller, { scrollHeight: { value: 1000 }, clientHeight: { value: 400 } });
        scroller.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
        const part = scroller.querySelector<HTMLElement>('#part-1')!;
        part.getBoundingClientRect = () => ({ top: 350 }) as DOMRect;
        Object.defineProperty(scroller.querySelector('.theia-ChatNodeHeader'), 'offsetHeight', { value: 30 });

        widget.reveal(partMarker);
        expect(runFrames()).to.equal(1);
        expect(scroller.scrollTop).to.equal(220);
        expect(widget.scrolledToIndex).to.deep.equal([]);
    });

    it('expands a collapsed response before it reveals a part of it', () => {
        mountResponseRow();
        widget.collapse(responseNode);
        widget.reveal(partMarker);
        expect(widget.isCollapsed(responseNode)).to.equal(false);
        expect(widget.updateCount).to.equal(1);
    });

    it('knows whether the message a marker points to is collapsed', () => {
        expect(widget.isMessageCollapsed('response')).to.equal(false);
        widget.collapse(responseNode);
        expect(widget.isMessageCollapsed('response')).to.equal(true);
        expect(widget.isMessageCollapsed('request')).to.equal(false);
        expect(widget.isMessageCollapsed('unknown')).to.equal(false);
    });

    it('mounts the row of a response that is not rendered, then waits for the part', () => {
        widget.reveal(partMarker);
        expect(widget.scrolledIntoView.map(({ index, align }) => ({ index, align }))).to.deep.equal([{ index: 4, align: 'start' }]);

        const scroller = mountResponseRow();
        scroller.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
        Object.defineProperties(scroller, { scrollHeight: { value: 1000 }, clientHeight: { value: 400 } });
        scroller.querySelector<HTMLElement>('#part-1')!.getBoundingClientRect = () => ({ top: 50 }) as DOMRect;
        widget.scrolledIntoView[0].done!();
        expect(scroller.scrollTop).to.equal(50);
    });

    it('falls back to the start of the row when the part is never rendered', () => {
        widget.node.innerHTML = '<div data-node-id="response"></div>';
        widget.reveal(partMarker);
        // The first frame checks, 30 more wait for the part.
        expect(runFrames()).to.equal(31);
        expect(widget.scrolledToIndex).to.deep.equal([{ index: 4, align: 'start' }]);
    });
});
