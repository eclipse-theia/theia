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
import * as monaco from '@theia/monaco-editor-core';
import { AIVariableCompletionContext } from './frontend-variable-service.js';

function fakeModel(lineContent: string): monaco.editor.ITextModel {
    return { getLineContent: () => lineContent } as unknown as monaco.editor.ITextModel;
}

describe('AIVariableCompletionContext.get', () => {
    it('does not treat a separator exactly at the cursor as already typed', () => {
        // Cursor at column 4 sits before ':' (index 3) in '#ab:cd'.
        const context = AIVariableCompletionContext.get('ab', fakeModel('#ab:cd'), new monaco.Position(1, 4));
        expect(context).to.not.be.undefined;
        expect(context!.userInput).to.equal('ab');
        expect(context!.range.startColumn).to.equal(2);
        expect(context!.range.endColumn).to.equal(4);
        expect(context!.prefix).to.equal('ab:');
    });

    it('returns undefined when the cursor is at the start of the line', () => {
        expect(AIVariableCompletionContext.get('a', fakeModel('#a'), new monaco.Position(1, 1))).to.be.undefined;
    });

    it('provides argument completions once the cursor is past the separator', () => {
        const context = AIVariableCompletionContext.get('ab', fakeModel('#ab:cd'), new monaco.Position(1, 5));
        expect(context).to.not.be.undefined;
        expect(context!.userInput).to.equal('');
        expect(context!.range.startColumn).to.equal(5);
        expect(context!.range.endColumn).to.equal(5);
        expect(context!.prefix).to.equal('');
    });
});
