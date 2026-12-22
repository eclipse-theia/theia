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
import { FileLocationKind } from './problem-matcher-protocol.js';

describe('FileLocationKind.fromString', () => {
    it('maps "auto" to FileLocationKind.Auto', () => {
        expect(FileLocationKind.fromString('auto')).to.equal(FileLocationKind.Auto);
        expect(FileLocationKind.fromString('AUTO')).to.equal(FileLocationKind.Auto);
    });

    it('still maps "absolute" and "relative"', () => {
        expect(FileLocationKind.fromString('absolute')).to.equal(FileLocationKind.Absolute);
        expect(FileLocationKind.fromString('relative')).to.equal(FileLocationKind.Relative);
    });

    it('returns undefined for unknown values', () => {
        expect(FileLocationKind.fromString('bogus')).to.equal(undefined);
    });
});
