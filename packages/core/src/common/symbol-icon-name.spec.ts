// *****************************************************************************
// Copyright (C) 2026 Junaid Ahamed and others.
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
import { SymbolKind } from 'vscode-languageserver-protocol';
import { lspSymbolIconName, symbolIconName } from './symbol-icon-name.js';

describe('symbol icon names', () => {
    it('maps the LSP symbol kinds to the codicon names used by hierarchy views', () => {
        const expected = [
            'file', 'module', 'namespace', 'package', 'class', 'method', 'property', 'field', 'constructor',
            'enum', 'interface', 'function', 'variable', 'constant', 'string', 'number', 'boolean', 'array',
            'object', 'key', 'null', 'enum-member', 'struct', 'event', 'operator', 'type-parameter'
        ];
        expect(expected).to.have.lengthOf(Object.keys(SymbolKind).length);
        for (let i = 0; i < expected.length; i++) {
            expect(lspSymbolIconName(i + 1)).to.equal(expected[i]);
        }
    });

    it('uses the same hyphenated names for Monaco and protocol symbol kinds', () => {
        expect(symbolIconName('EnumMember')).to.equal(lspSymbolIconName(SymbolKind.EnumMember));
        expect(symbolIconName('TypeParameter')).to.equal(lspSymbolIconName(SymbolKind.TypeParameter));
    });

    it('leaves unknown numeric kinds to the caller to handle', () => {
        expect(lspSymbolIconName(0)).to.be.undefined;
        expect(lspSymbolIconName(SymbolKind.TypeParameter + 1)).to.be.undefined;
    });
});
