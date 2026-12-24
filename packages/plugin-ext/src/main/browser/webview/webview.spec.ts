// *****************************************************************************
// Copyright (C) 2026 Ammad Tehseen Khan and others.
//
// This program and the accompanying materials are made available under the
// terms of the Eclipse Public License v. 2.0 which is available at
// https://www.eclipse.org/legal/epl-2.0.
//
// SPDX-License-Identifier: EPL-2.0 OR GPL-2.0-only WITH Classpath-exception-2.0
// *****************************************************************************

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }

import { expect } from 'chai';
import { WebviewWidget } from './webview.js';

disableJSDOM();

describe('WebviewWidget', () => {

    before(() => {
        disableJSDOM = enableJSDOM();
        // JSDOM does not implement `HTMLIFrameElement.sandbox`
        Object.defineProperty(window.HTMLIFrameElement.prototype, 'sandbox', { configurable: true, value: { add: () => { } } });
    });

    after(() => {
        disableJSDOM();
    });

    it('shows an error when the webview reports that its service worker is not available', () => {
        const errors: string[] = [];
        const widget = new WebviewWidget();
        // Only the collaborators needed to show the webview are provided.
        Object.assign(widget, {
            identifier: { id: 'preview' },
            externalEndpoint: 'http://webview.test',
            preferences: { 'webview.trace': 'off' },
            themeDataProvider: { getThemeData: () => ({}), onDidChangeThemeData: () => ({ dispose: () => { } }) },
            messageService: { error: (message: string) => errors.push(message) }
        });
        (widget as unknown as { doShow(): void }).doShow();

        const report = (target: string) => window.dispatchEvent(new window.MessageEvent('message', {
            data: { target, channel: 'service-worker-error', data: 'SecurityError: untrusted' }
        }));
        report('another-webview');
        report('preview');
        // hiding the webview removes its iframe, so the worker is registered again when it is shown
        (widget as unknown as { forceHide(): void }).forceHide();
        (widget as unknown as { doShow(): void }).doShow();
        report('preview');

        expect(errors).to.deep.equal(['Error loading webview: SecurityError: untrusted']);
        widget.dispose();
    });
});
