// *****************************************************************************
// Copyright (C) 2020 TypeFox and others.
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

import { injectable, inject, postConstruct, named } from '@theia/core/shared/inversify';
import debounce from 'p-debounce';
import markdownit from '@theia/core/shared/markdown-it';
import * as DOMPurify from '@theia/core/shared/dompurify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { CancellationToken, CancellationTokenSource } from '@theia/core/lib/common/cancellation';
import { HostedPluginSupport } from '@theia/plugin-ext/lib/hosted/browser/hosted-plugin';
import { isConnectionScopedBackendPlugin } from '@theia/plugin-ext/lib/hosted/common/hosted-plugin';
import { VSXExtension, VSXExtensionFactory } from './vsx-extension.js';
import { ProgressService } from '@theia/core/lib/common/progress-service';
import { VSXExtensionsSearchModel } from './vsx-extensions-search-model.js';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { VSXAllVersions, VSXExtensionRaw, VSXSearchEntry, VSXSearchOptions, VSXTargetPlatform } from '@theia/ovsx-client/lib/ovsx-types';
import { OVSXApiFilterProvider } from '@theia/ovsx-client';
import { ApplicationServer } from '@theia/core/lib/common/application-protocol';
import { VSXRegistryService } from '../common/vsx-registry-service.js';
import { RequestService } from '@theia/core/shared/@theia/request';
import { DeployedPlugin, HostedPluginServer, PluginIdentifiers, PluginType } from '@theia/plugin-ext';
import { HostedPluginWatcher } from '@theia/plugin-ext/lib/hosted/browser/hosted-plugin-watcher';
import { ILogger } from '@theia/core';
import { WorkspaceRecommendationsService } from './recommended-extensions/workspace-recommendations-service.js';

@injectable()
export class VSXExtensionsModel {
    protected initialized: Promise<void>;
    /**
     * Single source for all extensions
     */
    protected readonly extensions = new Map<string, VSXExtension>();
    protected readonly onDidChangeEmitter = new Emitter<void>();
    protected disabled = new Set<PluginIdentifiers.UnversionedId>();
    protected uninstalled = new Set<PluginIdentifiers.VersionedId>();
    protected deployed = new Set<PluginIdentifiers.VersionedId>();
    protected _versionedInstalled = new Set<PluginIdentifiers.VersionedId>();
    protected _unversionedInstalled = new Set<PluginIdentifiers.UnversionedId>();
    protected _recommended = new Set<string>();
    protected _searchResult = new Set<string>();
    protected builtins = new Set<PluginIdentifiers.UnversionedId>();
    protected _searchError?: string;

    protected searchCancellationTokenSource = new CancellationTokenSource();
    protected updateSearchResult = debounce(async () => {
        const { token } = this.resetSearchCancellationTokenSource();
        // Only the free-text portion is sent to OVSX; `@`-prefixed mode and type tokens are
        // consumed locally by the search model and would otherwise return no OVSX matches.
        const { freeText } = this.search.parseQuery();
        await this.doUpdateSearchResult({ query: freeText, includeAllVersions: true }, token);
    }, 500);

    @inject(VSXRegistryService)
    protected readonly vsxRegistryService: VSXRegistryService;

    @inject(RequestService)
    protected readonly request: RequestService;

    @inject(HostedPluginSupport)
    protected readonly pluginSupport: HostedPluginSupport;

    @inject(HostedPluginWatcher)
    protected pluginWatcher: HostedPluginWatcher;

    @inject(HostedPluginServer)
    protected readonly pluginServer: HostedPluginServer;

    @inject(VSXExtensionFactory)
    protected readonly extensionFactory: VSXExtensionFactory;

    @inject(ProgressService)
    protected readonly progressService: ProgressService;

    @inject(PreferenceService)
    protected readonly preferences: PreferenceService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(WorkspaceRecommendationsService)
    protected readonly workspaceRecommendationsService: WorkspaceRecommendationsService;

