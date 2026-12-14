// *****************************************************************************
// Copyright (C) 2026 Yash Kakade and others.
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
import * as os from 'os';
import * as path from 'path';
import * as fs from '@theia/core/shared/fs-extra';
import { FileUri } from '@theia/core/lib/node';
import { PluginDeployerStartContext } from '@theia/plugin-ext/lib/common/plugin-protocol';
import { VsxCliDeployerParticipant } from './vsx-cli-deployer-participant.js';

describe('VsxCliDeployerParticipant', () => {

    let tmpDir: string;

    beforeEach(async () => {
        tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vsx-cli-participant-'));
    });

    afterEach(() => fs.remove(tmpDir));

    async function userEntries(pluginsToInstall: string[], deployed: string[]): Promise<string[]> {
        const participant = new VsxCliDeployerParticipant();
        Object.assign(participant, {
            vsxCli: { pluginsToInstall },
            vscodeDeployerParticipant: { isDeployedVsix: async (vsixPath: string) => deployed.includes(path.basename(vsixPath)) }
        });
        const context = { userEntries: [] as string[] } as unknown as PluginDeployerStartContext;
        await participant.onWillStart(context);
        return context.userEntries;
    }

    it('leaves out a VSIX file that is deployed, so that it is not unpacked again at every start', async () => {
        const deployedVsix = path.join(tmpDir, 'deployed.vsix');
        const newVsix = path.join(tmpDir, 'new.vsix');
        await fs.outputFile(deployedVsix, '');
        await fs.outputFile(newVsix, '');
        const entries = await userEntries([deployedVsix, newVsix], ['deployed.vsix']);
        expect(entries).to.deep.equal([FileUri.create(newVsix).withScheme('local-file').toString()]);
    });

    it('passes an extension ID that is not a file to the registry', async () => {
        const entries = await userEntries(['foo.bar@1.0.0'], []);
        expect(entries).to.have.lengthOf(1);
        expect(entries[0]).to.not.contain('local-file');
    });
});
