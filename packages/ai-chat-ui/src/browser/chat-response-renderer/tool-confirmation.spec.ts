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

import { enableJSDOM, enableReactActEnvironment } from '@theia/core/lib/browser/test/jsdom';

let disableJSDOM = enableJSDOM();
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import * as sinon from 'sinon';
import { ContextMenuRenderer, OpenerService, RenderContextMenuOptions } from '@theia/core/lib/browser';
import { ToolRequest } from '@theia/ai-core';
import { ToolCallChatResponseContent } from '@theia/ai-chat/lib/common';
import { ToolConfirmationMode as ToolConfirmationPreferenceMode } from '@theia/ai-chat/lib/common/chat-tool-preferences';
import { ToolConfirmationManager } from '@theia/ai-chat/lib/browser/chat-tool-preference-bindings';
import { flushSync } from '@theia/core/shared/react-dom';
import { createRoot } from '@theia/core/shared/react-dom/client';
import * as React from '@theia/core/shared/react';
import {
    ConfirmationScope,
    CountdownTimer,
    CountdownTimerProps,
    ToolConfirmationActions,
    ToolConfirmationCallbacks,
    ToolConfirmationActionsProps,
    ToolConfirmationProps,
    withToolCallConfirmation
} from './tool-confirmation.js';

const mockContextMenuRenderer = {} as ContextMenuRenderer;
const mockOpenerService = {} as OpenerService;

disableJSDOM();

