// *****************************************************************************
// Copyright (C) 2024 TypeFox and others.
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

import { inject, injectable } from '@theia/core/shared/inversify';
import { PluginDeployerParticipant, PluginDeployerStartContext } from '@theia/plugin-ext';
import { VsxCli } from './vsx-cli.js';
import { VSXExtensionUri } from '../common/index.js';
import * as fs from 'fs';
import { FileUri } from '@theia/core/lib/node';
import * as path from 'path';
import { PluginVSCodeDeployerParticipant } from '@theia/plugin-ext-vscode/lib/node/plugin-vscode-deployer-participant';

@injectable()
export class VsxCliDeployerParticipant implements PluginDeployerParticipant {

    @inject(VsxCli)
    protected readonly vsxCli: VsxCli;

    @inject(PluginVSCodeDeployerParticipant)
    protected readonly vscodeDeployerParticipant: PluginVSCodeDeployerParticipant;

    async onWillStart(context: PluginDeployerStartContext): Promise<void> {
        const pluginUris = await Promise.all(this.vsxCli.pluginsToInstall.map(async (id): Promise<string | undefined> => {
            const resolvedPath = path.resolve(id);
            if (!await this.isFile(resolvedPath)) {
                return VSXExtensionUri.fromVersionedId(id).toString();
            }
            // `--install-extension` is passed at every start. As for a drop-in, a deployed VSIX file is not unpacked again.
            if (await this.vscodeDeployerParticipant.isDeployedVsix(resolvedPath)) {
                return undefined;
            }
            return FileUri.create(resolvedPath).withScheme('local-file').toString();
        }));
        context.userEntries.push(...pluginUris.filter((uri): uri is string => !!uri));
    }

    protected async isFile(filePath: string): Promise<boolean> {
        try {
            return (await fs.promises.stat(filePath)).isFile();
        } catch (e) {
            return false; // expected if file does not exist
        }
    }
}
