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

import { expect } from 'chai';
import { OVSXApiFilterImpl } from './ovsx-api-filter';
import { OVSXRouterClient } from './ovsx-router-client';
import { OVSXClient, VSXExtensionRaw, VSXQueryOptions, VSXQueryResult, VSXSearchOptions, VSXSearchResult } from './ovsx-types';

class StubClient implements OVSXClient {

    readonly queries: VSXQueryOptions[] = [];

    constructor(protected readonly extensions: VSXExtensionRaw[]) { }

    async search(searchOptions?: VSXSearchOptions): Promise<VSXSearchResult> {
        throw new Error('not implemented');
    }

    async query(queryOptions?: VSXQueryOptions): Promise<VSXQueryResult> {
        this.queries.push({ ...queryOptions });
        const offset = queryOptions?.offset ?? 0;
        const size = queryOptions?.size ?? this.extensions.length;
        return { offset, extensions: this.extensions.slice(offset, offset + size), totalSize: this.extensions.length };
    }
}

function extension(version: string, preRelease: boolean, targetPlatform?: string): VSXExtensionRaw {
    return {
        name: 'ext',
        namespace: 'acme',
        version,
        preRelease,
        targetPlatform,
        engines: { vscode: '*' }
    } as Partial<VSXExtensionRaw> as VSXExtensionRaw;
}

