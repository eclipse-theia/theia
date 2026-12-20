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

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { createRequire } from 'module';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { pathToFileURL } from 'url';
import { promisify } from 'util';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { ILogger, nls } from '@theia/core';
import { CopilotCliLocator } from './copilot-cli-locator.js';
import { CopilotRuntimeEnv } from './copilot-runtime-env.js';
import type { CopilotClientConstructor, RuntimeConnectionFactory } from './copilot-sdk-types.js';

const execFileAsync = promisify(execFile);

/**
 * Time after which asking the Copilot CLI for its version is given up on. A CLI that is a single
 * executable unpacks its package when it is run for the first time, which can take a while.
 */
const CLI_VERSION_TIMEOUT_MS = 60_000;

/**
 * The part of the Copilot SDK this integration uses at runtime.
 */
export interface CopilotSdkApi {
    readonly CopilotClient: CopilotClientConstructor;
    readonly RuntimeConnection: RuntimeConnectionFactory;
}

/**
 * Provides the Copilot SDK that belongs to the Copilot CLI in use.
 *
 * The SDK is not a dependency of this extension. It is published as `@github/copilot-sdk`, but that
 * package depends on the CLI, which is a large proprietary binary that an application must not have
 * to ship, see {@link CopilotCliLocator}. The CLI carries its own copy of the SDK, so the one
 * belonging to the CLI that is actually going to serve the requests is loaded from there: next to
 * its executable up to version 1.0.84, and from the package cache the executable unpacks itself into
 * since version 1.0.85. The SDK has to match the CLI, since both negotiate a protocol version. What
 * is used of its API is mirrored in `copilot-sdk-types.ts` rather than taken from the package.
 *
 * An installed `@github/copilot-sdk` is used when the CLI does not carry one, so that an application
 * which does depend on the package keeps working.
 */
@injectable()
export class CopilotSdkLoader {

    @inject(CopilotCliLocator)
    protected readonly cliLocator: CopilotCliLocator;

    @inject(ILogger) @named('ai-copilot:CopilotSdkLoader')
    protected readonly logger: ILogger;

    protected loaded: Promise<CopilotSdkApi> | undefined;
    protected loadedFrom: string | undefined;

    /**
     * Loads the SDK, and remembers it for as long as the CLI it belongs to stays the same.
     */
    async load(): Promise<CopilotSdkApi> {
        const cli = await this.cliLocator.resolve();
        if (!this.loaded || this.loadedFrom !== cli) {
            this.loadedFrom = cli;
            this.loaded = this.doLoad(cli);
            // Don't remember a failed load: a different CLI can be configured while we are running.
            this.loaded.catch(() => {
                if (this.loadedFrom === cli) {
                    this.loaded = undefined;
                    this.loadedFrom = undefined;
                }
            });
        }
        return this.loaded;
    }

    protected async doLoad(cli: string): Promise<CopilotSdkApi> {
        const candidate = await this.importShippedNextToCli(cli) ?? await this.importUnpacked(cli) ?? this.tryImportInstalled();
        const api = this.toApi(candidate);
        if (!api && candidate !== undefined) {
            // An SDK was found, but it does not provide what this integration uses.
            throw new Error(nls.localize('theia/ai/copilot/sdkUnusable',
                'The Copilot SDK of the GitHub Copilot CLI at {0} does not provide the interface this integration needs. '
                + 'The log of the backend shows where it was loaded from.', cli));
        }
        if (!api) {
            throw new Error(nls.localize('theia/ai/copilot/sdkNotFound',
                'Could not load the Copilot SDK of the GitHub Copilot CLI at {0}. The log of the backend lists the locations that were '
                + 'searched. Check that the CLI runs, for example with `copilot --version`, or reinstall it with `npm install -g @github/copilot`.', cli));
        }
        return api;
    }

    /**
     * Imports the copy of the SDK that ships next to the executable, looked for both in the directory
     * the CLI was found in and in the one it leads to when what was found is a link.
     */
    protected async importShippedNextToCli(cli: string): Promise<unknown | undefined> {
        const directories = [dirname(cli)];
        const target = dirname(await fs.realpath(cli).catch(() => cli));
        if (!directories.includes(target)) {
            directories.push(target);
        }
        for (const directory of directories) {
            const loaded = await this.importShipped(join(directory, 'copilot-sdk', 'index.js'));
            if (loaded !== undefined) {
                return loaded;
            }
        }
        return undefined;
    }

    /**
     * Imports the copy of the SDK that ships with the CLI. It is an ES module, hence the import by URL.
     */
    protected async importShipped(entry: string): Promise<unknown | undefined> {
        try {
            const loaded = await this.dynamicImport(pathToFileURL(entry).href);
            this.logger.info(`Copilot: using the Copilot SDK at ${entry}.`);
            return loaded;
        } catch (error) {
            // A missing file is expected, CLIs since version 1.0.85 do not ship the SDK next to the executable.
            if ((error as NodeJS.ErrnoException)?.code === 'ERR_MODULE_NOT_FOUND') {
                this.logger.info(`Copilot: no Copilot SDK at ${entry}.`);
            } else {
                this.logger.info(`Copilot: could not load the Copilot SDK at ${entry}:`, error);
            }
            return undefined;
        }
    }

