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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();

import { ColorRegistry } from '@theia/core/lib/browser/color-registry';
import { Decoration, DecorationsProvider, DecorationsService, DecorationsServiceImpl } from '@theia/core/lib/browser/decorations-service';
import { CompositeTreeNode, Tree } from '@theia/core/lib/browser/tree';
import { CancellationToken, Disposable, Emitter, Event } from '@theia/core/lib/common';
import URI from '@theia/core/lib/common/uri';
import { Container } from '@theia/core/shared/inversify';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { FileTreeDecoratorAdapter } from './file-tree-decorator-adapter.js';

disableJSDOM();

class TestDecorationsProvider implements DecorationsProvider {

    protected readonly onDidChangeEmitter = new Emitter<URI[] | undefined>();
    readonly decorations = new Map<string, Decoration>();
    readonly queried: string[] = [];
    readonly failOnce = new Set<string>();

    get onDidChange(): Event<URI[] | undefined> {
        return this.onDidChangeEmitter.event;
    }

    fireDidChange(uris?: URI[]): void {
        this.onDidChangeEmitter.fire(uris);
    }

    provideDecorations(uri: URI, token: CancellationToken): Promise<Decoration | undefined> {
        const key = uri.toString();
        this.queried.push(key);
        if (this.failOnce.delete(key)) {
            return Promise.reject(new Error('Decoration request failed'));
        }
        return Promise.resolve(this.decorations.get(key));
    }
}

function createTree(uris: string[]): Tree {
    const root = {
        id: 'root',
        name: 'root',
        parent: undefined,
        children: []
    } as unknown as CompositeTreeNode;
    const children = uris.map(uri => ({
        id: uri,
        name: new URI(uri).path.base,
        parent: root,
        fileStat: { resource: new URI(uri) }
    }));
    children.forEach((child, index) => Object.assign(child, { nextSibling: children[index + 1] }));
    Object.assign(root, { children });
    return { root } as unknown as Tree;
}

/** Records the resources queried from the decorations service from now on. */
function recordServiceQueries(service: DecorationsService): string[] {
    const queried: string[] = [];
    const getDecoration = service.getDecoration.bind(service);
    service.getDecoration = (uri, includeChildren) => {
        queried.push(uri.toString());
        return getDecoration(uri, includeChildren);
    };
    return queried;
}

function createAdapter(service: DecorationsService): FileTreeDecoratorAdapter {
    const container = new Container();
    container.bind(DecorationsService).toConstantValue(service);
    container.bind(ColorRegistry).toSelf().inSingletonScope();
    container.bind(FileTreeDecoratorAdapter).toSelf().inSingletonScope();
    return container.get(FileTreeDecoratorAdapter);
}

