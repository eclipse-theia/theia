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

import { enableJSDOM, enableReactActEnvironment } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import { ContextMenuRenderer, RenderContextMenuOptions } from '@theia/core/lib/browser';
import * as React from '@theia/core/shared/react';
import { createRoot, Root } from '@theia/core/shared/react-dom/client';
import { ShellCommandPermissionService } from './shell-command-permission-service.js';
import { ShellExecutionConfirmationActions } from './shell-execution-tool-renderer.js';

disableJSDOM();

describe('ShellExecutionConfirmationActions', () => {
    interface MenuEntry { label: string; run(): Promise<void> }

    let container: HTMLElement;
    let root: Root;
    let disableReactActEnvironment: () => void;
    let menuEntries: MenuEntry[];
    let outer: HTMLDivElement;
    let scroller: HTMLDivElement;
    let scrollIntoViewCalls: number;
    let originalScrollIntoView: Element['scrollIntoView'];
    let originalGetBoundingClientRect: Element['getBoundingClientRect'];
    let calls: string[];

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

    const shellCommandPermissionService = {
        analyzeCommand: () => ({ subCommands: [], hasDangerousPatterns: false, unallowedSubCommands: [] })
    } as unknown as ShellCommandPermissionService;

    beforeEach(() => {
        disableJSDOM = enableJSDOM();
        disableReactActEnvironment = enableReactActEnvironment();
        menuEntries = [];
        calls = [];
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
        React.act(() => root.render(<ShellExecutionConfirmationActions
            command='ls'
            shellCommandPermissionService={shellCommandPermissionService}
            onAllow={() => calls.push('allow')}
            onAllowAllForever={() => calls.push('allow-all-forever')}
            onAllowAllSession={() => calls.push('allow-all-session')}
            onDeny={options => calls.push(`deny:${options?.reason ?? ''}`)}
            contextMenuRenderer={contextMenuRenderer}
        />));
    });

    afterEach(() => {
        React.act(() => root.unmount());
        outer.remove();
        Element.prototype.scrollIntoView = originalScrollIntoView;
        Element.prototype.getBoundingClientRect = originalGetBoundingClientRect;
        disableReactActEnvironment();
        disableJSDOM();
    });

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

    function pick(type: 'allow' | 'deny', label: string): void {
        click(`.${type} .theia-tool-confirmation-chevron-btn`);
        const entry = menuEntries.find(candidate => candidate.label === label);
        expect(entry, label).to.not.be.undefined;
        React.act(() => { entry!.run(); });
    }

    it('brings the allow-all warning into view when it opens', () => {
        pick('allow', 'Always allow all shell commands...');
        const warning = container.querySelector('.theia-tool-confirmation-always-allow-modal');
        expect(warning).to.not.be.null;
        expectRevealedInScroller();
        expect(document.activeElement?.textContent).to.equal('Cancel');
        clickButton('I understand, allow all');
        expect(calls).to.deep.equal(['allow-all-forever']);
    });

    it('brings the deny reason input into view once when it opens', () => {
        pick('deny', 'Deny with reason...');
        const input = container.querySelector<HTMLInputElement>('.theia-tool-confirmation-deny-reason-input')!;
        expectRevealedInScroller();
        expect(document.activeElement).to.equal(input);
        scroller.scrollTop = 0;

        // React tracks the input value itself: set it through the native setter so that onChange fires.
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        React.act(() => {
            setValue.call(input, 'not now');
            input.dispatchEvent(new window.Event('input', { bubbles: true }));
        });
        expect(scroller.scrollTop).to.equal(0);
        clickButton('Deny');
        expect(calls).to.deep.equal(['deny:not now']);
    });

    it('focuses Cancel in the warning for this chat and allows all for the chat', () => {
        pick('allow', 'Allow all shell commands for this chat...');
        expect(document.activeElement?.textContent).to.equal('Cancel');
        clickButton('I understand, allow all for this chat');
        expect(calls).to.deep.equal(['allow-all-session']);
    });

    it('focuses the Allow button again when the warning is canceled', () => {
        pick('allow', 'Always allow all shell commands...');
        clickButton('Cancel');
        expect(document.activeElement).to.equal(container.querySelector('.allow .theia-tool-confirmation-main-btn'));
    });

    it('focuses the Allow button again on Escape in the deny reason input, and keeps Escape from the chat tree', () => {
        // The chat tree listens on the node that React listens on, and focuses itself on Escape.
        let treeHandledEscape = false;
        container.addEventListener('keydown', () => { treeHandledEscape = true; });
        pick('deny', 'Deny with reason...');
        const input = container.querySelector<HTMLInputElement>('.theia-tool-confirmation-deny-reason-input')!;
        React.act(() => { input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
        expect(treeHandledEscape).to.be.false;
        expect(document.activeElement).to.equal(container.querySelector('.allow .theia-tool-confirmation-main-btn'));
    });

    it('does not scroll while the buttons are shown', () => {
        click('.allow .theia-tool-confirmation-main-btn');
        expect(calls).to.deep.equal(['allow']);
        expect(scroller.scrollTop).to.equal(0);
    });
});
