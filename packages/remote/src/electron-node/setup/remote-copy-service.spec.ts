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

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { expect } from 'chai';
import { OS } from '@theia/core';
import { ApplicationPackage } from '@theia/core/shared/@theia/application-package';
import { RemoteFile } from '@theia/core/lib/node/remote/remote-copy-contribution';
import { ArchiveExtractorImpl } from '@theia/filesystem/lib/node/archive/archive-extractor';
import { RemoteConnection } from '../remote-types.js';
import { RemoteCopyService } from './remote-copy-service.js';

class TestableRemoteCopyService extends RemoteCopyService {
    tempDir: string | undefined;

    constructor(protected override readonly applicationPackage: ApplicationPackage, protected readonly files: RemoteFile[]) {
        super();
    }

    protected override async getFiles(): Promise<RemoteFile[]> {
        return this.files;
    }

    protected override async getTempDir(): Promise<string> {
        this.tempDir = await super.getTempDir();
        return this.tempDir;
    }
}

const isWindows = process.platform === 'win32';

describe('RemoteCopyService', () => {

    let projectPath: string;
    let remotePath: string;

    beforeEach(async () => {
        projectPath = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'remote-copy-project-'));
        remotePath = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'remote-copy-remote-'));
        await fs.promises.writeFile(path.join(projectPath, 'run.sh'), '#!/bin/sh', { mode: 0o755 });
        await fs.promises.writeFile(path.join(projectPath, 'readme.txt'), 'readme', { mode: 0o644 });
        // the umask may have removed bits from the requested modes
        await fs.promises.chmod(path.join(projectPath, 'run.sh'), 0o755);
        await fs.promises.chmod(path.join(projectPath, 'readme.txt'), 0o644);
    });

    afterEach(async () => {
        await fs.promises.rm(projectPath, { recursive: true, force: true });
        await fs.promises.rm(remotePath, { recursive: true, force: true });
    });

    async function copyToRemote(files: RemoteFile[], service = new TestableRemoteCopyService({ projectPath } as ApplicationPackage, files)): Promise<string> {
        const destination = path.join(remotePath, 'app.tar');
        const remote = {
            copy: (localPath: string, target: string) => fs.promises.copyFile(localPath, target)
        } as RemoteConnection;
        await service.copyToRemote(remote, { os: OS.Type.Linux, arch: 'x64' }, destination);
        return destination;
    }

    it('copies a complete archive with the content of all files', async () => {
        const archive = await copyToRemote([
            { path: 'run.sh', target: 'bin/run.sh' },
            { path: path.join(projectPath, 'readme.txt'), target: 'readme.txt' }
        ]);
        const files = await new ArchiveExtractorImpl().readFiles(archive);
        expect(files.map(file => [file.path, file.data.toString()])).to.have.deep.members([
            ['bin/run.sh', '#!/bin/sh'],
            ['readme.txt', 'readme']
        ]);
    });

    (isWindows ? it.skip : it)('keeps the mode of files that are copied without a mode', async () => {
        const archive = await copyToRemote([
            { path: 'run.sh', target: 'bin/run.sh' },
            { path: 'readme.txt', target: 'readme.txt', options: {} }
        ]);
        const files = await new ArchiveExtractorImpl().readFiles(archive);
        expect(files.map(file => [file.path, file.mode])).to.have.deep.members([
            ['bin/run.sh', 0o755],
            ['readme.txt', 0o644]
        ]);
    });

    (isWindows ? it.skip : it)('uses the mode given in the options of a file', async () => {
        const archive = await copyToRemote([
            { path: 'readme.txt', target: 'bin/tool', options: { mode: 0o755 } }
        ]);
        const files = await new ArchiveExtractorImpl().readFiles(archive);
        expect(files.map(file => [file.path, file.mode])).to.deep.equal([
            ['bin/tool', 0o755]
        ]);
    });

    it('copies the archive only after all of its data is written', async () => {
        // random data does not compress, so the archive is large enough to be written in several chunks
        const content = randomBytes(4 * 1024 * 1024);
        await fs.promises.writeFile(path.join(projectPath, 'large.bin'), content);
        const archive = await copyToRemote([
            { path: 'large.bin', target: 'large.bin' }
        ]);
        const files = await new ArchiveExtractorImpl().readFiles(archive);
        expect(files).to.have.lengthOf(1);
        expect(files[0].path).to.equal('large.bin');
        expect(files[0].data.equals(content)).to.be.true;
    });

    it('removes the temporary directory after copying', async () => {
        const files: RemoteFile[] = [{ path: 'readme.txt', target: 'readme.txt' }];
        const service = new TestableRemoteCopyService({ projectPath } as ApplicationPackage, files);
        await copyToRemote(files, service);
        expect(service.tempDir).to.not.be.undefined;
        expect(fs.existsSync(service.tempDir!)).to.be.false;
    });

    (isWindows ? it.skip : it)('keeps the mode of files whose options contain an undefined mode', async () => {
        // native dependencies are passed like this when their mode is unknown
        const archive = await copyToRemote([
            { path: 'run.sh', target: 'bin/run.sh', options: { mode: undefined } }
        ]);
        const files = await new ArchiveExtractorImpl().readFiles(archive);
        expect(files.map(file => [file.path, file.mode])).to.deep.equal([
            ['bin/run.sh', 0o755]
        ]);
    });
});