describe('FileTreeDecoratorAdapter', () => {

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    const fileUris = ['file:///project/f1.ts', 'file:///project/f2.ts', 'file:///project/f3.ts'];

    let service: DecorationsServiceImpl;
    let provider: TestDecorationsProvider;
    let adapter: FileTreeDecoratorAdapter;
    let tree: Tree;
    let clock: sinon.SinonFakeTimers;

    const elapse = () => clock.tickAsync(20);

    beforeEach(async () => {
        clock = sinon.useFakeTimers();
        service = new DecorationsServiceImpl();
        provider = new TestDecorationsProvider();
        service.registerDecorationsProvider(provider);

        adapter = createAdapter(service);

        // registering a provider announces an unspecified change; let it settle
        await elapse();

        tree = createTree(fileUris);
    });

    afterEach(() => {
        service.dispose();
        clock.restore();
    });

    it('fetches decorations on demand for resources never mentioned in a change event', async () => {
        for (const uri of fileUris) {
            provider.decorations.set(uri, { letter: 'U', bubble: true });
        }

        // simulates a render: nothing decorated yet, but fetches are triggered
        expect(await adapter.decorations(tree)).to.have.lengthOf(0);
        await elapse();

        const decorations = await adapter.decorations(tree);
        for (const uri of fileUris) {
            expect(decorations.has(uri), uri).to.equal(true);
        }
    });

    it('does not re-query the provider for undecorated resources on repeated renders', async () => {
        await adapter.decorations(tree);
        await elapse();
        const queriesAfterFirstRender = provider.queried.length;

        await adapter.decorations(tree);
        await adapter.decorations(tree);
        await elapse();

        expect(provider.queried.length).to.equal(queriesAfterFirstRender);
    });

    it('does not query the decorations service for undecorated resources on repeated renders', async () => {
        const queried = recordServiceQueries(service);
        await adapter.decorations(tree);
        await elapse();
        const queriesAfterFirstRender = queried.length;

        await adapter.decorations(tree);
        await adapter.decorations(tree);

        expect(queried.length).to.equal(queriesAfterFirstRender);
    });

    it('does not re-query undecorated resources on a selective change event', async () => {
        const [decorated] = fileUris;
        provider.decorations.set(decorated, { letter: 'M' });
        await adapter.decorations(tree);
        await elapse();
        await adapter.decorations(tree);

        const queried = recordServiceQueries(service);
        provider.decorations.set(decorated, { letter: 'D' });
        provider.fireDidChange([new URI(decorated)]);
        await elapse();
        // the event enumerates what changed, so only that resource is re-queried ...
        expect(queried).to.deep.equal([decorated]);

        // ... and the render it triggers serves the other resources from the memo
        await adapter.decorations(tree);
        expect(queried).to.deep.equal([decorated]);

        queried.length = 0;
        provider.decorations.delete(decorated);
        provider.fireDidChange([new URI(decorated)]);
        await elapse();
        expect((await adapter.decorations(tree)).has(decorated)).to.equal(false);
        expect(queried).to.deep.equal([decorated]);
    });

    it('treats a plain Map from an older decoration service as an unspecified change', async () => {
        const emitter = new Emitter<Map<string, Decoration>>();
        let decorations: Decoration[] = [];
        const legacyAdapter = createAdapter({
            onDidChangeDecorations: emitter.event,
            registerDecorationsProvider: () => Disposable.NULL,
            getDecoration: () => decorations
        });
        expect(await legacyAdapter.decorations(tree)).to.have.lengthOf(0);

        decorations = [{ letter: 'A' }];
        emitter.fire(new Map());
        expect(await legacyAdapter.decorations(tree)).to.have.lengthOf(fileUris.length);
        emitter.dispose();
    });

    it('retries failed lookups on the next change without re-querying other cached misses', async () => {
        const [failed, changed] = fileUris;
        const invalidated = sinon.spy();
        adapter.onDidChangeDecorations(invalidated);
        provider.failOnce.add(failed);
        provider.decorations.set(failed, { letter: 'A' });
        await adapter.decorations(tree);
        await elapse();
        expect(invalidated.called).to.equal(false);
        expect(await adapter.decorations(tree)).to.have.lengthOf(0);

        const queried = recordServiceQueries(service);
        provider.decorations.set(changed, { letter: 'M' });
        provider.fireDidChange([new URI(changed)]);
        await elapse();
        await adapter.decorations(tree);
        expect(queried).to.deep.equal([changed, failed]);
        await elapse();
        expect((await adapter.decorations(tree)).has(failed)).to.equal(true);
    });

    it('does not memoize a lookup that throws synchronously', async () => {
        const [failed, changed] = fileUris;
        const provide = provider.provideDecorations.bind(provider);
        const request = sinon.stub(provider, 'provideDecorations').callsFake(provide);
        request.onFirstCall().throws(new Error('Decoration request failed'));
        expect(() => adapter.decorations(tree)).to.throw('Decoration request failed');

        provider.decorations.set(failed, { letter: 'A' });
        provider.decorations.set(changed, { letter: 'M' });
        provider.fireDidChange([new URI(changed)]);
        await elapse();
        await adapter.decorations(tree);
        await elapse();
        expect((await adapter.decorations(tree)).has(failed)).to.equal(true);
    });

    it('shows a bubbled badge for an unloaded child updated during provider registration', async () => {
        const folder = 'file:///project/folder';
        const child = new URI(`${folder}/child.ts`);
        const collapsedTree = createTree([folder]);
        expect(await adapter.decorations(collapsedTree)).to.have.lengthOf(0);
        await elapse();

        provider.decorations.set(child.toString(), { letter: 'M', bubble: true });
        provider.fireDidChange([child]);
        service.registerDecorationsProvider(new TestDecorationsProvider());
        await elapse();

        expect((await adapter.decorations(collapsedTree)).get(folder)?.tailDecorations?.[0]).to.deep.include({ icon: 'circle' });
    });

    it('re-queries undecorated resources on a flush event', async () => {
        await adapter.decorations(tree);
        await elapse();
        await adapter.decorations(tree);

        const queried = recordServiceQueries(service);
        provider.fireDidChange(undefined);
        await elapse();

        // a flush does not enumerate what changed, so the memo of undecorated
        // resources is dropped and the next render queries all of them again
        await adapter.decorations(tree);
        expect(queried).to.have.members(fileUris);
    });

    it('re-queries undecorated resources when a provider is registered', async () => {
        await adapter.decorations(tree);
        await elapse();
        await adapter.decorations(tree);

        const queried = recordServiceQueries(service);
        const late = new TestDecorationsProvider();
        late.decorations.set(fileUris[0], { letter: 'L' });
        const registration = service.registerDecorationsProvider(late);
        await elapse();

        // the registration flushes, so the memo of undecorated resources is dropped ...
        await adapter.decorations(tree);
        expect(queried).to.have.members(fileUris);

        // ... and the decoration of the new provider becomes visible
        await elapse();
        const decorations = await adapter.decorations(tree);
        expect(decorations.has(fileUris[0])).to.equal(true);

        registration.dispose();
        await elapse();
        expect((await adapter.decorations(tree)).has(fileUris[0])).to.equal(false);
    });

    it('recovers decorations of resources cached as undecorated after a flush event', async () => {
        // resources are queried before the provider has any data, e.g. before
        // the initial git status is computed
        await adapter.decorations(tree);
        await elapse();
        expect(await adapter.decorations(tree)).to.have.lengthOf(0);

        // data becomes available, but the change event exceeds the plugin-ext
        // event cap and arrives as a flush (see #17507)
        for (const uri of fileUris) {
            provider.decorations.set(uri, { letter: 'M' });
        }
        let treeInvalidated = false;
        adapter.onDidChangeDecorations(() => {
            treeInvalidated = true;
        });
        provider.fireDidChange(undefined);
        await elapse();
        expect(treeInvalidated, 'flush must invalidate the tree decorations').to.equal(true);

        // the invalidation makes the tree render, which re-fetches on demand ...
        await adapter.decorations(tree);
        await elapse();

        // ... and the next render shows every decoration
        const decorations = await adapter.decorations(tree);
        for (const uri of fileUris) {
            expect(decorations.get(uri)?.tailDecorations?.some(tail => 'data' in tail && tail.data === 'M'), uri).to.equal(true);
        }
    });

});
