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

import { expect } from 'chai';
import { DefaultPendingImageRegistry } from './pending-image-registry.js';

describe('DefaultPendingImageRegistry', () => {
    it('keeps the global fallback entry when a same-shortId registration in another scope is disposed', () => {
        const registry = new DefaultPendingImageRegistry();
        const first = registry.register('scope-a', 'photo.png', {}, '{"scope":"a"}');
        registry.register('scope-b', 'photo.png', {}, '{"scope":"b"}');

        first.dispose();

        expect(registry.get('scope-a', 'photo.png')).to.equal(undefined);
        expect(registry.get('scope-b', 'photo.png')?.fullArg).to.equal('{"scope":"b"}');
        expect(registry.getByShortId('photo.png')?.fullArg).to.equal('{"scope":"b"}');
    });

    it('keeps the global fallback entry when a same-shortId registration in another scope is cleared', () => {
        const registry = new DefaultPendingImageRegistry();
        registry.register('scope-a', 'photo.png', {}, '{"scope":"a"}');
        registry.register('scope-b', 'photo.png', {}, '{"scope":"b"}');

        registry.clearScope('scope-a');

        expect(registry.get('scope-b', 'photo.png')?.fullArg).to.equal('{"scope":"b"}');
        expect(registry.getByShortId('photo.png')?.fullArg).to.equal('{"scope":"b"}');
    });

    it('drops the global fallback entry when the last registration for a shortId goes away', () => {
        const registry = new DefaultPendingImageRegistry();
        const disposable = registry.register('scope-a', 'photo.png', {}, '{"scope":"a"}');

        disposable.dispose();

        expect(registry.getByShortId('photo.png')).to.equal(undefined);
    });

    it('keeps the editor mapping when a superseded registration is disposed', () => {
        const registry = new DefaultPendingImageRegistry();
        const first = registry.registerEditorMapping('file:///project/a.ts', 'model-1');
        registry.registerEditorMapping('file:///project/a.ts', 'model-2');

        first.dispose();

        expect(registry.getModelIdForEditor('file:///project/a.ts')).to.equal('model-2');
    });
});
