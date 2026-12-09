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
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { Container, injectable } from '@theia/core/shared/inversify';
import aiCoreBackendModule from './ai-core-backend-module.js';
import { OAuthCredentialFileStore, OAuthCredentialFileStoreImpl } from './oauth-credential-file-store.js';

const SERVICE = 'chatgpt_codex';

describe('OAuthCredentialFileStore', () => {
    let profile: string;
    let directory: string;
    let container: Container;
    let store: OAuthCredentialFileStore;

    beforeEach(async () => {
        profile = await fs.mkdtemp(path.join(tmpdir(), 'theia-oauth-'));
        directory = path.join(profile, 'oauth-credentials');
        container = new Container();
        container.bind(EnvVariablesServer).toConstantValue({ getConfigDirUri: async () => FileUri.create(profile).toString() });
        container.load(aiCoreBackendModule);
        store = container.get(OAuthCredentialFileStore);
    });

    afterEach(async () => fs.rm(profile, { recursive: true, force: true }));

    it('resolves the singleton implementation and honors a rebind', () => {
        expect(store).to.equal(container.get(OAuthCredentialFileStoreImpl));

        @injectable()
        class CustomStore extends OAuthCredentialFileStoreImpl { }
        container.rebind(OAuthCredentialFileStoreImpl).to(CustomStore).inSingletonScope();
        const customStore = container.get(OAuthCredentialFileStoreImpl);
        expect(customStore).to.be.instanceOf(CustomStore);
        expect(container.get(OAuthCredentialFileStore)).to.equal(customStore);
    });

    it('replaces only the selected private file and removes it idempotently', async () => {
        expect(await store.read(SERVICE)).to.be.undefined;
        await store.delete(SERVICE);
        expect(await fs.readdir(profile)).to.deep.equal([]);

        const file = path.join(directory, `${SERVICE}.json`);
        await store.write(SERVICE, '{"token":"first"}');
        await store.write('mcp_example', '{"token":"different"}');
        await store.write(SERVICE, '{"token":"updated"}');
        expect(await fs.readFile(file, 'utf8')).to.equal('{"token":"updated"}');
        expect(await store.read('mcp_example')).to.equal('{"token":"different"}');
        if (process.platform !== 'win32') {
            expect((await fs.stat(directory)).mode & 0o777).to.equal(0o700);
            expect((await fs.stat(file)).mode & 0o777).to.equal(0o600);
        }
        await store.delete(SERVICE);
        await store.delete(SERVICE);
        expect(await store.read(SERVICE)).to.be.undefined;
        expect(await fs.readdir(directory)).to.deep.equal(['mcp_example.json']);
    });

    it('confines service names to distinct files even with separators, escapes, or case differences', async () => {
        const names = ['mcp_../../outside', 'mcp_..\\..\\outside', 'mcp_%002e', 'mcp_example', 'mcp_Example', `mcp_${'a'.repeat(300)}`];
        for (const [index, name] of names.entries()) {
            await store.write(name, JSON.stringify({ index }));
        }
        expect(await fs.readdir(profile)).to.deep.equal(['oauth-credentials']);
        expect(await fs.readdir(directory)).to.have.lengthOf(names.length);
        for (const [index, name] of names.entries()) {
            expect(await store.read(name)).to.equal(JSON.stringify({ index }));
        }
    });
});
