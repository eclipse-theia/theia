// *****************************************************************************
// Copyright (C) 2026 EclipseSource and others.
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
import { FileUri } from '@theia/core/lib/common/file-uri';
import { DeployedPlugin } from '../../common/plugin-protocol.js';
import { HostedPluginLocalizationService } from './hosted-plugin-localization-service.js';

describe('HostedPluginLocalizationService', () => {

    let tmpDir: string;
    let configDir: string;
    let service: HostedPluginLocalizationService;

    function createPlugin(languageIds: string[], translationPath = './translations/git.i18n.json'): DeployedPlugin {
        return {
            metadata: { model: { id: 'publisher.language-pack', packageUri: FileUri.create(path.join(tmpDir, 'plugin')).toString() } },
            contributes: {
                localizations: languageIds.map(languageId => ({
                    languageId,
                    translations: [{ id: 'vscode.git', path: translationPath }]
                }))
            }
        } as unknown as DeployedPlugin;
    }

    beforeEach(async () => {
        tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-localization-'));
        configDir = path.join(tmpDir, 'config');
        service = new HostedPluginLocalizationService();
        Object.assign(service, {
            logger: { warn: () => { }, error: () => { } },
            envVariables: { getConfigDirUri: async () => FileUri.create(configDir).toString() }
        });
        service.initialize();
        await service.ready;
    });

    afterEach(() => fs.remove(tmpDir));

    it('writes a translation config for a valid language ID', async () => {
        await service.buildTranslationConfig([createPlugin(['zh-cn'])]);
        const configFile = path.join(configDir, 'localization-cache', 'zh-cn', 'nls.config.zh-cn.json');
        expect(await fs.pathExists(configFile)).to.be.true;
    });

    it('ignores localizations with an invalid language ID', async () => {
        await service.buildTranslationConfig([createPlugin(['../../outside', 'de/', 'de'])]);
        expect(await fs.pathExists(path.join(configDir, 'outside'))).to.be.false;
        expect(await fs.pathExists(path.join(tmpDir, 'outside'))).to.be.false;
        expect(await fs.readdir(path.join(configDir, 'localization-cache'))).to.deep.equal(['de']);
    });

    it('ignores translations outside of the plugin folder', async () => {
        await service.buildTranslationConfig([createPlugin(['de'], '../../outside.json')]);
        const configFile = path.join(configDir, 'localization-cache', 'de', 'nls.config.de.json');
        expect(await fs.readJson(configFile)).to.deep.equal({});
    });
});
