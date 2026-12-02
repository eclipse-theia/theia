// *****************************************************************************
// Copyright (C) 2023 Ericsson and others.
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
import { OVSXClient, VSXAllVersions, VSXBuiltinNamespaces, VSXExtensionRaw, VSXQueryOptions, VSXSearchEntry } from './ovsx-types';

export const OVSXApiFilterProvider = Symbol('OVSXApiFilterProvider');

export type OVSXApiFilterProvider = () => Promise<OVSXApiFilter>;

/**
 * Options refining which extension versions are considered by an {@link OVSXApiFilter}.
 */
export interface OVSXFindOptions {
    /** Whether pre-release versions may be returned. Defaults to `true`. */
    includePreRelease?: boolean;
    /**
     * Only a version newer than this one is of interest. An equal or older version is not returned,
     * and paging stops as soon as such a version is reached, since versions are listed newest first.
     */
    newerThan?: string;
}

export const OVSXApiFilter = Symbol('OVSXApiFilter');
/**
 * Filter various data types based on a pre-defined supported VS Code API version.
 */
export interface OVSXApiFilter {
    supportedApiVersion: string;
    findLatestCompatibleExtension(query: VSXQueryOptions, options?: OVSXFindOptions): Promise<VSXExtensionRaw | undefined>;
    /**
     * Get the latest compatible extension version:
     * - A builtin extension is fetched based on the extension version which matches the API.
     * - An extension satisfies compatibility if its `engines.vscode` version is supported.
     *
     * @param extensions the versions of an extension, newest first.
     * @param options refines which versions are considered.
     * @returns the data for the latest compatible extension version if available, else `undefined`.
     */
    getLatestCompatibleExtension(extensions: VSXExtensionRaw[], options?: OVSXFindOptions): VSXExtensionRaw | undefined;
    getLatestCompatibleVersion(searchEntry: VSXSearchEntry): VSXAllVersions | undefined;
}

export class OVSXApiFilterImpl implements OVSXApiFilter {

    constructor(
        public client: OVSXClient,
        public supportedApiVersion: string
    ) { }

    async findLatestCompatibleExtension(query: VSXQueryOptions, options?: OVSXFindOptions): Promise<VSXExtensionRaw | undefined> {
        const targetPlatform = query.targetPlatform;
        if (!targetPlatform) {
            return this.queryLatestCompatibleExtension(query, options);
        }
        const latestWithTargetPlatform = await this.queryLatestCompatibleExtension(query, options);
        let latestUniversal: VSXExtensionRaw | undefined;
        if (targetPlatform !== 'universal' && targetPlatform !== 'web') {
            // Additionally query the universal version, as there might be a newer one available
            latestUniversal = await this.queryLatestCompatibleExtension({ ...query, targetPlatform: 'universal' }, options);
        }
        if (latestWithTargetPlatform && latestUniversal) {
            // Prefer the version with the target platform if it's greater or equal to the universal version
            return this.versionGreaterThanOrEqualTo(latestWithTargetPlatform.version, latestUniversal.version) ? latestWithTargetPlatform : latestUniversal;
        }
        return latestWithTargetPlatform ?? latestUniversal;
    }

    protected async queryLatestCompatibleExtension(query: VSXQueryOptions, options?: OVSXFindOptions): Promise<VSXExtensionRaw | undefined> {
        let offset = 0;
        let size = 5;
        let loop = true;
        while (loop) {
            const queryOptions: VSXQueryOptions = {
                ...query,
                offset,
                size // there is a great chance that the newest version will work
            };
            const results = await this.client.query(queryOptions);
            const compatibleExtension = this.getLatestCompatibleExtension(results.extensions, options);
            if (compatibleExtension) {
                return this.isNewerThan(compatibleExtension.version, options?.newerThan) ? compatibleExtension : undefined;
            }
            if (results.extensions.some(extension => !this.isNewerThan(extension.version, options?.newerThan))) {
                // the remaining versions are older still
                return undefined;
            }
            // Advance by the entries of this page, but by no more than the requested size: a router client merges
            // several registries into up to `registries x size` entries, while a registry may cap its page size
            offset += Math.min(results.extensions.length, size);
            // Continue querying if there are more extensions available
            loop = results.extensions.length > 0 && results.totalSize > offset;
            // Adjust the size to fetch more extensions next time
            size = Math.min(size * 2, 100);
        }
        return undefined;
    }

    getLatestCompatibleExtension(extensions: VSXExtensionRaw[], options?: OVSXFindOptions): VSXExtensionRaw | undefined {
        if (extensions.length === 0) {
            return;
        }
        const includePreRelease = options?.includePreRelease !== false;
        const candidates = includePreRelease ? extensions : extensions.filter(extension => !extension.preRelease);
        if (this.isBuiltinNamespace(extensions[0].namespace.toLowerCase())) {
            return candidates.find(extension => this.versionGreaterThanOrEqualTo(this.supportedApiVersion, extension.version));
        } else {
            return candidates.find(extension => this.supportedVscodeApiSatisfies(extension.engines?.vscode ?? '*'));
        }
    }

    getLatestCompatibleVersion(searchEntry: VSXSearchEntry): VSXAllVersions | undefined {
        function getLatestCompatibleVersion(predicate: (allVersions: VSXAllVersions) => boolean): VSXAllVersions | undefined {
            if (searchEntry.allVersions) {
                return searchEntry.allVersions.find(predicate);
            }
            // If the allVersions field is missing then try to use the
            // searchEntry as VSXAllVersions and check if it's compatible:
            if (predicate(searchEntry)) {
                return searchEntry;
            }
        }
        if (this.isBuiltinNamespace(searchEntry.namespace)) {
            return getLatestCompatibleVersion(allVersions => this.versionGreaterThanOrEqualTo(this.supportedApiVersion, allVersions.version));
        } else {
            return getLatestCompatibleVersion(allVersions => this.supportedVscodeApiSatisfies(allVersions.engines?.vscode ?? '*'));
        }
    }

    protected isBuiltinNamespace(namespace: string): boolean {
        return VSXBuiltinNamespaces.is(namespace);
    }

    /**
     * @returns `a >= b`
     */
    protected versionGreaterThanOrEqualTo(a: string, b: string): boolean {
        const versionA = semver.clean(a);
        const versionB = semver.clean(b);
        if (!versionA || !versionB) {
            return false;
        }
        return semver.gte(versionA, versionB);
    }

    /**
     * @returns whether `version` is newer than `bound`. Without a bound, or when either of them is not a valid version, `true`.
     */
    protected isNewerThan(version: string, bound: string | undefined): boolean {
        if (bound === undefined) {
            return true;
        }
        const cleanVersion = semver.clean(version);
        const cleanBound = semver.clean(bound);
        if (!cleanVersion || !cleanBound) {
            return true;
        }
        return semver.gt(cleanVersion, cleanBound);
    }

    protected supportedVscodeApiSatisfies(vscodeApiRange: string): boolean {
        return semver.satisfies(this.supportedApiVersion, vscodeApiRange);
    }
}
