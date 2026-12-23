// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH and others.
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
import * as os from 'os';
import { dirname, join } from 'path';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { CopilotSdkLoader } from './copilot-sdk-loader.js';

/** What the loader checks for before accepting a module as the SDK. */
const usableSdk = {
    CopilotClient: function CopilotClient(): void { },
    RuntimeConnection: { forStdio: () => ({ kind: 'stdio' }) }
};

class TestableCopilotSdkLoader extends CopilotSdkLoader {

    shipped: unknown;
    unpacked: unknown;
    installed: unknown;
    installedFailure: Error | undefined;
    cliVersion: string | undefined;
    packageCacheDirectories: string[] = [];
    importFailures: string[] = [];
    readonly importedFromCli: string[] = [];

    constructor(protected readonly clis: string[]) {
        super();
        let call = 0;
        Object.assign(this, {
            logger: new MockLogger(),
            cliLocator: { resolve: async () => this.clis[Math.min(call++, this.clis.length - 1)] }
        });
    }

    versionArguments: string[] | undefined;
    packageCacheDirectoriesOverridden = true;

    callGetCliVersion(cli: string): Promise<string | undefined> {
        return super.getCliVersion(cli);
    }

    callGetCliVersionArguments(): string[] {
        return super.getCliVersionArguments();
    }

    protected override getCliVersionArguments(): string[] {
        return this.versionArguments ?? super.getCliVersionArguments();
    }

    callGetPackageCacheDirectories(): string[] {
        return this.getPackageCacheDirectories();
    }

    protected override async importShipped(entry: string): Promise<unknown | undefined> {
        this.importedFromCli.push(entry);
        if (this.importFailures.includes(entry)) {
            return undefined;
        }
        return this.packageCacheDirectories.some(directory => entry.startsWith(directory)) ? this.unpacked : this.shipped;
    }

    protected override async getCliVersion(): Promise<string | undefined> {
        return this.cliVersion;
    }

    protected override getPackageCacheDirectories(): string[] {
        return this.packageCacheDirectoriesOverridden ? this.packageCacheDirectories : super.getPackageCacheDirectories();
    }

    protected override importInstalled(): unknown {
        if (this.installedFailure) {
            throw this.installedFailure;
        }
        return this.installed;
    }
}