    /**
     * Imports the copy of the SDK of a CLI that is a single executable, which is how the platform packages
     * ship it since version 1.0.85. Such a CLI unpacks its package, the SDK included, into its package cache
     * when it is run. Asking it for its version does that as well, and tells which version to look for.
     */
    protected async importUnpacked(cli: string): Promise<unknown | undefined> {
        const version = await this.getCliVersion(cli);
        if (!version) {
            return undefined;
        }
        for (const directory of this.getPackageCacheDirectories()) {
            // The packages are kept per platform, for example `linux-x64`, and as `universal` for an update.
            const platforms = (await fs.readdir(directory).catch(() => [] as string[])).sort();
            for (const platform of platforms) {
                const entry = join(directory, platform, version, 'copilot-sdk', 'index.js');
                if (await fs.access(entry).then(() => true, () => false)) {
                    // A copy that fails to import, for example one that was not unpacked completely, is skipped.
                    const loaded = await this.importShipped(entry);
                    if (loaded !== undefined) {
                        return loaded;
                    }
                }
            }
        }
        this.logger.info(`Copilot: no Copilot SDK of version ${version} in the package cache of the CLI at ${cli}, `
            + `searched ${this.getPackageCacheDirectories().join(', ')}.`);
        return undefined;
    }

    /**
     * The version the CLI reports, for example `1.0.124` of `GitHub Copilot CLI 1.0.124.`.
     */
    protected async getCliVersion(cli: string): Promise<string | undefined> {
        try {
            const { stdout } = await execFileAsync(cli, this.getCliVersionArguments(), {
                timeout: CLI_VERSION_TIMEOUT_MS,
                windowsHide: true,
                env: CopilotRuntimeEnv.withoutTokens(process.env)
            });
            return /\d+\.\d+\.\d+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?/.exec(stdout)?.[0];
        } catch (error) {
            this.logger.info(`Copilot: could not determine the version of the CLI at ${cli}:`, error);
            return undefined;
        }
    }

    /**
     * The arguments that make the CLI report the version that serves the requests.
     *
     * By default, the CLI runs a newer version it has updated itself to, if there is one in its package
     * cache, and reports that version. The SDK starts the runtime with `--no-auto-update`, though, which
     * runs the installed version. The SDK has to match the runtime, so the version is asked for the same way.
     */
    protected getCliVersionArguments(): string[] {
        return ['--no-auto-update', '--version'];
    }

    /**
     * The directories the CLI keeps its packages in, in the order in which the CLI searches them.
     * The layout is not documented by GitHub, it mirrors what the CLI does as of version 1.0.124.
     */
    protected getPackageCacheDirectories(): string[] {
        const home = homedir();
        const xdgCache = process.env.XDG_CACHE_HOME || join(home, '.cache');
        const directories = [
            process.env.COPILOT_PKG_CACHE_HOME,
            process.env.COPILOT_CACHE_HOME,
            // The cache directory of the platform, which is the next one on Linux.
            process.platform === 'darwin' ? join(home, 'Library', 'Caches', 'copilot') : undefined,
            process.platform === 'win32' ? join(process.env.LOCALAPPDATA || join(home, '.cache'), 'copilot') : undefined,
            join(xdgCache, 'copilot'),
            process.env.COPILOT_HOME,
            join(home, '.copilot')
        ];
        return [...new Set(directories.filter((directory): directory is string => !!directory).map(directory => join(directory, 'pkg')))];
    }

    /**
     * Imports an installed SDK if there is one, so that a missing package is reported as the CLI not
     * providing what is needed rather than as a module that cannot be found.
     */
    protected tryImportInstalled(): unknown {
        try {
            return this.importInstalled();
        } catch (error) {
            this.logger.info('Copilot: no installed Copilot SDK either:', error);
            return undefined;
        }
    }

    /**
     * Imports an installed `@github/copilot-sdk`, for an application that depends on the package.
     */
    protected importInstalled(): unknown {
        // A real require is needed here: the ambient one is rewritten when the backend is bundled.
        return createRequire(import.meta.filename)('@github/copilot-sdk');
    }

    /**
     * Dynamic import through a constructed function, so that a bundler leaves it alone: what is
     * imported here is resolved on the machine running the backend, not at build time.
     */
    protected dynamicImport(url: string): Promise<unknown> {
        return new Function('url', 'return import(url)')(url);
    }

    /**
     * Checks that what was loaded provides what is used, so that an incompatible CLI is reported as
     * such instead of failing somewhere in the middle of a request.
     */
    protected toApi(loaded: unknown): CopilotSdkApi | undefined {
        const api = loaded as CopilotSdkApi | undefined;
        // Newer SDKs, such as the one of CLI 1.0.124, name the stdio factory `forSpawnedStdio`, older ones `forStdio`.
        const connections = api?.RuntimeConnection;
        if (typeof api?.CopilotClient !== 'function'
            || (typeof connections?.forSpawnedStdio !== 'function' && typeof connections?.forStdio !== 'function')) {
            return undefined;
        }
        return api;
    }
}
