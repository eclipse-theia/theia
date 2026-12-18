// *****************************************************************************
// Copyright (C) 2023 TypeFox and others.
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

import { TarArchive } from 'archiver';
import { once } from 'events';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { ApplicationPackage } from '@theia/core/shared/@theia/application-package';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { RemoteConnection } from '../remote-types.js';
import { RemotePlatform } from '@theia/core/lib/node/remote/remote-cli-contribution';
import { RemoteNativeDependencyService } from './remote-native-dependency-service.js';
import { ContributionProvider } from '@theia/core';
import { RemoteCopyRegistryImpl } from './remote-copy-contribution.js';
import { RemoteCopyContribution, RemoteFile } from '@theia/core/lib/node/remote/remote-copy-contribution';

@injectable()
export class RemoteCopyService {

    @inject(ApplicationPackage)
    protected readonly applicationPackage: ApplicationPackage;

    @inject(RemoteCopyRegistryImpl)
    protected readonly copyRegistry: RemoteCopyRegistryImpl;

    @inject(RemoteNativeDependencyService)
    protected readonly nativeDependencyService: RemoteNativeDependencyService;

    @inject(ContributionProvider) @named(RemoteCopyContribution)
    protected readonly copyContributions: ContributionProvider<RemoteCopyContribution>;

    protected initialized = false;

    async copyToRemote(remote: RemoteConnection, remotePlatform: RemotePlatform, destination: string): Promise<void> {
        const zipName = path.basename(destination);
        const projectPath = this.applicationPackage.projectPath;
        const tempDir = await this.getTempDir();
        const zipPath = path.join(tempDir, zipName);
        const files = await this.getFiles(remotePlatform, tempDir);
        // We stream to a file here and then copy it because it is faster
        // Copying files via sftp is 4x times faster compared to readable streams
        const stream = fs.createWriteStream(zipPath);
        const written = once(stream, 'close');
        const archive = new TarArchive({
            gzip: true
        });
        archive.pipe(stream);
        for (const file of files) {
            const filePath = path.isAbsolute(file.path)
                ? file.path
                : path.join(projectPath, file.path);

            const mode = file.options?.mode;
            archive.file(filePath, {
                name: file.target,
                // archiver uses the mode of the file only if no `mode` property is given:
                // an explicit `undefined` results in 0644 and drops the executable bits.
                ...(mode !== undefined ? { mode } : {})
            });
        }
        // `finalize` resolves before the compressed data is flushed to the file, so wait for the file to be closed as well
        await Promise.all([archive.finalize(), written]);
        await remote.copy(zipPath, destination);
        await fs.promises.rm(tempDir, {
            recursive: true,
            force: true
        });
    }

    protected async getFiles(remotePlatform: RemotePlatform, tempDir: string): Promise<RemoteFile[]> {
        const [localFiles, nativeDependencies] = await Promise.all([
            this.loadCopyContributions(),
            this.loadNativeDependencies(remotePlatform, tempDir)
        ]);
        return [...localFiles, ...nativeDependencies];
    }

    protected async loadCopyContributions(): Promise<RemoteFile[]> {
        if (this.initialized) {
            return this.copyRegistry.getFiles();
        }
        await Promise.all(this.copyContributions.getContributions()
            .map(copyContribution => copyContribution.copy(this.copyRegistry)));
        this.initialized = true;
        return this.copyRegistry.getFiles();
    }

    protected async loadNativeDependencies(remotePlatform: RemotePlatform, tempDir: string): Promise<RemoteFile[]> {
        const dependencyFiles = await this.nativeDependencyService.downloadDependencies(remotePlatform, tempDir);
        return dependencyFiles.map(file => ({
            path: file.path,
            target: file.target,
            options: {
                mode: file.mode
            }
        }));
    }

    protected async getTempDir(): Promise<string> {
        const dir = path.join(os.tmpdir(), 'theia-remote-');
        const tempDir = await fs.promises.mkdtemp(dir);
        return tempDir;
    }

    protected async getRemoteDownloadLocation(): Promise<string | undefined> {
        return undefined;
    }
}
