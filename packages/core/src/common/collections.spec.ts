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
import { MultiKeyMap } from './collections.js';

describe('MultiKeyMap', () => {

    it('deletes with a full-length key', () => {
        const map = MultiKeyMap.create(3, [[['a', 'b', 'c'], 42]]);
        expect(map.delete(['a', 'b', 'c'])).to.be.true;
        expect(map.get(['a', 'b', 'c'])).to.be.undefined;
    });

    it('deletes with a partial key, removing the subtree', () => {
        const map = MultiKeyMap.create(3, [[['a', 'b', 'c'], 42], [['a', 'b', 'd'], 7]]);
        expect(map.delete(['a', 'b'])).to.be.true;
        expect(map.get(['a', 'b', 'c'])).to.be.undefined;
        expect(map.get(['a', 'b', 'd'])).to.be.undefined;
        expect(map.has(['a', 'b'])).to.be.false;
    });

    it('deletes with a length-1 key', () => {
        const map = MultiKeyMap.create(3, [[['a', 'b', 'c'], 42]]);
        expect(map.delete(['a'])).to.be.true;
        expect(map.get(['a', 'b', 'c'])).to.be.undefined;
    });

    it('returns false when deleting an absent key', () => {
        const map = MultiKeyMap.create(3, [[['a', 'b', 'c'], 42]]);
        expect(map.delete(['x', 'y', 'z'])).to.be.false;
        expect(map.delete(['a', 'x'])).to.be.false;
        expect(map.get(['a', 'b', 'c'])).to.equal(42);
    });

    it('throws on a key longer than the key length', () => {
        const map = new MultiKeyMap<string, number>(2);
        expect(() => map.delete(['a', 'b', 'c'])).to.throw();
    });
});