describe('Tool Confirmation Types', () => {
    describe('ConfirmationScope', () => {
        it('should accept valid scopes', () => {
            const scopes: ConfirmationScope[] = ['once', 'session', 'forever'];
            expect(scopes).to.have.length(3);
        });
    });

    describe('ToolConfirmationCallbacks', () => {
        it('should define required callback properties', () => {
            const callbacks: ToolConfirmationCallbacks = {
                onAllow: (_scope: ConfirmationScope) => { },
                onDeny: (_scope: ConfirmationScope, _reason?: string) => { }
            };
            expect(callbacks.onAllow).to.be.a('function');
            expect(callbacks.onDeny).to.be.a('function');
        });

        it('should allow optional toolRequest', () => {
            const callbacks: ToolConfirmationCallbacks = {
                toolRequest: { id: 'test', name: 'test', handler: async () => '', parameters: { type: 'object', properties: {} } },
                onAllow: () => { },
                onDeny: () => { }
            };
            expect(callbacks.toolRequest).to.exist;
        });
    });

    describe('ToolConfirmationActionsProps', () => {
        it('should extend ToolConfirmationCallbacks with toolName', () => {
            const props: ToolConfirmationActionsProps = {
                toolName: 'testTool',
                onAllow: () => { },
                onDeny: () => { },
                contextMenuRenderer: mockContextMenuRenderer
            };
            expect(props.toolName).to.equal('testTool');
        });

        it('should support confirmAlwaysAllow string in toolRequest', () => {
            const props: ToolConfirmationActionsProps = {
                toolName: 'dangerousTool',
                toolRequest: {
                    id: 'test',
                    name: 'test',
                    handler: async () => '',
                    parameters: { type: 'object', properties: {} },
                    confirmAlwaysAllow: 'This tool can modify system files.'
                },
                onAllow: () => { },
                onDeny: () => { },
                contextMenuRenderer: mockContextMenuRenderer
            };
            expect(props.toolRequest?.confirmAlwaysAllow).to.equal('This tool can modify system files.');
        });

        it('should support confirmAlwaysAllow boolean in toolRequest', () => {
            const props: ToolConfirmationActionsProps = {
                toolName: 'dangerousTool',
                toolRequest: {
                    id: 'test',
                    name: 'test',
                    handler: async () => '',
                    parameters: { type: 'object', properties: {} },
                    confirmAlwaysAllow: true
                },
                onAllow: () => { },
                onDeny: () => { },
                contextMenuRenderer: mockContextMenuRenderer
            };
            expect(props.toolRequest?.confirmAlwaysAllow).to.be.true;
        });
    });

    describe('CountdownTimerProps', () => {
        it('should accept a response with confirmationTimeout', () => {
            const response = { kind: 'toolCall', confirmationTimeout: 30 } as ToolCallChatResponseContent;
            const props: CountdownTimerProps = { response };
            expect(props.response.confirmationTimeout).to.equal(30);
        });

        it('should accept a response without confirmationTimeout', () => {
            const response = { kind: 'toolCall' } as ToolCallChatResponseContent;
            const props: CountdownTimerProps = { response };
            expect(props.response.confirmationTimeout).to.be.undefined;
        });
    });

    describe('CountdownTimer', () => {
        let clock: sinon.SinonFakeTimers;
        let container: HTMLDivElement;
        let root: ReturnType<typeof createRoot>;

        beforeEach(() => {
            disableJSDOM = enableJSDOM();
            clock = sinon.useFakeTimers();
            container = document.createElement('div');
            root = createRoot(container);
        });

        afterEach(async () => {
            await React.act(async () => root.unmount());
            clock.restore();
            disableJSDOM();
        });

        it('shows elapsed background time on mount and continues from the same deadline after remount', () => {
            const response = { confirmationTimeout: 30, confirmationDeadline: Date.now() + 30_000 } as ToolCallChatResponseContent;
            clock.tick(10_000);
            flushSync(() => root.render(React.createElement(CountdownTimer, { response })));
            expect(container.textContent).to.equal('Auto-cancels in 0:20');

            flushSync(() => clock.tick(3000));
            expect(container.textContent).to.equal('Auto-cancels in 0:17');
            flushSync(() => root.unmount());
            clock.tick(5000);
            root = createRoot(container);
            flushSync(() => root.render(React.createElement(CountdownTimer, { response })));
            expect(container.textContent).to.equal('Auto-cancels in 0:12');
        });

        it('renders a compact time with the full accessible label', () => {
            const response = { confirmationDeadline: Date.now() + 65_000 } as ToolCallChatResponseContent;
            flushSync(() => root.render(React.createElement(CountdownTimer, { response, compact: true })));
            const countdown = container.querySelector('span.theia-tool-confirmation-countdown');
            expect(countdown?.textContent).to.equal('1:05');
            expect(countdown?.getAttribute('title')).to.equal('Auto-cancels in 1:05');
            expect(countdown?.getAttribute('aria-label')).to.equal('Auto-cancels in 1:05');
        });

        it('does not show a countdown without an active deadline', () => {
            const response = { confirmationTimeout: 30 } as ToolCallChatResponseContent;
            flushSync(() => root.render(React.createElement(CountdownTimer, { response })));
            expect(container.textContent).to.equal('');
        });

        it('hides expired countdowns', () => {
            const response = { confirmationDeadline: Date.now() + 1000 } as ToolCallChatResponseContent;
            flushSync(() => root.render(React.createElement(CountdownTimer, { response })));
            flushSync(() => clock.tick(1000));
            expect(container.textContent).to.equal('');
        });
    });

    describe('withToolCallConfirmation', () => {
        before(() => {
            disableJSDOM = enableJSDOM();
        });

        after(() => {
            disableJSDOM();
        });

        it('should pass opener service through to the wrapped component', () => {
            const Wrapped: React.FC<{ openerService: OpenerService }> = ({ openerService }) =>
                React.createElement('span', undefined, openerService === mockOpenerService ? 'passed' : 'missing');
            const WrappedWithConfirmation = withToolCallConfirmation(Wrapped);
            const container = document.createElement('div');
            const root = createRoot(container);
            const response = {
                kind: 'toolCall',
                id: 'test',
                name: 'test',
                finished: true,
                confirmed: Promise.resolve(true),
                needsUserConfirmation: Promise.resolve(),
                confirm: () => { },
                deny: () => { }
            } as ToolCallChatResponseContent;

            flushSync(() => root.render(React.createElement(WrappedWithConfirmation, {
                openerService: mockOpenerService,
                toolConfirmation: {
                    response,
                    confirmationMode: ToolConfirmationPreferenceMode.CONFIRM,
                    toolConfirmationManager: {} as ToolConfirmationManager,
                    chatId: 'test-chat',
                    requestCanceled: false,
                    contextMenuRenderer: mockContextMenuRenderer,
                    openerService: mockOpenerService
                }
            })));

            expect(container.textContent).to.equal('passed');
            root.unmount();
        });
    });

    describe('ToolConfirmationActions', () => {
        interface MenuEntry { label: string; run(): Promise<void> }

        let container: HTMLDivElement;
        let root: ReturnType<typeof createRoot>;
        let allowed: ConfirmationScope[];
        let denied: Array<[ConfirmationScope, string | undefined]>;
        let menuEntries: MenuEntry[];
        let outer: HTMLDivElement;
        let scroller: HTMLDivElement;
        let scrollIntoViewCalls: number;
        let originalScrollIntoView: Element['scrollIntoView'];
        let originalGetBoundingClientRect: Element['getBoundingClientRect'];
        let disableReactActEnvironment: () => void;

        /** Records the entries of the last dropdown menu the actions opened. */
        const contextMenuRenderer = {
            render: (options: RenderContextMenuOptions) => {
                menuEntries = [];
                const collect = (node: unknown): void => {
                    const candidate = node as { children?: unknown[]; label?: string; run?: () => Promise<void> };
                    if (candidate.children) {
                        candidate.children.forEach(collect);
                    } else if (candidate.label && candidate.run) {
                        menuEntries.push(candidate as MenuEntry);
                    }
                };
                collect(options.menu);
                return { dispose: () => { } };
            }
        } as unknown as ContextMenuRenderer;

        beforeEach(() => {
            disableJSDOM = enableJSDOM();
            disableReactActEnvironment = enableReactActEnvironment();
            allowed = [];
            denied = [];
            menuEntries = [];
            // The chat's scroll container, 200 high, inside an ancestor that must never be scrolled (stands in for the
            // Theia shell). JSDOM performs no layout: a confirmation step is laid out from 150 to 250, 50 below the fold.
            outer = document.createElement('div');
            scroller = document.createElement('div');
            for (const element of [outer, scroller]) {
                element.style.overflowY = 'auto';
                Object.defineProperty(element, 'scrollHeight', { value: 1000, configurable: true });
                Object.defineProperty(element, 'clientHeight', { value: 200, configurable: true });
            }
            originalGetBoundingClientRect = Element.prototype.getBoundingClientRect;
            Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
                const top = this === scroller || this === outer ? 0 : 150;
                const height = this === scroller || this === outer ? 200 : 100;
                return { top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
            };
            scrollIntoViewCalls = 0;
            originalScrollIntoView = Element.prototype.scrollIntoView;
            Element.prototype.scrollIntoView = function (): void { scrollIntoViewCalls++; };
            container = document.createElement('div');
            document.body.appendChild(outer);
            outer.appendChild(scroller);
            scroller.appendChild(container);
            root = createRoot(container);
        });

        afterEach(async () => {
            await React.act(async () => root.unmount());
            outer.remove();
            Element.prototype.scrollIntoView = originalScrollIntoView;
            Element.prototype.getBoundingClientRect = originalGetBoundingClientRect;
            disableReactActEnvironment();
            disableJSDOM();
        });

        function renderActions(toolRequest?: Partial<ToolRequest>, toolName = 'myTool', autoFocus = false): void {
            React.act(() => root.render(React.createElement(ToolConfirmationActions, {
                toolName,
                autoFocus,
                toolRequest: toolRequest as ToolRequest | undefined,
                onAllow: scope => allowed.push(scope),
                onDeny: (scope, reason) => denied.push([scope, reason]),
                contextMenuRenderer,
                keybindingHints: { allow: 'Ctrl+Enter', deny: 'Ctrl+Backspace' }
            })));
        }

        function click(selector: string): void {
            const element = container.querySelector<HTMLElement>(selector);
            expect(element, selector).to.not.be.null;
            React.act(() => element!.click());
        }

        function clickButton(text: string): void {
            const button = Array.from(container.querySelectorAll('button')).find(candidate => candidate.textContent === text);
            expect(button, text).to.not.be.undefined;
            React.act(() => button!.click());
        }

        /** The step was scrolled into view by its 50 below the fold, in the chat's scroll container only. */
        function expectRevealedInScroller(): void {
            expect(scroller.scrollTop).to.equal(50);
            expect(outer.scrollTop).to.equal(0);
            expect(scrollIntoViewCalls).to.equal(0);
        }

        function openDropdown(type: 'allow' | 'deny'): string[] {
            click(`.${type} .theia-tool-confirmation-chevron-btn`);
            return menuEntries.map(entry => entry.label);
        }

        function pick(label: string): void {
            const entry = menuEntries.find(candidate => candidate.label === label);
            expect(entry, label).to.not.be.undefined;
            React.act(() => { entry!.run(); });
        }

        it('allows and denies once from the main buttons', () => {
            renderActions();
            click('.allow .theia-tool-confirmation-main-btn');
            click('.deny .theia-tool-confirmation-main-btn');
            expect(allowed).to.deep.equal(['once']);
            expect(denied).to.deep.equal([['once', undefined]]);
        });

        it('shows the keybinding hints on the main buttons', () => {
            renderActions();
            expect(container.querySelector('.allow .theia-tool-confirmation-main-btn')?.getAttribute('title')).to.equal('Allow (Ctrl+Enter)');
            expect(container.querySelector('.deny .theia-tool-confirmation-main-btn')?.getAttribute('title')).to.equal('Deny (Ctrl+Backspace)');
        });

        it('allows with the scope of a dropdown entry at once', () => {
            renderActions();
            expect(openDropdown('allow')).to.deep.equal(['Allow for this Chat', 'Always Allow']);
            pick('Allow for this Chat');
            pick('Always Allow');
            expect(allowed).to.deep.equal(['session', 'forever']);
        });

        it('keeps the main buttons at once after a dropdown entry was used', () => {
            renderActions();
            openDropdown('deny');
            pick('Deny for this Chat');
            click('.deny .theia-tool-confirmation-main-btn');
            expect(denied).to.deep.equal([['session', undefined], ['once', undefined]]);
            expect(container.querySelector('.deny .theia-tool-confirmation-main-btn')?.textContent).to.equal('Deny');
        });

        it('shows the auto-approval warning right after the dropdown entry of a tool that requires it', () => {
            renderActions({ confirmAlwaysAllow: 'This tool can modify system files.' });
            expect(openDropdown('allow')).to.deep.equal(['Allow for this Chat...', 'Always Allow...']);
            pick('Always Allow...');
            expect(allowed).to.deep.equal([]);
            const warning = container.querySelector('.theia-tool-confirmation-always-allow-modal');
            expect(warning?.textContent).to.contain('This tool can modify system files.');
            expectRevealedInScroller();
            clickButton('I understand, enable auto-approval');
            expect(allowed).to.deep.equal(['forever']);
        });

        it('allows for the chat after the warning with the scope of the picked entry', () => {
            renderActions({ confirmAlwaysAllow: true });
            openDropdown('allow');
            pick('Allow for this Chat...');
            clickButton('I understand, enable auto-approval');
            expect(allowed).to.deep.equal(['session']);
        });

        it('goes back to the buttons when the warning is canceled', () => {
            renderActions({ confirmAlwaysAllow: true });
            openDropdown('allow');
            pick('Always Allow...');
            clickButton('Cancel');
            expect(allowed).to.deep.equal([]);
            expect(container.querySelector('.theia-tool-confirmation-always-allow-modal')).to.be.null;
            click('.allow .theia-tool-confirmation-main-btn');
            expect(allowed).to.deep.equal(['once']);
        });

        it('focuses Cancel when the warning opens and the Allow button again when it is canceled', () => {
            renderActions({ confirmAlwaysAllow: true }, 'myTool', true);
            const allowButton = (): Element | null => container.querySelector('.allow .theia-tool-confirmation-main-btn');
            expect(document.activeElement).to.equal(allowButton());
            openDropdown('allow');
            pick('Always Allow...');
            expect(document.activeElement?.textContent).to.equal('Cancel');
            clickButton('Cancel');
            expect(document.activeElement).to.equal(allowButton());
        });

        it('focuses the Allow button again when the deny reason is canceled', () => {
            renderActions(undefined, 'myTool', true);
            openDropdown('deny');
            pick('Deny with reason...');
            clickButton('Cancel');
            expect(document.activeElement).to.equal(container.querySelector('.allow .theia-tool-confirmation-main-btn'));
        });

        it('keeps Escape in the deny reason input from the chat tree, which would take the focus', () => {
            renderActions(undefined, 'myTool', true);
            // The chat tree listens on the node that React listens on, and focuses itself on Escape.
            let treeHandledEscape = false;
            container.addEventListener('keydown', () => { treeHandledEscape = true; });
            openDropdown('deny');
            pick('Deny with reason...');
            const input = container.querySelector<HTMLInputElement>('.theia-tool-confirmation-deny-reason-input')!;
            React.act(() => { input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
            expect(treeHandledEscape).to.be.false;
            expect(document.activeElement).to.equal(container.querySelector('.allow .theia-tool-confirmation-main-btn'));
        });

        it('denies with the scope of a dropdown entry at once, without a warning', () => {
            renderActions({ confirmAlwaysAllow: true });
            expect(openDropdown('deny')).to.deep.equal(['Deny for this Chat', 'Always Deny', 'Deny with reason...']);
            pick('Always Deny');
            expect(denied).to.deep.equal([['forever', undefined]]);
        });

        it('leaves the scroll position alone while the buttons are shown', () => {
            renderActions();
            openDropdown('allow');
            pick('Allow for this Chat');
            expect(scroller.scrollTop).to.equal(0);
        });

        it('brings the deny reason input into view once when it opens and denies with the reason', () => {
            renderActions();
            openDropdown('deny');
            pick('Deny with reason...');
            const input = container.querySelector<HTMLInputElement>('.theia-tool-confirmation-deny-reason-input')!;
            expectRevealedInScroller();
            expect(document.activeElement).to.equal(input);
            scroller.scrollTop = 0;

            // React tracks the input value itself: set it through the native setter so that onChange fires.
            const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
            React.act(() => {
                setValue.call(input, ' not now ');
                input.dispatchEvent(new window.Event('input', { bubbles: true }));
            });
            expect(scroller.scrollTop).to.equal(0);
            clickButton('Deny');
            expect(denied).to.deep.equal([['once', 'not now']]);
        });

        it('labels the loop guard actions as Continue and Stop', () => {
            renderActions(undefined, '__loopGuardContinue__');
            expect(container.querySelector('.allow .theia-tool-confirmation-main-btn')?.textContent).to.equal('Continue');
            expect(openDropdown('allow')).to.deep.equal(['Continue, don\'t ask again this chat', 'Continue, never ask again']);
            expect(openDropdown('deny')).to.deep.equal(['Stop, don\'t ask again this chat', 'Stop, never ask again', 'Deny with reason...']);
        });
    });

    describe('ToolConfirmationProps', () => {
        it('should pick toolRequest from ToolConfirmationCallbacks', () => {
            const props: ToolConfirmationProps = {
                response: { kind: 'toolCall', id: 'test', name: 'test' } as ToolConfirmationProps['response'],
                onAllow: () => { },
                onDeny: () => { },
                contextMenuRenderer: mockContextMenuRenderer,
                openerService: mockOpenerService
            };
            expect(props.toolRequest).to.be.undefined;
        });

        it('should accept response arguments with an opener service', () => {
            const props: ToolConfirmationProps = {
                response: { kind: 'toolCall', id: 'test', name: 'test', arguments: '{"foo":"bar"}' } as ToolConfirmationProps['response'],
                onAllow: () => { },
                onDeny: () => { },
                contextMenuRenderer: mockContextMenuRenderer,
                openerService: mockOpenerService
            };
            expect(props.response.arguments).to.equal('{"foo":"bar"}');
            expect(props.openerService).to.equal(mockOpenerService);
        });
    });
});
