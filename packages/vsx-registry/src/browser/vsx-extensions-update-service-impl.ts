// *****************************************************************************
// Copyright (C) 2026 Safi Seid-Ahmad, K2view and others.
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

import * as semver from 'semver';
import { inject, injectable, named, postConstruct } from '@theia/core/shared/inversify';
import { Emitter, ILogger } from '@theia/core';
import { ApplicationServer } from '@theia/core/lib/common/application-protocol';
import { PluginIdentifiers } from '@theia/plugin-ext';
import { DuplicateExtensionError, PluginServer } from '@theia/plugin-ext/lib/common/plugin-protocol';
import { VSCodeExtensionUri } from '@theia/plugin-ext-vscode/lib/common/plugin-vscode-uri';
import { VSXTargetPlatform } from '@theia/ovsx-client/lib/ovsx-types';
import { VSXRegistryService } from '../common/vsx-registry-service.js';
import { VSXExtensionsModel } from './vsx-extensions-model.js';
import { VSXExtensionsUpdateService } from './vsx-extensions-update-service.js';

@injectable()
export class VSXExtensionsUpdateServiceImpl implements VSXExtensionsUpdateService {

    static readonly MAX_CONCURRENT_LOOKUPS = 4;
    static readonly MAX_CONSECUTIVE_FAILURES = 3;

    @inject(VSXExtensionsModel)
    protected readonly model: VSXExtensionsModel;

    @inject(VSXRegistryService)
    protected readonly registryService: VSXRegistryService;

    @inject(ApplicationServer)
    protected readonly applicationServer: ApplicationServer;

    @inject(PluginServer)
    protected readonly pluginServer: PluginServer;

    @inject(ILogger) @named('vsx-registry:VSXExtensionsUpdateServiceImpl')
    protected readonly logger: ILogger;

    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange = this.onDidChangeEmitter.event;

    /** Latest compatible stable version per unversioned extension id. */
    protected readonly latestVersions = new Map<string, string>();
    protected outdatedIds: string[] = [];
    protected currentRun: Promise<boolean> | undefined;

    @postConstruct()
    protected init(): void {
        this.model.onDidChange(() => this.fireIfChanged(false));
    }

    checkForUpdates(): Promise<boolean> {
        if (!this.currentRun) {
            this.currentRun = this.doCheckForUpdates().finally(() => this.currentRun = undefined);
        }
        return this.currentRun;
    }

    getLatestVersion(extensionId: string): string | undefined {
        return this.latestVersions.get(extensionId);
    }

    isOutdated(extensionId: string): boolean {
        return this.outdatedIds.includes(extensionId);
    }

    getOutdatedIds(): string[] {
        return [...this.outdatedIds];
    }

    async installUpdate(extensionId: string): Promise<boolean> {
        const latest = this.latestVersions.get(extensionId);
        if (latest === undefined || !this.isOutdated(extensionId)) {
            return false;
        }
        try {
            await this.pluginServer.install(VSCodeExtensionUri.fromId(extensionId).toString(), undefined, { version: latest });
            return true;
        } catch (error) {
            if (DuplicateExtensionError.is(error)) {
                return false;
            }
            throw error;
        }
    }

    protected async doCheckForUpdates(): Promise<boolean> {
        let completed = false;
        let versionsChanged = false;
        try {
            await this.model.ready;
            const targetPlatform = await this.applicationServer.getApplicationPlatform() as VSXTargetPlatform;
            const ids = this.getCheckedIds();
            const abortThreshold = Math.min(VSXExtensionsUpdateServiceImpl.MAX_CONSECUTIVE_FAILURES, ids.length);
            let successes = 0;
            let failures = 0;
            let consecutiveFailures = 0;
            let next = 0;
            // A registry that cannot be reached rejects every lookup. Once a lookup was answered, a rejection only
            // concerns its own extension, e.g. one that the registry answers with an error.
            const unreachable = (): boolean => successes === 0 && consecutiveFailures >= abortThreshold;
            const worker = async (): Promise<void> => {
                while (next < ids.length && !unreachable()) {
                    const id = ids[next++];
                    try {
                        const latest = await this.registryService.findLatestCompatibleExtension(
                            { extensionId: id, includeAllVersions: true, targetPlatform },
                            // older versions cannot be an update, so the lookup may stop at the installed one
                            { includePreRelease: false, newerThan: this.getHighestInstalledVersion(id) }
                        );
                        successes++;
                        consecutiveFailures = 0;
                        if (latest && !latest.error && latest.version) {
                            if (this.latestVersions.get(id) !== latest.version) {
                                this.latestVersions.set(id, latest.version);
                                versionsChanged = true;
                            }
                        } else if (this.latestVersions.delete(id)) {
                            versionsChanged = true;
                        }
                    } catch (error) {
                        this.logger.debug(`Could not look up the latest version of '${id}'`, error);
                        failures++;
                        consecutiveFailures++;
                    }
                }
            };
            const workerCount = Math.min(VSXExtensionsUpdateServiceImpl.MAX_CONCURRENT_LOOKUPS, ids.length);
            await Promise.all(Array.from({ length: workerCount }, worker));
            completed = next >= ids.length && failures === 0;
        } catch (error) {
            this.logger.debug('Checking for extension updates failed', error);
        }
        this.fireIfChanged(versionsChanged);
        return completed;
    }

    /**
     * Unversioned ids of the installed extensions that are neither built-in nor pending uninstallation.
     * An extension with a version that is not valid semver cannot be compared and is left out as well.
     */
    protected getCheckedIds(): string[] {
        const ids = new Set<string>();
        for (const versionedId of this.model.installed) {
            const id = PluginIdentifiers.toUnversioned(versionedId as PluginIdentifiers.VersionedId);
            if (!this.model.isBuiltIn(id)) {
                ids.add(id);
            }
        }
        return [...ids].filter(id => this.getInstalledVersions(id, false).length > 0
            && this.getInstalledVersions(id, true).every(version => semver.valid(version)));
    }

    /** The highest installed version of an extension, including versions pending uninstallation. */
    protected getHighestInstalledVersion(id: string): string | undefined {
        return semver.rsort(this.getInstalledVersions(id, true).filter(version => semver.valid(version)))[0];
    }

    /** The installed versions of an extension, optionally including those pending uninstallation. */
    protected getInstalledVersions(id: string, includeUninstalled: boolean): string[] {
        const versions: string[] = [];
        for (const versionedId of this.model.installed) {
            const idAndVersion = PluginIdentifiers.idAndVersionFromVersionedId(versionedId);
            if (idAndVersion?.id === id && (includeUninstalled || !this.model.isUninstalled(versionedId))) {
                versions.push(idAndVersion.version);
            }
        }
        return versions;
    }

    protected computeOutdatedIds(): string[] {
        const outdated: string[] = [];
        for (const [id, latest] of this.latestVersions) {
            const installedVersions = this.getInstalledVersions(id, true);
            const hasLiveVersion = this.getInstalledVersions(id, false).length > 0;
            if (hasLiveVersion && semver.valid(latest)
                && installedVersions.every(version => semver.valid(version) && semver.gt(latest, version))) {
                outdated.push(id);
            }
        }
        return outdated.sort();
    }

    protected fireIfChanged(versionsChanged: boolean): void {
        const outdated = this.computeOutdatedIds();
        const outdatedChanged = outdated.length !== this.outdatedIds.length || outdated.some((id, index) => id !== this.outdatedIds[index]);
        this.outdatedIds = outdated;
        if (versionsChanged || outdatedChanged) {
            this.onDidChangeEmitter.fire();
        }
    }
}
