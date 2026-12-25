// *****************************************************************************
// Copyright (C) 2026 Sanket Patel and others.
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
import * as fs from 'fs';
import os = require('os');
import * as path from 'path';
import { PassThrough } from 'stream';
import * as sinon from 'sinon';
import electronGet = require('@electron/get');
import unzipper = require('unzipper');
import { ffmpegNameAndLocation } from './ffmpeg';
import { replaceFfmpeg } from './replace-ffmpeg';

describe('replaceFfmpeg', () => {

    const electronVersion = '1.2.3';

    let tempRoot: string;
    let cacheTmpDir: string;
    let ffmpegName: string;
    let downloadCount: number;

    beforeEach(async () => {
        tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'theia-ffmpeg-test-'));
        cacheTmpDir = path.join(tempRoot, 'tmp');
        await fs.promises.mkdir(cacheTmpDir, { recursive: true });
        ffmpegName = ffmpegNameAndLocation().name;
        downloadCount = 0;

        const env = { ...process.env };
        delete env.ELECTRON_INSTALL_ARCH;
        delete env.ELECTRON_INSTALL_PLATFORM;
        delete env.npm_config_arch;
        delete env.npm_config_platform;
        sinon.replace(process, 'env', env);

        let archiveContent = '';
        sinon.stub(os, 'tmpdir').returns(cacheTmpDir);
        sinon.stub(console, 'warn');
        sinon.stub(electronGet, 'downloadArtifact').callsFake(async options => {
            downloadCount++;
            if (!('arch' in options)) {
                throw new Error('Expected a platform-specific FFmpeg archive');
            }
            archiveContent = `ffmpeg-${options.arch}`;
            return path.join(tempRoot, 'ffmpeg.zip');
        });
        sinon.stub(unzipper.Open, 'file').callsFake(async () => ({
            files: [{
                path: ffmpegName,
                stream: () => {
                    const stream = new PassThrough();
                    stream.end(archiveContent);
                    return stream;
                }
            }]
        } as unknown as unzipper.CentralDirectory));
    });

    afterEach(async () => {
        sinon.restore();
        await fs.promises.rm(tempRoot, { recursive: true, force: true });
    });

    async function createFfmpegTarget(directory: string): Promise<string> {
        const target = path.join(tempRoot, directory, ffmpegName);
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.writeFile(target, 'original');
        return target;
    }

    async function replaceWithArch(arch: NodeJS.Architecture, ffmpegPath: string): Promise<void> {
        const archDescriptor = Object.getOwnPropertyDescriptor(process, 'arch');
        if (!archDescriptor) {
            throw new Error('Unable to override process.arch');
        }
        Object.defineProperty(process, 'arch', { ...archDescriptor, value: arch });
        if (process.platform === 'darwin') {
            process.env.npm_config_arch = arch;
        }
        try {
            await replaceFfmpeg({ electronVersion, ffmpegPath });
        } finally {
            Object.defineProperty(process, 'arch', archDescriptor);
        }
    }

    it('uses the host platform and architecture in the cache key', async () => {
        const x64Target = await createFfmpegTarget('x64');
        const arm64Target = await createFfmpegTarget('arm64');

        await replaceWithArch('x64', x64Target);
        await replaceWithArch('x64', x64Target);
        await replaceWithArch('arm64', arm64Target);

        expect(downloadCount).to.equal(2);
        expect(await fs.promises.readFile(x64Target, 'utf8')).to.equal('ffmpeg-x64');
        expect(await fs.promises.readFile(arm64Target, 'utf8')).to.equal('ffmpeg-arm64');

        const cacheDirectory = path.join(cacheTmpDir, 'theia-cli/cache');
        const x64Cache = path.join(cacheDirectory, `electron-v${electronVersion}-${process.platform}-x64`, ffmpegName);
        const arm64Cache = path.join(cacheDirectory, `electron-v${electronVersion}-${process.platform}-arm64`, ffmpegName);
        expect(await fs.promises.readFile(x64Cache, 'utf8')).to.equal('ffmpeg-x64');
        expect(await fs.promises.readFile(arm64Cache, 'utf8')).to.equal('ffmpeg-arm64');
    });

    it('uses the requested platform and Electron target architecture for the archive and cache', async () => {
        process.env.ELECTRON_INSTALL_PLATFORM = 'linux';
        process.env.npm_config_arch = 'x64';
        process.env.ELECTRON_INSTALL_ARCH = 'arm64';
        ffmpegName = 'libffmpeg.dylib';
        const ffmpegPath = await createFfmpegTarget('cross');
        const options = { platform: 'darwin' as const, electronVersion, ffmpegPath };

        await replaceFfmpeg(options);
        await replaceFfmpeg(options);

        expect(downloadCount).to.equal(1);
        sinon.assert.calledWithMatch(electronGet.downloadArtifact as sinon.SinonStub, { platform: 'darwin', arch: 'arm64' });
        const cache = path.join(cacheTmpDir, 'theia-cli/cache', `electron-v${electronVersion}-darwin-arm64`, ffmpegName);
        expect(await fs.promises.readFile(cache, 'utf8')).to.equal('ffmpeg-arm64');

        delete process.env.ELECTRON_INSTALL_ARCH;
        await replaceFfmpeg(options);
        expect(downloadCount).to.equal(2);
        expect(await fs.promises.readFile(ffmpegPath, 'utf8')).to.equal('ffmpeg-x64');
    });
});
