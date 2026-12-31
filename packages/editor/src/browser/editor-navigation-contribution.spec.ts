// *****************************************************************************
// Copyright (C) 2026 Theia contributors.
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
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }

import { expect } from 'chai';
import { Emitter } from '@theia/core/lib/common/event';
import { EditorNavigationContribution } from './editor-navigation-contribution.js';

disableJSDOM();

class TestEditorNavigationContribution extends EditorNavigationContribution {
    override installMouseNavigationSupport(): Promise<void> {
        return super.installMouseNavigationSupport();
    }
}

describe('EditorNavigationContribution - mouse history navigation', () => {
    const preferenceName = 'workbench.editor.mouseBackForwardToNavigate';
    let contribution: TestEditorNavigationContribution;
    let preferenceChanges: Emitter<{ preferenceName: string }>;
    let enabled: boolean;
    let back: number;
    let forward: number;
    let target: HTMLElement;

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    beforeEach(async () => {
        enabled = true;
        back = forward = 0;
        preferenceChanges = new Emitter<{ preferenceName: string }>();
        contribution = new TestEditorNavigationContribution();
        Object.assign(contribution, {
            preferenceService: {
                get: () => enabled,
                onPreferenceChanged: preferenceChanges.event
            },
            locationStack: {
                back: () => { back++; },
                forward: () => { forward++; }
            }
        });
        target = document.createElement('div');
        document.body.appendChild(target);
        await contribution.installMouseNavigationSupport();
    });

    afterEach(() => {
        contribution.dispose();
        preferenceChanges.dispose();
        target.remove();
    });

    function dispatch(type: 'mousedown' | 'mouseup', button: number): boolean {
        const event = new MouseEvent(type, { button, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event.defaultPrevented;
    }

    it('suppresses mouseup for navigation buttons without navigating twice', () => {
        expect(dispatch('mousedown', 3)).to.be.true;
        expect(dispatch('mouseup', 3)).to.be.true;
        expect(dispatch('mousedown', 4)).to.be.true;
        expect(dispatch('mouseup', 4)).to.be.true;
        expect([back, forward]).to.deep.equal([1, 1]);
    });

    it('leaves ordinary mouse buttons alone', () => {
        for (const button of [0, 1, 2]) {
            expect(dispatch('mousedown', button)).to.be.false;
            expect(dispatch('mouseup', button)).to.be.false;
        }
        expect([back, forward]).to.deep.equal([0, 0]);
    });

    it('removes and restores both listeners with the preference', () => {
        enabled = false;
        preferenceChanges.fire({ preferenceName });
        for (const button of [3, 4]) {
            expect(dispatch('mousedown', button)).to.be.false;
            expect(dispatch('mouseup', button)).to.be.false;
        }
        expect([back, forward]).to.deep.equal([0, 0]);

        enabled = true;
        preferenceChanges.fire({ preferenceName });
        expect(dispatch('mousedown', 3)).to.be.true;
        expect(dispatch('mouseup', 3)).to.be.true;
        expect([back, forward]).to.deep.equal([1, 0]);
    });

    it('removes both listeners on disposal', () => {
        contribution.dispose();
        for (const button of [3, 4]) {
            expect(dispatch('mousedown', button)).to.be.false;
            expect(dispatch('mouseup', button)).to.be.false;
        }
        expect([back, forward]).to.deep.equal([0, 0]);
    });
});