describe('CopilotSdkLoader', () => {

    const cli = join('/opt', 'copilot', 'copilot');

    it('should load the SDK that ships with the CLI', async () => {
        const loader = new TestableCopilotSdkLoader([cli]);
        loader.shipped = usableSdk;
        expect(await loader.load()).to.equal(usableSdk);
        expect(loader.importedFromCli).to.deep.equal([join('/opt', 'copilot', 'copilot-sdk', 'index.js')]);
    });

    it('should load the SDK that ships with a CLI that is reached through a link', async function (): Promise<void> {
        if (process.platform === 'win32') {
            this.skip();
        }
        const root = await fs.realpath(await fs.mkdtemp(join(os.tmpdir(), 'copilot-link-')));
        try {
            const installation = join(root, 'installation');
            const shim = join(root, 'bin');
            await fs.mkdir(installation);
            await fs.mkdir(shim);
            const executable = join(installation, 'copilot');
            await fs.writeFile(executable, '');
            const link = join(shim, 'copilot');
            await fs.symlink(executable, link);
            const loader = new TestableCopilotSdkLoader([link]);
            loader.shipped = usableSdk;
            loader.importFailures = [join(shim, 'copilot-sdk', 'index.js')];
            expect(await loader.load()).to.equal(usableSdk);
            expect(loader.importedFromCli).to.deep.equal([
                join(shim, 'copilot-sdk', 'index.js'),
                join(installation, 'copilot-sdk', 'index.js')
            ]);
        } finally {
            await fs.rm(root, { recursive: true, force: true });
        }
    });

    it('should load the SDK that a single executable CLI unpacked into its package cache', async () => {
        const cache = await fs.mkdtemp(join(os.tmpdir(), 'copilot-pkg-'));
        try {
            const entry = join(cache, 'linux-x64', '1.0.124', 'copilot-sdk', 'index.js');
            await fs.mkdir(dirname(entry), { recursive: true });
            await fs.writeFile(entry, '');
            // The SDK of another version does not fit the CLI, which negotiates a protocol version with it.
            await fs.mkdir(join(cache, 'linux-x64', '1.0.123', 'copilot-sdk'), { recursive: true });
            const loader = new TestableCopilotSdkLoader([cli]);
            loader.cliVersion = '1.0.124';
            loader.packageCacheDirectories = [join(cache, 'missing'), cache];
            loader.unpacked = usableSdk;
            expect(await loader.load()).to.equal(usableSdk);
            expect(loader.importedFromCli).to.deep.equal([join('/opt', 'copilot', 'copilot-sdk', 'index.js'), entry]);
        } finally {
            await fs.rm(cache, { recursive: true, force: true });
        }
    });

    it('should take the version the CLI reports', async () => {
        const loader = new TestableCopilotSdkLoader([cli]);
        // Node.js stands in for the CLI, it prints its version on `--version` as well, but does not know `--no-auto-update`.
        loader.versionArguments = ['--version'];
        expect(await loader.callGetCliVersion(process.execPath)).to.equal(process.versions.node);
    });

    it('should ask for the installed version, which the SDK runs, rather than one the CLI updated itself to', () => {
        const loader = new TestableCopilotSdkLoader([cli]);
        expect(loader.callGetCliVersionArguments()).to.deep.equal(['--no-auto-update', '--version']);
    });

    it('should keep searching the package cache when a copy fails to import', async () => {
        const cache = await fs.mkdtemp(join(os.tmpdir(), 'copilot-pkg-'));
        try {
            const broken = join(cache, 'a-broken', '1.0.124', 'copilot-sdk', 'index.js');
            const intact = join(cache, 'linux-x64', '1.0.124', 'copilot-sdk', 'index.js');
            for (const entry of [broken, intact]) {
                await fs.mkdir(dirname(entry), { recursive: true });
                await fs.writeFile(entry, '');
            }
            const loader = new TestableCopilotSdkLoader([cli]);
            loader.cliVersion = '1.0.124';
            loader.packageCacheDirectories = [cache];
            loader.importFailures = [broken];
            loader.unpacked = usableSdk;
            expect(await loader.load()).to.equal(usableSdk);
            expect(loader.importedFromCli.slice(1)).to.deep.equal([broken, intact]);
        } finally {
            await fs.rm(cache, { recursive: true, force: true });
        }
    });

    it('should search the package cache directories in the order of the CLI', () => {
        const previous = { ...process.env };
        try {
            process.env.COPILOT_PKG_CACHE_HOME = join('/pkg-cache');
            process.env.COPILOT_CACHE_HOME = join('/cache');
            process.env.XDG_CACHE_HOME = join('/xdg');
            process.env.COPILOT_HOME = join('/copilot-home');
            const loader = new TestableCopilotSdkLoader([cli]);
            loader.packageCacheDirectoriesOverridden = false;
            const directories = loader.callGetPackageCacheDirectories();
            expect(directories.slice(0, 2)).to.deep.equal([join('/pkg-cache', 'pkg'), join('/cache', 'pkg')]);
            expect(directories).to.include(join('/xdg', 'copilot', 'pkg'));
            expect(directories.slice(-2)).to.deep.equal([join('/copilot-home', 'pkg'), join(os.homedir(), '.copilot', 'pkg')]);
            if (process.platform === 'linux') {
                expect(directories[2]).to.equal(join('/xdg', 'copilot', 'pkg'));
            }
            // A directory that several variables point at is searched once.
            process.env.COPILOT_CACHE_HOME = join('/pkg-cache');
            expect(loader.callGetPackageCacheDirectories().filter(directory => directory === join('/pkg-cache', 'pkg'))).to.have.lengthOf(1);
        } finally {
            process.env = previous;
        }
    });

    it('should accept an SDK that names its stdio factory `forSpawnedStdio`', async () => {
        const loader = new TestableCopilotSdkLoader([cli]);
        const newerSdk = { CopilotClient: usableSdk.CopilotClient, RuntimeConnection: { forSpawnedStdio: () => ({ kind: 'spawned-stdio' }) } };
        loader.shipped = newerSdk;
        expect(await loader.load()).to.equal(newerSdk);
    });

    it('should fall back to an installed SDK when the CLI does not carry one', async () => {
        const loader = new TestableCopilotSdkLoader([cli]);
        loader.installed = usableSdk;
        expect(await loader.load()).to.equal(usableSdk);
    });

    it('should report the CLI when neither it nor an installation provides the SDK', async () => {
        const loader = new TestableCopilotSdkLoader([cli]);
        loader.installedFailure = new Error("Cannot find module '@github/copilot-sdk'");
        try {
            await loader.load();
            expect.fail('should have rejected');
        } catch (error) {
            // The module resolution failure is of no use to the user, the CLI to update is.
            expect(String(error)).to.contain(cli);
            expect(String(error)).to.not.contain('Cannot find module');
        }
    });

    it('should reject an SDK that does not provide what is used', async () => {
        const loader = new TestableCopilotSdkLoader([cli]);
        loader.shipped = { CopilotClient: function (): void { } };
        try {
            await loader.load();
            expect.fail('should have rejected');
        } catch (error) {
            expect(String(error)).to.contain(cli);
            expect(String(error)).to.contain('does not provide the interface');
        }
    });

    it('should load once for as long as the CLI stays the same', async () => {
        const loader = new TestableCopilotSdkLoader([cli]);
        loader.shipped = usableSdk;
        await loader.load();
        await loader.load();
        expect(loader.importedFromCli).to.have.lengthOf(1);
    });

    it('should load again when a different CLI serves the requests', async () => {
        const other = join('/usr', 'local', 'copilot');
        const loader = new TestableCopilotSdkLoader([cli, other]);
        loader.shipped = usableSdk;
        await loader.load();
        await loader.load();
        expect(loader.importedFromCli).to.deep.equal([
            join('/opt', 'copilot', 'copilot-sdk', 'index.js'),
            join('/usr', 'local', 'copilot-sdk', 'index.js')
        ]);
    });

    it('should not remember a failed load, since the CLI can be replaced while running', async () => {
        const loader = new TestableCopilotSdkLoader([cli]);
        loader.shipped = {};
        await loader.load().catch(() => { /* expected */ });
        loader.shipped = usableSdk;
        expect(await loader.load()).to.equal(usableSdk);
        expect(loader.importedFromCli).to.have.lengthOf(2);
    });
});