    @inject(VSXExtensionsSearchModel)
    readonly search: VSXExtensionsSearchModel;

    @inject(OVSXApiFilterProvider)
    protected vsxApiFilter: OVSXApiFilterProvider;

    @inject(ApplicationServer)
    protected readonly applicationServer: ApplicationServer;

    @inject(ILogger) @named('vsx-registry:VSXExtensionsModel')
    protected readonly logger: ILogger;

    @postConstruct()
    protected init(): void {
        this.initialized = this.doInit().catch(e => this.logger.error(e));
    }

    protected async doInit(): Promise<void> {
        await Promise.all([
            this.initInstalled(),
            this.initSearchResult(),
            this.initRecommended(),
        ]);
    }

    get onDidChange(): Event<void> {
        return this.onDidChangeEmitter.event;
    }

    get installed(): IterableIterator<string> {
        return this._versionedInstalled.values();
    }

    get searchError(): string | undefined {
        return this._searchError;
    }

    get searchResult(): IterableIterator<string> {
        return this._searchResult.values();
    }

    get recommended(): IterableIterator<string> {
        return this._recommended.values();
    }

    setOnlyShowVerifiedExtensions(bool: boolean): void {
        if (this.preferences.get('extensions.onlyShowVerifiedExtensions') !== bool) {
            this.preferences.updateValue('extensions.onlyShowVerifiedExtensions', bool);
        }
        this.updateSearchResult();
    }

    isBuiltIn(id: string): boolean {
        return this.builtins.has(id as PluginIdentifiers.UnversionedId);
    }

    /**
     * @param id should be a ${@link PluginIdentifiers.VersionedId}
     * @returns `true` if the specific version queried installed
     */
    isInstalledAtSpecificVersion(id: string): boolean {
        return this._versionedInstalled.has(id as PluginIdentifiers.VersionedId);
    }

    /**
     * @param id should be an unversioned Identifier
     * @returns `true` if any version of the plugin is installed
     */
    isInstalled(id: string): boolean {
        return this._unversionedInstalled.has(id as PluginIdentifiers.UnversionedId);
    }

    isUninstalled(id: string): boolean {
        return this.uninstalled.has(id as PluginIdentifiers.VersionedId);
    }

    isDeployed(id: string): boolean {
        return this.deployed.has(id as PluginIdentifiers.VersionedId);
    }

    isDisabled(id: string): boolean {
        return this.disabled.has(id as PluginIdentifiers.UnversionedId);
    }

    getExtension(id: string): VSXExtension | undefined {
        return this.extensions.get(id);
    }

    resolve(id: string): Promise<VSXExtension> {
        return this.doChange(async () => {
            await this.initialized;
            const extension = await this.refresh(id);
            if (!extension) {
                throw new Error(`Failed to resolve ${id} extension.`);
            }
            if (extension.readme === undefined && extension.readmeUrl) {
                try {
                    // A README served by the local plugin host (installed extensions) is same-origin and can be
                    // fetched directly by the frontend. A remote registry README must go through the backend
                    // `VSXRegistryService`, which only allows fetching from configured OVSX registry origins.
                    const rawReadme = extension.localReadmeUrl
                        ? await this.fetchLocalReadme(extension.localReadmeUrl)
                        : await this.vsxRegistryService.fetchReadme(extension.readmeUrl);
                    if (rawReadme) {
                        const readme = this.compileReadme(rawReadme);
                        extension.update({ readme });
                    }
                } catch (e) {
                    this.logger.error(`[${id}]: failed to compile readme, reason:`, e);
                }
            }
            return extension;
        });
    }

