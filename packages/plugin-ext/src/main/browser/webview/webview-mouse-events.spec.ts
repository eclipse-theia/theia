// *****************************************************************************
// Copyright (C) 2026 Swayam Swarup Panda and others.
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

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }

import { CommandRegistry } from '@theia/core/shared/@lumino/commands';
import { Menu, Widget } from '@theia/core/shared/@lumino/widgets';
import { expect } from 'chai';
import { WebviewMessageChannels, WebviewWidget } from './webview.js';

disableJSDOM();

describe('WebviewWidget mouse events', () => {

    let webview: WebviewWidget;
    let menu: Menu;

    before(() => {
        disableJSDOM = enableJSDOM();
        // JSDOM does not implement `HTMLIFrameElement.sandbox`
        Object.defineProperty(window.HTMLIFrameElement.prototype, 'sandbox', { configurable: true, value: { add: () => { } } });
    });

    after(() => {
        disableJSDOM();
    });

    beforeEach(() => {
        webview = new WebviewWidget();
        // Only the collaborators needed to show the webview are provided.
        Object.assign(webview, {
            identifier: { id: 'preview' },
            externalEndpoint: 'http://webview.test',
            preferences: { 'webview.trace': 'off' },
            themeDataProvider: { getThemeData: () => ({}), onDidChangeThemeData: () => ({ dispose: () => { } }) }
        });
        menu = new Menu({ commands: new CommandRegistry() });
    });

    afterEach(() => {
        menu.dispose();
        webview.dispose();
        document.body.replaceChildren();
    });

    function pressMouseInWebview(): void {
        window.dispatchEvent(new window.MessageEvent('message', {
            data: { target: 'preview', channel: WebviewMessageChannels.didMouseDown, data: { button: 0, buttons: 1, clientX: 10, clientY: 10 } }
        }));
    }

    function createSecondaryDocument(): Document {
        const frame = document.createElement('iframe');
        document.body.appendChild(frame);
        return frame.contentDocument!;
    }

    it('closes an open menu when the mouse is pressed in the webview', () => {
        Widget.attach(webview, document.body);
        menu.open(0, 0);
        expect(menu.isAttached).to.be.true;

        pressMouseInWebview();

        expect(menu.isAttached).to.be.false;
    });

    it('closes an open menu in the secondary window that contains the webview', () => {
        const secondaryDocument = createSecondaryDocument();
        Widget.attach(webview, secondaryDocument.body);
        menu.open(0, 0, { host: secondaryDocument.body });
        expect(menu.isAttached).to.be.true;

        pressMouseInWebview();

        expect(menu.isAttached).to.be.false;
    });

    it('dispatches `pointerdown` and then `mousedown`, like the browser does', () => {
        Widget.attach(webview, document.body);
        const events: string[] = [];
        const listener = (event: Event) => events.push(event.type);
        document.addEventListener('pointerdown', listener);
        document.addEventListener('mousedown', listener);

        pressMouseInWebview();

        document.removeEventListener('pointerdown', listener);
        document.removeEventListener('mousedown', listener);
        expect(events).to.deep.equal(['pointerdown', 'mousedown']);
    });
});
