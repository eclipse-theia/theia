// *****************************************************************************
// Copyright (C) 2026 Parth and others.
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

import { enableJSDOM } from './test/jsdom.js';
let disableJSDOM = enableJSDOM();

import { expect } from 'chai';
import { MessageLoop } from '@lumino/messaging';
import { TabBar } from '@lumino/widgets';
import { setDirty } from './saveable.js';
import { Widget, lock, unlock } from './widgets/widget.js';

disableJSDOM();

describe('setDirty', () => {
    let widget: Widget;

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());
    beforeEach(() => widget = new Widget());
    afterEach(() => widget.dispose());

    it('adds and clears the dirty marker for a normal widget', () => {
        widget.title.className = 'custom';
        setDirty(widget, true);
        expect(widget.title.className.split(/\s+/)).to.have.members(['custom', 'theia-mod-dirty']);
        setDirty(widget, false);
        expect(widget.title.className).to.equal('custom');
    });

    it('clears the dirty marker after a lock and unlock cycle', () => {
        setDirty(widget, true);
        lock(widget.title);
        unlock(widget.title);
        setDirty(widget, false);

        expect(widget.title.className.split(/\s+/)).not.to.include('theia-mod-dirty');
    });

    it('updates the rendered tab after a lock and unlock cycle', () => {
        const tabBar = new TabBar<Widget>();
        try {
            tabBar.addTab(widget.title);
            setDirty(widget, true);
            MessageLoop.sendMessage(tabBar, Widget.Msg.UpdateRequest);
            expect(tabBar.contentNode.children[0].classList.contains('theia-mod-dirty')).to.be.true;

            lock(widget.title);
            unlock(widget.title);
            setDirty(widget, false);
            MessageLoop.sendMessage(tabBar, Widget.Msg.UpdateRequest);
            expect(tabBar.contentNode.children[0].classList.contains('theia-mod-dirty')).to.be.false;
        } finally {
            tabBar.dispose();
        }
    });

    it('preserves unrelated and similarly named classes when clearing the marker', () => {
        widget.title.className = 'theia-mod-dirty custom theia-mod-dirty-extra';
        setDirty(widget, false);

        expect(widget.title.className.split(/\s+/)).to.have.members(['custom', 'theia-mod-dirty-extra']);
    });

    it('keeps the lock marker while clearing the dirty marker', () => {
        lock(widget.title);
        setDirty(widget, true);
        setDirty(widget, false);

        expect(widget.title.className.split(/\s+/)).to.have.members(['theia-mod-locked']);
    });

    it('does not duplicate a marker at the start when setting dirty again', () => {
        widget.title.className = 'theia-mod-dirty custom';
        setDirty(widget, true);

        expect(widget.title.className.split(/\s+/)).to.have.members(['theia-mod-dirty', 'custom']);
        expect(widget.title.className.split(/\s+/).filter(name => name === 'theia-mod-dirty')).to.have.length(1);
    });

    it('removes all existing dirty markers without changing similarly named classes', () => {
        widget.title.className = 'theia-mod-dirty custom theia-mod-dirty theia-mod-dirty-extra';
        setDirty(widget, false);

        expect(widget.title.className).to.equal('custom theia-mod-dirty-extra');
    });

    it('preserves the order and duplicates of other classes', () => {
        widget.title.className = 'first theia-mod-dirty second first theia-mod-dirty third';
        setDirty(widget, true);
        expect(widget.title.className).to.equal('first second first third theia-mod-dirty');
        setDirty(widget, false);
        expect(widget.title.className).to.equal('first second first third');
    });

    it('handles leading, trailing and mixed whitespace', () => {
        widget.title.className = ' \t theia-mod-dirty \n custom  theia-mod-dirty-extra  ';
        setDirty(widget, false);

        expect(widget.title.className).to.equal('custom theia-mod-dirty-extra');
    });

    it('preserves a non-breaking space within a class name', () => {
        widget.title.className = 'custom\u00a0variant theia-mod-dirty';
        setDirty(widget, false);

        expect(widget.title.className).to.equal('custom\u00a0variant');
    });

    it('keeps transitions idempotent across repeated dirty and clean updates', () => {
        widget.title.className = 'custom';
        for (let i = 0; i < 3; i++) {
            setDirty(widget, true);
            setDirty(widget, true);
            expect(widget.title.className).to.equal('custom theia-mod-dirty');
            setDirty(widget, false);
            setDirty(widget, false);
            expect(widget.title.className).to.equal('custom');
        }
    });
});
