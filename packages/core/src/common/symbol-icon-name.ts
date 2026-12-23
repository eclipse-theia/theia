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

import { SymbolKind } from 'vscode-languageserver-protocol';

/** Convert a name from either Monaco or LSP to its codicon symbol suffix. */
export function symbolIconName(kind: string): string {
    return kind.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
}

const lspSymbolIconNames = new Map<number, string>(
    Object.entries(SymbolKind).map(([name, kind]) => [kind, symbolIconName(name)])
);

/** LSP symbol kinds are 1-based numeric constants, unlike Monaco's enum. */
export function lspSymbolIconName(kind: number): string | undefined {
    return lspSymbolIconNames.get(kind);
}
