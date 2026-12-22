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

import { rejects } from 'assert';
import { expect } from 'chai';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { Container, injectable } from '@theia/core/shared/inversify';
import aiCoreBackendModule from './ai-core-backend-module.js';
import { getOAuthCredentialFileStoreDiagnostic, OAuthCredentialFileStore, OAuthCredentialFileStoreImpl } from './oauth-credential-file-store.js';

const SERVICE = 'chatgpt_codex';
const CREDENTIAL = '{"token":"fixture-secret"}';
const REPLACEMENT = '{"token":"fixture-replacement"}';

describe('OAuthCredentialFileStore', () => {
    let profile: string;
    let directory: string;
    let file: string;
    let container: Container;
    let store: OAuthCredentialFileStore;

    beforeEach(async () => {
        profile = await fs.mkdtemp(path.join(tmpdir(), 'theia-oauth-'));
        directory = path.join(profile, 'oauth-credentials');
        file = path.join(directory, `${SERVICE}.json`);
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

    function expectUnsafePath(operation: Promise<unknown>, unsafePath: string, repair: string): Promise<void> {
        return rejects(operation, (error: Error) => {
            expect(getOAuthCredentialFileStoreDiagnostic(error)).to.equal(error.message);
            expect(error.message).to.include(JSON.stringify(unsafePath));
            expect(error.message).to.include(repair);
            expect(error.message).to.include('THEIA_CONFIG_DIR');
            expect(error.message).not.to.include('fixture-secret');
            expect(error.message).not.to.include('fixture-replacement');
            return true;
        });
    }

    async function expectUnsafeDirectory(repair: string): Promise<void> {
        await expectUnsafePath(store.read(SERVICE), directory, repair);
        await expectUnsafePath(store.write(SERVICE, REPLACEMENT), directory, repair);
        await expectUnsafePath(store.delete(SERVICE), directory, repair);
    }

    it('rejects reading a credential file with group or other permissions', async function (): Promise<void> {
        if (process.platform === 'win32') {
            this.skip();
        }
        await store.write(SERVICE, CREDENTIAL);
        await fs.chmod(file, 0o644);

        await expectUnsafePath(store.read(SERVICE), file, '0600');
        expect((await fs.stat(file)).mode & 0o777).to.equal(0o644);
    });

    it('rejects all operations in a credential directory with group or other permissions', async function (): Promise<void> {
        if (process.platform === 'win32') {
            this.skip();
        }
        await store.write(SERVICE, CREDENTIAL);
        await fs.chmod(directory, 0o755);

        await expectUnsafeDirectory('0700');
        expect((await fs.stat(directory)).mode & 0o777).to.equal(0o755);
        expect(await fs.readdir(directory)).to.deep.equal([path.basename(file)]);
        expect(await fs.readFile(file, 'utf8')).to.equal(CREDENTIAL);
    });

    it('rejects reading a credential file that is a symbolic link', async function (): Promise<void> {
        if (process.platform === 'win32') {
            this.skip(); // Creating a file symlink can require elevated privileges on Windows.
        }
        await fs.mkdir(directory, { mode: 0o700 });
        const target = path.join(profile, 'target.json');
        await fs.writeFile(target, CREDENTIAL, { mode: 0o600 });
        await fs.symlink(target, file);

        await expectUnsafePath(store.read(SERVICE), file, 'without following links');
        expect((await fs.lstat(file)).isSymbolicLink()).to.be.true;
    });

    it('rejects all operations through a linked credential directory', async () => {
        const target = path.join(profile, 'target');
        const targetFile = path.join(target, path.basename(file));
        await fs.mkdir(target, { mode: 0o700 });
        await fs.writeFile(targetFile, CREDENTIAL, { mode: 0o600 });
        await fs.symlink(target, directory, process.platform === 'win32' ? 'junction' : 'dir');

        await expectUnsafeDirectory('without following links');
        expect(await fs.readdir(target)).to.deep.equal([path.basename(file)]);
        expect(await fs.readFile(targetFile, 'utf8')).to.equal(CREDENTIAL);
    });

    it('reports the repair when a regular file occupies the credential directory path', async () => {
        await fs.writeFile(directory, CREDENTIAL, { mode: 0o600 });

        await expectUnsafeDirectory('without following links');
        expect(await fs.readFile(directory, 'utf8')).to.equal(CREDENTIAL);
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
