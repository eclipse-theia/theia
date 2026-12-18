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

/* eslint-disable no-null/no-null */

import { OVSXRouterClient } from './ovsx-router-client';
import { testClientProvider, registries, filterFactories } from './test/ovsx-router-client.spec-data';
import { ExtensionLike, OVSXClient, VSXExtensionRaw, VSXQueryOptions, VSXQueryResult, VSXSearchResult } from './ovsx-types';
import assert = require('assert');

describe('OVSXRouterClient', async () => {

    const router = await OVSXRouterClient.FromConfig(
        {
            registries,
            use: ['internal', 'public', 'third'],
            rules: [{
                ifRequestContains: /\btestFullStop\b/.source,
                use: null,
            },
            {
                ifRequestContains: /\bsecret\b/.source,
                use: 'internal'
            },
            {
                ifExtensionIdMatches: /^some\./.source,
                use: 'internal'
            }]
        },
        testClientProvider,
        filterFactories,
    );

    it('test query agglomeration', async () => {
        const result = await router.query({ namespaceName: 'other' });
        assert.deepStrictEqual(result.extensions.map(ExtensionLike.id), [
            // note the order: plugins from "internal" first then from "public"
            'other.d',
            'other.e'
        ]);
    });

    it('test query request filtering', async () => {
        const result = await router.query({ namespaceName: 'secret' });
        assert.deepStrictEqual(result.extensions.map(ExtensionLike.id), [
            // 'secret.w' from 'public' shouldn't be returned
            'secret.x',
            'secret.y',
            'secret.z'
        ]);
    });

    it('test query result filtering', async () => {
        const result = await router.query({ namespaceName: 'some' });
        assert.deepStrictEqual(result.extensions.map(ExtensionLike.idWithVersion), [
            // no entry for the `some` namespace should be returned from the `public` registry
            'some.a@1.0.0'
        ]);
    });

    it('test query full stop', async () => {
        const result = await router.query({ extensionId: 'testFullStop.c' });
        assert.deepStrictEqual(result.extensions.length, 0);
    });

    it('test search agglomeration', async () => {
        const result = await router.search({ query: 'other.' });
        assert.deepStrictEqual(result.extensions.map(ExtensionLike.id), [
            // note the order: plugins from "internal" first then from "public"
            'other.d',
            'other.e'
        ]);
    });

    it('test search request filtering', async () => {
        const result = await router.search({ query: 'secret.' });
        assert.deepStrictEqual(result.extensions.map(ExtensionLike.id), [
            // 'secret.w' from 'public' shouldn't be returned
            'secret.x',
            'secret.y',
            'secret.z'
        ]);
    });

    it('test search result filtering', async () => {
        const result = await router.search({ query: 'some.' });
        assert.deepStrictEqual(result.extensions.map(ExtensionLike.idWithVersion), [
            // no entry for the `some` namespace should be returned from the `public` registry
            'some.a@1.0.0'
        ]);
    });

    it('test search full stop', async () => {
        const result = await router.search({ query: 'testFullStop.c' });
        assert.deepStrictEqual(result.extensions.length, 0);
    });

    it('test config with unknown conditions', async () => {
        const clientPromise = OVSXRouterClient.FromConfig(
            {
                use: 'not relevant',
                rules: [{
                    ifRequestContains: /.*/.source,
                    unknownCondition: /should cause an error to be thrown/.source,
                    use: ['internal', 'public']
                }]
            },
            testClientProvider,
            filterFactories
        );
        assert.rejects(clientPromise, /^Error: unknown conditions:/);
    });

    describe('query paging', () => {

        const pagedExtensions = Array.from({ length: 12 }, (_, i) => ({ name: 'ext', namespace: 'acme', version: `1.0.${i}` }) as VSXExtensionRaw);

        class PagedClient implements OVSXClient {
            async search(): Promise<VSXSearchResult> {
                throw new Error('not implemented');
            }
            async query(queryOptions?: VSXQueryOptions): Promise<VSXQueryResult> {
                const offset = queryOptions?.offset ?? 0;
                const size = queryOptions?.size ?? pagedExtensions.length;
                return { offset, totalSize: pagedExtensions.length, extensions: pagedExtensions.slice(offset, offset + size) };
            }
        }

        const pagedRouter = OVSXRouterClient.FromConfig(
            { registries: { paged: 'https://paged.testdomain/' }, use: 'paged', rules: [{ ifRequestContains: /\bnothing\b/.source, use: null }] },
            () => new PagedClient(),
            filterFactories
        );

        it('query reports the largest totalSize of the queried registries', async () => {
            const result = await (await pagedRouter).query({ extensionId: 'acme.ext', size: 5 });
            assert.strictEqual(result.extensions.length, 5);
            assert.strictEqual(result.totalSize, 12);
        });

        it('query reports the smallest offset of the queried registries', async () => {
            const result = await (await pagedRouter).query({ extensionId: 'acme.ext', offset: 5, size: 5 });
            assert.strictEqual(result.offset, 5);
        });

        it('query merges totalSize and offset across two registries', async () => {
            const page = (name: string, total: number): VSXQueryResult => ({
                offset: 5,
                totalSize: total,
                extensions: [{ name, namespace: 'acme', version: '1.0.0' } as VSXExtensionRaw]
            });
            const clients: Record<string, OVSXClient> = {
                'https://one.testdomain/': { search: async () => { throw new Error('not implemented'); }, query: async () => page('one', 12) },
                'https://two.testdomain/': { search: async () => { throw new Error('not implemented'); }, query: async () => page('two', 30) }
            };
            const twoRouter = await OVSXRouterClient.FromConfig(
                { registries: { one: 'https://one.testdomain/', two: 'https://two.testdomain/' }, use: ['one', 'two'] },
                url => clients[url],
                filterFactories
            );
            const result = await twoRouter.query({ extensionId: 'acme.ext', offset: 5, size: 5 });
            assert.strictEqual(result.totalSize, 30);
            assert.strictEqual(result.offset, 5);
            assert.deepStrictEqual(result.extensions.map(e => e.name), ['one', 'two']);
        });

        it('query reports totalSize 0 and offset 0 when no registry is used', async () => {
            const result = await (await pagedRouter).query({ extensionId: 'acme.ext', namespaceName: 'nothing' });
            assert.strictEqual(result.totalSize, 0);
            assert.strictEqual(result.offset, 0);
            assert.strictEqual(result.extensions.length, 0);
        });
    });
});
