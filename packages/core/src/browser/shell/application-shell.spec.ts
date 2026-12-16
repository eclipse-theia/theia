// *****************************************************************************
// Copyright (C) 2026 Alec Timison.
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

import { enableJSDOM } from '../test/jsdom.js';
const disableJSDOM = enableJSDOM();

import { expect } from 'chai';
import { TabBar, Widget } from '../../../shared/@lumino/widgets/index.cjs';
import * as sinon from 'sinon';
import { DisposableCollection } from '../../common/disposable.js';
import { ApplicationShell } from './application-shell.js';
disableJSDOM();

describe('ApplicationShell', () => {
    let toTearDown: () => void;

    beforeEach(() => {
        toTearDown = enableJSDOM();
    });

    afterEach(() => {
        sinon.restore();
        toTearDown();
    });

    it('finds the clicked title and tab bar in a secondary document', () => {
        const iframe = document.createElement('iframe');
        document.body.appendChild(iframe);
        const secondaryDocument = iframe.contentDocument!;
        const bar = new TabBar<Widget>();
        const active = new Widget();
        const clicked = new Widget();
        const shell = Object.create(ApplicationShell.prototype) as ApplicationShell;
        Object.defineProperty(shell, 'currentTabBar', { value: undefined });
        sinon.stub(shell, 'findWidgetForElement').returns(bar);
        try {
            bar.addTab(active.title);
            bar.addTab(clicked.title);
            bar.currentIndex = 0;
            const activeTab = document.createElement('li');
            const clickedTab = document.createElement('li');
            const label = secondaryDocument.createElement('span');
            activeTab.className = clickedTab.className = 'lm-TabBar-tab';
            clickedTab.appendChild(label);
            bar.contentNode.append(activeTab, clickedTab);
            const event = new MouseEvent('contextmenu', { bubbles: true });
            label.dispatchEvent(event);

            expect(shell.findTabBar(event)).to.equal(bar);
            expect(shell.findTitle(bar, event)).to.equal(clicked.title);
        } finally {
            bar.dispose();
            active.dispose();
            clicked.dispose();
            iframe.remove();
        }
    });

    it('cancels the previous activation check', () => {
        const shell = Object.create(ApplicationShell.prototype) as ApplicationShell;
        Object.assign(shell, {
            toDisposeOnActivationCheck: new DisposableCollection(),
            logger: { warn: sinon.stub() }
        });
        const assertActivated = (shell as unknown as { assertActivated(widget: Widget): void }).assertActivated.bind(shell);
        const firstWidget = new Widget();
        const secondWidget = new Widget();
        const request = {} as ReturnType<typeof window.setTimeout>;
        sinon.stub(globalThis, 'setTimeout').returns(request);
        sinon.stub(window, 'setTimeout').returns(request);
        const clearTimeout = sinon.stub(window, 'clearTimeout');
        window.cancelAnimationFrame = sinon.stub();

        assertActivated(firstWidget);
        assertActivated(secondWidget);

        expect(clearTimeout.callCount).to.equal(1);
        expect(clearTimeout.firstCall.args[0]).to.equal(request);
        firstWidget.dispose();
        secondWidget.dispose();
    });
});
