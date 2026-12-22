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
import { Keybinding } from './keybinding.js';

function binding(command: string, keybinding: string): Keybinding {
    return { command, keybinding };
}

describe('Keybinding.replaceKeybinding', () => {
    it('replaces in place when the new binding is not already present', () => {
        const keybindings = [binding('cmd1', 'ctrl+a'), binding('cmd2', 'ctrl+b')];
        const updated = binding('cmd2', 'ctrl+d');
        expect(Keybinding.replaceKeybinding(keybindings, binding('cmd2', 'ctrl+b'), updated)).to.equal(true);
        expect(keybindings).to.deep.equal([binding('cmd1', 'ctrl+a'), updated]);
    });

    it('removes the old binding and updates the existing one when the new binding sits after it', () => {
        const keybindings = [binding('cmd1', 'ctrl+a'), binding('cmd2', 'ctrl+b'), binding('cmd3', 'ctrl+c')];
        const updated = binding('cmd3', 'ctrl+c');
        expect(Keybinding.replaceKeybinding(keybindings, binding('cmd1', 'ctrl+a'), updated)).to.equal(true);
        expect(keybindings).to.deep.equal([binding('cmd2', 'ctrl+b'), updated]);
    });

    it('removes the old binding and updates the existing one when the new binding sits before it', () => {
        const keybindings = [binding('cmd1', 'ctrl+a'), binding('cmd2', 'ctrl+b'), binding('cmd3', 'ctrl+c')];
        const updated = binding('cmd1', 'ctrl+a');
        expect(Keybinding.replaceKeybinding(keybindings, binding('cmd3', 'ctrl+c'), updated)).to.equal(true);
        expect(keybindings).to.deep.equal([updated, binding('cmd2', 'ctrl+b')]);
    });

    it('returns false when the old binding is not present', () => {
        const keybindings = [binding('cmd1', 'ctrl+a')];
        expect(Keybinding.replaceKeybinding(keybindings, binding('cmdX', 'ctrl+x'), binding('cmdY', 'ctrl+y'))).to.equal(false);
        expect(keybindings).to.deep.equal([binding('cmd1', 'ctrl+a')]);
    });
});
