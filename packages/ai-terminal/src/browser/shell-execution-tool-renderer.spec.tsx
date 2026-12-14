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
    let scrolledIntoView: Element[];
    let originalScrollIntoView: Element['scrollIntoView'];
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
        scrolledIntoView = [];
        calls = [];
        originalScrollIntoView = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (this: Element): void { scrolledIntoView.push(this); };
        container = document.createElement('div');
        document.body.appendChild(container);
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
        container.remove();
        Element.prototype.scrollIntoView = originalScrollIntoView;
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
        expect(scrolledIntoView).to.deep.equal([warning]);
        clickButton('I understand, allow all');
        expect(calls).to.deep.equal(['allow-all-forever']);
    });

    it('brings the deny reason input into view once when it opens', () => {
        pick('deny', 'Deny with reason...');
        const step = container.querySelector('.theia-tool-confirmation-deny-reason');
        const input = container.querySelector<HTMLInputElement>('.theia-tool-confirmation-deny-reason-input')!;
        expect(scrolledIntoView).to.deep.equal([step]);

        // React tracks the input value itself: set it through the native setter so that onChange fires.
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        React.act(() => {
            setValue.call(input, 'not now');
            input.dispatchEvent(new window.Event('input', { bubbles: true }));
        });
        expect(scrolledIntoView).to.have.length(1);
        clickButton('Deny');
        expect(calls).to.deep.equal(['deny:not now']);
    });

    it('does not scroll while the buttons are shown', () => {
        click('.allow .theia-tool-confirmation-main-btn');
        expect(calls).to.deep.equal(['allow']);
        expect(scrolledIntoView).to.deep.equal([]);
    });
});
