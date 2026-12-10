// *****************************************************************************
// Copyright (C) 2017 Ericsson and others.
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

import * as chai from 'chai';
import { createTerminalTestContainer } from './test/terminal-test-container.js';
import { ITerminalServer } from '../common/terminal-protocol.js';

/**
 * Globals
 */

const expect = chai.expect;

describe('TerminalServer', function (): void {

    this.timeout(5000);
    let terminalServer: ITerminalServer;

    beforeEach(() => {
        const container = createTerminalTestContainer();
        terminalServer = container.get(ITerminalServer);
    });

    it('test terminal create', async function (): Promise<void> {
        const args = ['--version'];
        const createResult = await terminalServer.create({ command: process.execPath, 'args': args });
        expect(createResult).to.be.greaterThan(-1);
    });

    it('reports the size that the terminal process writes its output for', async function (): Promise<void> {
        const terminalId = await terminalServer.create({
            command: process.execPath,
            args: ['-e', 'setTimeout(() => { }, 10000);'],
            options: { cols: 120, rows: 30 }
        });
        try {
            expect(await terminalServer.getProcessInfo(terminalId)).to.deep.include({ dimensions: { cols: 120, rows: 30 } });
        } finally {
            await terminalServer.close(terminalId);
        }
    });
});
