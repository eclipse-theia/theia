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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
const disableJSDOM = enableJSDOM();
// See vsx-extensions-contribution.spec.ts for why the canvas context is stubbed.
const canvasProto = (globalThis as { HTMLCanvasElement?: { prototype: { getContext?: unknown } } }).HTMLCanvasElement?.prototype;
if (canvasProto) {
    canvasProto.getContext = () => undefined;
}

import { expect } from 'chai';
import { Emitter } from '@theia/core/lib/common/event';
import { Title, Widget } from '@theia/core/lib/browser';
import { VSXExtensionsTabBarDecorator } from './vsx-extensions-tab-bar-decorator.js';
import { VSXExtensionsViewContainer } from './vsx-extensions-view-container.js';

after(() => disableJSDOM());

describe('VSXExtensionsTabBarDecorator', () => {

    let outdatedIds: string[];
    let emitter: Emitter<void>;
    let decorator: VSXExtensionsTabBarDecorator;

    beforeEach(() => {
        outdatedIds = [];
        emitter = new Emitter<void>();
        decorator = new VSXExtensionsTabBarDecorator();
        Object.assign(decorator, {
            updateService: { getOutdatedIds: () => outdatedIds, onDidChange: emitter.event }
        });
    });

    function titleOf(owner: object): Title<Widget> {
        return { owner } as unknown as Title<Widget>;
    }

    it('decorates the extensions view container with the outdated count', () => {
        outdatedIds = ['a.b', 'c.d'];
        const owner = Object.create(VSXExtensionsViewContainer.prototype);
        expect(decorator.decorate(titleOf(owner))).to.deep.equal([{ badge: 2 }]);
    });

    it('returns no decoration when nothing is outdated', () => {
        const owner = Object.create(VSXExtensionsViewContainer.prototype);
        expect(decorator.decorate(titleOf(owner))).to.deep.equal([]);
    });

    it('ignores other widgets', () => {
        outdatedIds = ['a.b'];
        expect(decorator.decorate(titleOf({}))).to.deep.equal([]);
    });

    it('forwards the update service change event', () => {
        let fired = 0;
        decorator.onDidChangeDecorations(() => fired++);
        emitter.fire();
        expect(fired).to.equal(1);
    });
});
