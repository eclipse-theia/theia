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
import { RipgrepSearchInWorkspaceServer } from './ripgrep-search-in-workspace-server.js';

describe('RipgrepSearchInWorkspaceServer.createLinePreview', () => {
    const line = 'x'.repeat(400);

    it('reports the match position when it is within the first 25 characters', () => {
        const preview = (RipgrepSearchInWorkspaceServer as any).createLinePreview(line, 10, 5);
        expect(preview.text).to.equal(line.substring(0, 100));
        expect(preview.character).to.equal(11);
    });

    it('reports the match position at the very start of the line', () => {
        const preview = (RipgrepSearchInWorkspaceServer as any).createLinePreview(line, 0, 5);
        expect(preview.character).to.equal(1);
    });

    it('prefixes with ... and offsets the character when the window is cut', () => {
        const preview = (RipgrepSearchInWorkspaceServer as any).createLinePreview(line, 100, 5);
        expect(preview.text.startsWith('...')).to.equal(true);
        expect(preview.text).to.equal('...' + line.substring(75, 175));
        expect(preview.character).to.equal(29);
    });

    it('keeps the match inside the preview text', () => {
        const preview = (RipgrepSearchInWorkspaceServer as any).createLinePreview(line, 200, 10);
        expect(preview.text.substring(preview.character - 1, preview.character - 1 + 10)).to.equal('x'.repeat(10));
    });
});