describe('OVSXApiFilterImpl', () => {

    const query: VSXQueryOptions = { extensionId: 'acme.ext' };

    function createFilter(extensions: VSXExtensionRaw[]): { client: StubClient, filter: OVSXApiFilterImpl } {
        const client = new StubClient(extensions);
        return { client, filter: new OVSXApiFilterImpl(client, '1.100.0') };
    }

    it('returns a pre-release by default', async () => {
        const { filter } = createFilter([extension('2.0.0', true), extension('1.5.0', false)]);
        const result = await filter.findLatestCompatibleExtension(query);
        expect(result?.version).to.equal('2.0.0');
    });

    it('skips pre-releases when includePreRelease is false', async () => {
        const { filter } = createFilter([extension('2.0.0', true), extension('1.5.0', false)]);
        const result = await filter.findLatestCompatibleExtension(query, { includePreRelease: false });
        expect(result?.version).to.equal('1.5.0');
    });

    it('skips pre-releases of a built-in namespace extension', async () => {
        const builtin = (version: string, preRelease: boolean): VSXExtensionRaw => ({ ...extension(version, preRelease), namespace: 'vscode' });
        const { filter } = createFilter([builtin('1.100.0', true), builtin('1.99.0', false)]);
        const stable = await filter.findLatestCompatibleExtension({ extensionId: 'vscode.ext' }, { includePreRelease: false });
        expect(stable?.version).to.equal('1.99.0');
        const any = await filter.findLatestCompatibleExtension({ extensionId: 'vscode.ext' });
        expect(any?.version).to.equal('1.100.0');
    });

    it('pages past a first page of pre-releases', async () => {
        const preReleases = [5, 4, 3, 2, 1].map(minor => extension(`2.${minor}.0`, true));
        const { client, filter } = createFilter([...preReleases, extension('1.0.0', false)]);
        const result = await filter.findLatestCompatibleExtension(query, { includePreRelease: false });
        expect(result?.version).to.equal('1.0.0');
        expect(client.queries.length).to.equal(2);
        expect(client.queries[1].offset).to.equal(5);
    });

    it('returns undefined when only pre-releases exist', async () => {
        const { filter } = createFilter([extension('2.0.0', true), extension('1.5.0', true)]);
        const result = await filter.findLatestCompatibleExtension(query, { includePreRelease: false });
        expect(result).to.equal(undefined);
    });

    it('applies the option to the universal lookup too', async () => {
        const { filter } = createFilter([extension('3.0.0', true, 'universal'), extension('1.0.0', false, 'universal')]);
        const result = await filter.findLatestCompatibleExtension(
            { ...query, targetPlatform: 'darwin-arm64' }, { includePreRelease: false });
        expect(result?.version).to.equal('1.0.0');
    });

    describe('paging', () => {

        it('pages through a router client', async () => {
            const preReleases = [5, 4, 3, 2, 1].map(minor => extension(`2.${minor}.0`, true));
            const registry = new StubClient([...preReleases, extension('1.0.0', false)]);
            const router = await OVSXRouterClient.FromConfig({ registries: { only: 'https://only.testdomain/' }, use: 'only' }, () => registry, []);
            const filter = new OVSXApiFilterImpl(router, '1.100.0');
            const result = await filter.findLatestCompatibleExtension(query, { includePreRelease: false });
            expect(result?.version).to.equal('1.0.0');
            expect(registry.queries.length).to.equal(2);
            expect(registry.queries[1].offset).to.equal(5);
        });

        it('advances by the requested page size', async () => {
            const queries: VSXQueryOptions[] = [];
            const client: OVSXClient = {
                search: async () => { throw new Error('not implemented'); },
                query: async queryOptions => {
                    queries.push({ ...queryOptions });
                    // two merged registries: twice the requested size
                    const entries = Array.from({ length: (queryOptions?.size ?? 0) * 2 }, () => extension('2.0.0', true));
                    return { offset: queryOptions?.offset ?? 0, totalSize: 40, extensions: entries };
                }
            };
            const filter = new OVSXApiFilterImpl(client, '1.100.0');
            await filter.findLatestCompatibleExtension(query, { includePreRelease: false });
            expect(queries.slice(0, 3).map(q => q.offset)).to.deep.equal([0, 5, 15]);
        });

        it('advances by the returned count when a registry caps its page size', async () => {
            const all = [...[7, 6, 5, 4, 3, 2, 1].map(minor => extension(`2.${minor}.0`, true)), extension('1.0.0', false)];
            const queries: VSXQueryOptions[] = [];
            const client: OVSXClient = {
                search: async () => { throw new Error('not implemented'); },
                query: async queryOptions => {
                    queries.push({ ...queryOptions });
                    const offset = queryOptions?.offset ?? 0;
                    // the registry never returns more than three entries
                    return { offset, totalSize: all.length, extensions: all.slice(offset, offset + Math.min(queryOptions?.size ?? 3, 3)) };
                }
            };
            const filter = new OVSXApiFilterImpl(client, '1.100.0');
            const result = await filter.findLatestCompatibleExtension(query, { includePreRelease: false });
            expect(result?.version).to.equal('1.0.0');
            expect(queries.map(q => q.offset)).to.deep.equal([0, 3, 6]);
        });

        it('stops when a page is empty although more are announced', async () => {
            const queries: VSXQueryOptions[] = [];
            const client: OVSXClient = {
                search: async () => { throw new Error('not implemented'); },
                query: async queryOptions => {
                    queries.push({ ...queryOptions });
                    return { offset: queryOptions?.offset ?? 0, totalSize: 100, extensions: [] };
                }
            };
            const filter = new OVSXApiFilterImpl(client, '1.100.0');
            const result = await filter.findLatestCompatibleExtension(query);
            expect(result).to.equal(undefined);
            expect(queries.map(q => q.offset)).to.deep.equal([0]);
        });
    });

    describe('newerThan', () => {

        it('returns a version that is newer', async () => {
            const { filter } = createFilter([extension('2.0.0', false), extension('1.0.0', false)]);
            const result = await filter.findLatestCompatibleExtension(query, { newerThan: '1.0.0' });
            expect(result?.version).to.equal('2.0.0');
        });

        it('returns undefined when the latest compatible version is not newer', async () => {
            const { filter } = createFilter([extension('2.0.0', false), extension('1.0.0', false)]);
            expect(await filter.findLatestCompatibleExtension(query, { newerThan: '2.0.0' })).to.equal(undefined);
            expect(await filter.findLatestCompatibleExtension(query, { newerThan: '3.0.0' })).to.equal(undefined);
        });

        it('stops paging once it reaches a version that is not newer', async () => {
            const preReleases = Array.from({ length: 40 }, (_, index) => extension(`2.${40 - index}.0`, true));
            const { client, filter } = createFilter(preReleases);
            const result = await filter.findLatestCompatibleExtension(query, { includePreRelease: false, newerThan: '2.38.0' });
            expect(result).to.equal(undefined);
            // 2.40.0 - 2.36.0 are on the first page, which already contains 2.38.0
            expect(client.queries.map(q => q.offset)).to.deep.equal([0]);
        });

        it('keeps paging while all versions are newer', async () => {
            const preReleases = Array.from({ length: 12 }, (_, index) => extension(`2.${12 - index}.0`, true));
            const { client, filter } = createFilter([...preReleases, extension('1.5.0', false)]);
            const result = await filter.findLatestCompatibleExtension(query, { includePreRelease: false, newerThan: '1.0.0' });
            expect(result?.version).to.equal('1.5.0');
            expect(client.queries.map(q => q.offset)).to.deep.equal([0, 5]);
        });

        it('ignores a bound that is not a valid version', async () => {
            const { filter } = createFilter([extension('2.0.0', false)]);
            const result = await filter.findLatestCompatibleExtension(query, { newerThan: 'not-a-version' });
            expect(result?.version).to.equal('2.0.0');
        });
    });
});
