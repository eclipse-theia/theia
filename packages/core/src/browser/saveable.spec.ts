// *****************************************************************************
// Copyright (C) 2026 EclipseSource and others.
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

import { FrontendApplicationConfigProvider } from './frontend-application-config-provider.js';
FrontendApplicationConfigProvider.set({});

import { Widget } from '@lumino/widgets';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { Emitter } from '../common/event.js';
import { Saveable, SaveableSource, ShouldSaveDialog } from './saveable.js';

disableJSDOM();

describe('Saveable', () => {

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    afterEach(() => {
        sinon.restore();
    });

    after(() => {
        disableJSDOM();
    });

    function createMockSaveable(dirty: boolean): Saveable & { dirty: boolean; save: sinon.SinonStub; revert: sinon.SinonStub } {
        const dirtyEmitter = new Emitter<void>();
        const contentEmitter = new Emitter<void>();
        const model = {
            dirty,
            onDirtyChanged: dirtyEmitter.event,
            onContentChanged: contentEmitter.event,
            save: sinon.stub().callsFake(async () => {
                model.dirty = false;
            }),
            revert: sinon.stub().callsFake(async () => {
                model.dirty = false;
            })
        };
        return model;
    }

    function createPlainWidget(id: string, saveable: Saveable): Widget & SaveableSource {
        const widget = new Widget() as Widget & SaveableSource;
        widget.id = id;
        (widget as unknown as { saveable: Saveable }).saveable = saveable;
        return widget;
    }

    function createCompositeWidget(id: string, children: Saveable[]): Widget & SaveableSource {
        const dirtyEmitter = new Emitter<void>();
        const contentEmitter = new Emitter<void>();
        const wrapperSaveable: Saveable = {
            get dirty(): boolean {
                return children.some(c => c.dirty);
            },
            onDirtyChanged: dirtyEmitter.event,
            onContentChanged: contentEmitter.event,
            save: async options => {
                await Promise.all(children.filter(c => c.dirty).map(c => c.save(options)));
            },
            revert: async options => {
                await Promise.all(children.filter(c => c.dirty).map(c => c.revert?.(options)));
            }
        };
        const widget = new Widget() as Widget & SaveableSource;
        widget.id = id;
        (widget as unknown as { saveable: Saveable }).saveable = wrapperSaveable;
        widget.hasSaveable = (target: Saveable) => children.includes(target);
        widget.getSaveables = () => children;
        return widget;
    }

    it('should recognize shared saveables held by composite sources via closingWidgetWouldLoseSaveable', () => {
        const shared = createMockSaveable(true);
        const plain = createPlainWidget('plain', shared);
        const composite = createCompositeWidget('composite', [shared]);

        expect(Saveable.holdsSaveable(composite, shared)).to.be.true;
        expect(Saveable.closingWidgetWouldLoseSaveable(plain, [composite])).to.be.false;
        expect(Saveable.closingWidgetWouldLoseSaveable(composite, [plain])).to.be.false;
        expect(Saveable.closingWidgetWouldLoseSaveable(plain, [])).to.be.true;
        expect(Saveable.closingWidgetWouldLoseSaveable(composite, [])).to.be.true;
    });

    it('should prompt once and revert only unshared dirty saveables in confirmSaveBeforeClose', async () => {
        const sharedDirty = createMockSaveable(true);
        const unsharedDirty = createMockSaveable(true);
        const composite1 = createCompositeWidget('m1', [sharedDirty, unsharedDirty]);
        const composite2 = createCompositeWidget('m2', [sharedDirty]);

        const openStub = sinon.stub(ShouldSaveDialog.prototype, 'open').resolves(false);

        // Closing m1 alone while m2 stays open: prompts for m1, reverts unsharedDirty, preserves sharedDirty
        const resultSingle = await Saveable.confirmSaveBeforeClose([composite1], [composite2]);
        expect(resultSingle).to.be.true;
        expect(openStub.calledOnce).to.be.true;
        expect(unsharedDirty.revert.calledOnce).to.be.true;
        expect(sharedDirty.revert.called).to.be.false;
        expect(sharedDirty.dirty).to.be.true;

        openStub.resetHistory();

        // Closing both m1 and m2 together (others = []): prompts once and reverts sharedDirty
        const resultBoth = await Saveable.confirmSaveBeforeClose([composite1, composite2], []);
        expect(resultBoth).to.be.true;
        expect(openStub.calledOnce).to.be.true;
        expect(sharedDirty.revert.calledOnce).to.be.true;
        expect(sharedDirty.dirty).to.be.false;
    });
});
