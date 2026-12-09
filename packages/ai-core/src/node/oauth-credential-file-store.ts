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

import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import URI from '@theia/core/lib/common/uri';
import { inject, injectable } from '@theia/core/shared/inversify';

export const OAuthCredentialFileStore = Symbol('OAuthCredentialFileStore');

/** Backend-only storage of serialized JSON records, one private file per service. */
export interface OAuthCredentialFileStore {
    read(service: string): Promise<string | undefined>;
    write(service: string, json: string): Promise<void>;
    delete(service: string): Promise<void>;
}

@injectable()
export class OAuthCredentialFileStoreImpl implements OAuthCredentialFileStore {
    @inject(EnvVariablesServer)
    protected readonly envVariablesServer: EnvVariablesServer;

    async read(service: string): Promise<string | undefined> {
        try {
            const directory = await this.directory();
            await this.checkDirectory(directory);
            const file = path.join(directory, this.fileName(service));
            const stat = await fs.lstat(file);
            if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
                throw new Error('OAuth credentials must be stored in a private regular file.');
            }
            return await fs.readFile(file, 'utf8');
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                throw error;
            }
            return undefined;
        }
    }

    async write(service: string, json: string): Promise<void> {
        const directory = await this.directory();
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        await this.checkDirectory(directory);
        const temporary = path.join(directory, `.tmp-${randomUUID()}`);
        const file = await fs.open(temporary, 'wx', 0o600);
        try {
            try {
                await file.writeFile(json, 'utf8');
            } finally {
                await file.close();
            }
            await fs.rename(temporary, path.join(directory, this.fileName(service)));
        } catch (error) {
            await fs.rm(temporary, { force: true });
            throw error;
        }
    }

    async delete(service: string): Promise<void> {
        try {
            const directory = await this.directory();
            await this.checkDirectory(directory);
            await fs.rm(path.join(directory, this.fileName(service)), { force: true });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                throw error;
            }
        }
    }

    protected async directory(): Promise<string> {
        const configDirUri = await this.envVariablesServer.getConfigDirUri();
        return new URI(configDirUri).resolve('oauth-credentials').path.fsPath();
    }

    protected async checkDirectory(directory: string): Promise<void> {
        const stat = await fs.lstat(directory);
        if (!stat.isDirectory() || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
            throw new Error('The OAuth credentials directory must be private and must not be a symbolic link.');
        }
    }

    protected fileName(service: string): string {
        // Escape case as well as path separators so distinct names also stay distinct on case-insensitive disks.
        const escaped = service.replace(/[^a-z0-9_-]/g, character => `%${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
        const basename = escaped.length <= 200 ? escaped : `!${createHash('sha256').update(service, 'utf16le').digest('hex')}`;
        return `${basename}.json`;
    }
}