    /**
     * Fetches the README of an installed extension from the local plugin host.
     *
     * The URL is same-origin, so it is fetched directly by the frontend. It must not go through the
     * `RequestService`: in Electron, that service always proxies requests to the backend, which only
     * allows URLs matching the contributed allow-list patterns and rejects the local plugin host URL.
     */
    protected async fetchLocalReadme(url: string): Promise<string> {
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`Request to '${url}' failed with status ${response.status}.`);
        }
        return response.text();
    }

    protected async initInstalled(): Promise<void> {
        await this.pluginSupport.willStart;
        try {
            await this.updateInstalled();
        } catch (e) {
            this.logger.error(e);
        }

        this.pluginWatcher.onDidDeploy(() => {
            this.updateInstalled();
        });
        // The local metadata of deployed extensions can arrive after `updateInstalled` is done.
        this.pluginSupport.onDidChangePlugins(() => this.onDidChangeEmitter.fire());
    }

    protected async initSearchResult(): Promise<void> {
        this.search.onDidChangeQuery(() => this.updateSearchResult());
        try {
            await this.updateSearchResult();
        } catch (e) {
            this.logger.error(e);
        }
    }

    protected async initRecommended(): Promise<void> {
        this.preferences.onPreferenceChanged(change => {
            if (change.preferenceName === 'extensions') {
                this.updateRecommended();
            }
        });
        await this.preferences.ready;
        try {
            await this.updateRecommended();
        } catch (e) {
            this.logger.error(e);
        }
    }

    protected resetSearchCancellationTokenSource(): CancellationTokenSource {
        this.searchCancellationTokenSource.cancel();
        return this.searchCancellationTokenSource = new CancellationTokenSource();
    }

    protected setExtension(id: string, version?: string): VSXExtension {
        let extension = this.extensions.get(id);
        if (!extension) {
            extension = this.extensionFactory({ id, version, model: this });
            this.extensions.set(id, extension);
        }
        return extension;
    }

    protected doChange<T>(task: () => Promise<T>): Promise<T>;
    protected doChange<T>(task: () => Promise<T>, token: CancellationToken): Promise<T | undefined>;
    protected doChange<T>(task: () => Promise<T>, token: CancellationToken = CancellationToken.None): Promise<T | undefined> {
        return this.progressService.withProgress('', 'extensions', async () => {
            if (token && token.isCancellationRequested) {
                return;
            }
            const result = await task();
            if (token && token.isCancellationRequested) {
                return;
            }
            this.onDidChangeEmitter.fire();
            return result;
        });
    }

    protected doUpdateSearchResult(param: VSXSearchOptions, token: CancellationToken): Promise<void> {
        return this.doChange(async () => {
            this._searchResult = new Set<string>();
            if (!param.query) {
                return;
            }
            const filter = await this.vsxApiFilter();
            try {
                const result = await this.vsxRegistryService.search(param);

                if (token.isCancellationRequested) {
                    return;
                }
                for (const data of result.extensions) {
                    const id = data.namespace.toLowerCase() + '.' + data.name.toLowerCase();
                    const allVersions = filter.getLatestCompatibleVersion(data);
                    if (!allVersions) {
                        continue;
                    }
                    if (this.preferences.get('extensions.onlyShowVerifiedExtensions')) {
                        this.fetchVerifiedStatus(id, allVersions).then(verified => {
                            this.doChange(() => {
                                this.addExtensions(data, id, allVersions, !!verified);
                                return Promise.resolve();
                            });
                        });
                    } else {
                        this.addExtensions(data, id, allVersions);
                        this.fetchVerifiedStatus(id, allVersions).then(verified => {
                            this.doChange(() => {
                                let extension = this.getExtension(id);
                                extension = this.setExtension(id);
                                extension.update(Object.assign({
                                    verified: verified
                                }));
                                return Promise.resolve();
                            });
                        });
                    }
                }
            } catch (error) {
                this._searchError = error?.message || String(error);
            }

        }, token);
    }

    protected async fetchVerifiedStatus(id: string, allVersions: VSXAllVersions): Promise<boolean | undefined> {
        try {
            const res = await this.vsxRegistryService.query({ extensionId: id, extensionVersion: allVersions.version, includeAllVersions: true });
            const extension = res.extensions?.[0];
            let verified = extension?.verified;
            if (!verified && extension?.publishedBy.loginName === 'open-vsx') {
                verified = true;
            }
            return verified;
        } catch (error) {
            this.logger.error(error);
            return false;
        }
    }

    protected addExtensions(data: VSXSearchEntry, id: string, allVersions: VSXAllVersions, verified?: boolean): void {
        if (!this.preferences.get('extensions.onlyShowVerifiedExtensions') || verified) {
            const extension = this.setExtension(id);
            extension.update(Object.assign(data, {
                publisher: data.namespace,
                downloadUrl: data.files.download,
                iconUrl: data.files.icon,
                readmeUrl: data.files.readme,
                licenseUrl: data.files.license,
                version: allVersions.version,
                verified: verified
            }));
            this._searchResult.add(id);
        }
    }

    protected async updateInstalled(): Promise<void> {
        const [deployed, uninstalled, disabled, currInstalled] = await Promise.all([
            this.pluginServer.getDeployedPluginIds(),
            this.pluginServer.getUninstalledPluginIds(),
            this.pluginServer.getDisabledPluginIds(),
            this.pluginServer.getInstalledPluginIds()
        ]);

        this.uninstalled = new Set();
        uninstalled.forEach(id => this.uninstalled.add(id));
        this.disabled = new Set(disabled);
        this.deployed = new Set();
        deployed.forEach(id => this.deployed.add(id));

        const prevInstalled = this._versionedInstalled;
        const installedVersioned = new Set<PluginIdentifiers.VersionedId>();
        return this.doChange(async () => {
            // Read the metadata of plugins the frontend has not synced yet from the backend, so that skipping the
            // registry lookup for locally known plugins does not depend on the timing of the frontend plugin sync.
            const missingIds = currInstalled.filter(id => !this.pluginSupport.getPlugin(PluginIdentifiers.unversionedFromVersioned(id)));
            const missing = new Map<PluginIdentifiers.VersionedId, DeployedPlugin>();
            try {
                for (const plugin of await this.pluginServer.getDeployedPlugins(missingIds)) {
                    missing.set(PluginIdentifiers.componentsToVersionedId(plugin.metadata.model), plugin);
                }
            } catch (e) {
                this.logger.error('Failed to read the metadata of the deployed plugins:', e);
            }
            const refreshing = [];
            for (const versionedId of currInstalled) {
                installedVersioned.add(versionedId);
                const idAndVersion = PluginIdentifiers.idAndVersionFromVersionedId(versionedId);
                if (idAndVersion) {
                    this._versionedInstalled.delete(versionedId);
                    this.setExtension(idAndVersion.id, idAndVersion.version);
                    const plugin = missing.get(versionedId);
                    if (!plugin || !this.isLoadedByFrontend(plugin)) {
                        refreshing.push(this.refresh(idAndVersion.id, idAndVersion.version));
                    }
                }
            }
            for (const id of this._versionedInstalled) {
                const extension = this.getExtension(id);
                if (!extension) { continue; }
                refreshing.push(this.refresh(id, extension.version));
            }
            await Promise.all(refreshing);
            const installed = new Set([...prevInstalled, ...currInstalled]);
            const installedSorted = Array.from(installed).sort((a, b) => this.compareExtensions(a, b));
            this._versionedInstalled = new Set(installedSorted);
            this._unversionedInstalled = new Set(installedSorted.map(PluginIdentifiers.toUnversioned));

            for (const id of installedVersioned) {
                const unversionedId = PluginIdentifiers.unversionedFromVersioned(id);
                const plugin = this.pluginSupport.getPlugin(unversionedId) ?? missing.get(id);
                if (plugin) {
                    if (plugin.type === PluginType.System) {
                        this.builtins.add(unversionedId);
                    } else {
                        this.builtins.delete(unversionedId);
                    }
                }
            }
        });
    }

    /**
     * Whether the frontend will load the given deployed plugin and so render it from its local metadata.
     * `updateInstalled` does not query the registries for such plugins. Keep this in line with `HostedPluginSupport.acceptPlugin`.
     */
    protected isLoadedByFrontend(plugin: DeployedPlugin): boolean {
        // The frontend does not load headless or disabled plugins, so they keep their registry data.
        return isConnectionScopedBackendPlugin(plugin) && !this.disabled.has(PluginIdentifiers.componentsToUnversionedId(plugin.metadata.model));
    }

    protected updateRecommended(): Promise<Array<VSXExtension | undefined>> {
        return this.doChange<Array<VSXExtension | undefined>>(async () => {
            await this.workspaceService.roots;
            const recommendedSorted = new Set(this.workspaceRecommendationsService.getRecommendedExtensionIds().sort((a, b) => this.compareExtensions(a, b)));
            this._recommended = recommendedSorted;
            return Promise.all(Array.from(recommendedSorted, plugin => this.refresh(plugin)));
        });
    }

    protected compileReadme(readmeMarkdown: string): string {
        const readmeHtml = markdownit({ html: true }).render(readmeMarkdown);
        return DOMPurify.sanitize(readmeHtml);
    }

    protected async refresh(id: string, version?: string): Promise<VSXExtension | undefined> {
        try {
            let extension = this.getExtension(id);
            if (!this.shouldRefresh(extension)) {
                return extension;
            }
            const targetPlatform = await this.applicationServer.getApplicationPlatform() as VSXTargetPlatform;
            let data: VSXExtensionRaw | undefined;
            if (version === undefined) {
                data = await this.vsxRegistryService.findLatestCompatibleExtension({
                    extensionId: id,
                    includeAllVersions: true,
                    targetPlatform
                });
            } else {
                data = await this.vsxRegistryService.findLatestCompatibleExtension({
                    extensionId: id,
                    extensionVersion: version,
                    includeAllVersions: true,
                    targetPlatform
                });
            }
            if (!data || data.error) {
                return this.onDidFailRefresh(id, data?.error ?? 'No data found');
            }
            if (!data.verified) {
                if (data.publishedBy.loginName === 'open-vsx') {
                    data.verified = true;
                }
            }
            extension = this.setExtension(id);
            extension.update(Object.assign(data, {
                publisher: data.namespace,
                downloadUrl: data.files.download,
                iconUrl: data.files.icon,
                readmeUrl: data.files.readme,
                licenseUrl: data.files.license,
                version: data.version,
                verified: data.verified
            }));
            return extension;
        } catch (e) {
            return this.onDidFailRefresh(id, e);
        }
    }

    /**
     * Determines if the given extension should be refreshed.
     * @param extension the extension to refresh.
     */
    protected shouldRefresh(extension?: VSXExtension): boolean {
        return extension === undefined || extension.plugin === undefined;
    }

    protected onDidFailRefresh(id: string, error: unknown): VSXExtension | undefined {
        const cached = this.getExtension(id);
        if (cached && (cached.deployed || cached.installed)) {
            return cached;
        }
        this.logger.error(`[${id}]: failed to refresh, reason:`, error);
        return undefined;
    }

    /**
     * Compare two extensions based on their display name, and publisher if applicable.
     * @param a the first extension id for comparison.
     * @param b the second extension id for comparison.
     */
    protected compareExtensions(a: string, b: string): number {
        const extensionA = this.getExtension(a);
        const extensionB = this.getExtension(b);
        if (!extensionA || !extensionB) {
            return 0;
        }
        if (extensionA.displayName && extensionB.displayName) {
            return extensionA.displayName.localeCompare(extensionB.displayName);
        }
        if (extensionA.publisher && extensionB.publisher) {
            return extensionA.publisher.localeCompare(extensionB.publisher);
        }
        return 0;
    }

}
