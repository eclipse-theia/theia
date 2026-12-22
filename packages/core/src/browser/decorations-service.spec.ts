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
import * as sinon from 'sinon';
import { CancellationToken, Emitter, Event } from '../common/index.js';
import URI from '../common/uri.js';
import { Decoration, DecorationsChangeEvent, DecorationsProvider, DecorationsServiceImpl } from './decorations-service.js';

class TestDecorationsProvider implements DecorationsProvider {

    protected readonly onDidChangeEmitter = new Emitter<URI[] | undefined>();
    readonly decorations = new Map<string, Decoration>();
    readonly queried: string[] = [];
    asynchronous = true;

    get onDidChange(): Event<URI[] | undefined> {
        return this.onDidChangeEmitter.event;
    }

    fireDidChange(uris?: URI[]): void {
        this.onDidChangeEmitter.fire(uris);
    }

    provideDecorations(uri: URI, token: CancellationToken): Decoration | Promise<Decoration | undefined> | undefined {
        this.queried.push(uri.toString());
        const decoration = this.decorations.get(uri.toString());
        return this.asynchronous ? Promise.resolve(decoration) : decoration;
    }
}

describe('DecorationsServiceImpl', () => {

    const uriA = new URI('file:///project/a.ts');
    const uriB = new URI('file:///project/b.ts');

    let service: DecorationsServiceImpl;
    let provider: TestDecorationsProvider;
    let events: DecorationsChangeEvent[];
    let clock: sinon.SinonFakeTimers;

    // With fake timers, the service's debounced event fires before the test's wait ends,
    // even when a slow runner stalls between scheduling the two.
    const elapse = async (ms: number): Promise<void> => {
        await clock.tickAsync(ms);
    };

    beforeEach(async () => {
        clock = sinon.useFakeTimers();
        service = new DecorationsServiceImpl();
        provider = new TestDecorationsProvider();
        service.registerDecorationsProvider(provider);
        // registering a provider announces an unspecified change; subscribe once it settled
        await elapse(20);
        events = [];
        service.onDidChangeDecorations(event => events.push(event));
    });

    afterEach(() => {
        service.dispose();
        clock.restore();
    });

    it('resolves decorations of synchronous providers on first query', () => {
        provider.asynchronous = false;
        provider.decorations.set(uriA.toString(), { letter: 'M' });
        const result = service.getDecoration(uriA, false);
        expect(result).to.have.lengthOf(1);
        expect(result[0].letter).to.equal('M');
    });

    it('caches "no decoration" results and does not query the provider again', async () => {
        expect(service.getDecoration(uriA, false)).to.have.lengthOf(0);
        await elapse(20);
        expect(provider.queried).to.have.lengthOf(1);

        expect(service.getDecoration(uriA, false)).to.have.lengthOf(0);
        await elapse(20);
        expect(provider.queried).to.have.lengthOf(1);
    });

    it('does not fire an event when an unknown resource resolves to no decoration', async () => {
        service.getDecoration(uriA, false);
        await elapse(20);
        expect(events).to.have.lengthOf(0);
    });

    it('fires a single batched event for resolutions of the same tick', async () => {
        provider.decorations.set(uriA.toString(), { letter: 'A' });
        provider.decorations.set(uriB.toString(), { letter: 'B' });

        service.getDecoration(uriA, false);
        service.getDecoration(uriB, false);
        await elapse(20);

        expect(events).to.have.lengthOf(1);
        expect(events[0].get(uriA.toString())?.letter).to.equal('A');
        expect(events[0].get(uriB.toString())?.letter).to.equal('B');

        const cached = service.getDecoration(uriA, false);
        expect(cached).to.have.lengthOf(1);
        expect(cached[0].letter).to.equal('A');
    });

    it('re-fetches a resource when the provider signals a change for it', async () => {
        provider.decorations.set(uriA.toString(), { letter: 'A' });
        service.getDecoration(uriA, false);
        await elapse(20);
        events.length = 0;
        const queriesAfterWarmUp = provider.queried.length;

        provider.decorations.set(uriA.toString(), { letter: 'D' });
        provider.fireDidChange([uriA]);
        await elapse(20);

        expect(provider.queried.length).to.be.greaterThan(queriesAfterWarmUp);
        expect(events).to.have.lengthOf(1);
        expect(events[0].get(uriA.toString())?.letter).to.equal('D');
        expect(service.getDecoration(uriA, false)[0].letter).to.equal('D');
    });

    it('fires an event when a decoration is removed', async () => {
        provider.decorations.set(uriA.toString(), { letter: 'A' });
        service.getDecoration(uriA, false);
        await elapse(20);
        events.length = 0;

        provider.decorations.delete(uriA.toString());
        provider.fireDidChange([uriA]);
        await elapse(20);

        expect(events).to.have.lengthOf(1);
        expect(events[0].has(uriA.toString())).to.equal(false);
        expect(service.getDecoration(uriA, false)).to.have.lengthOf(0);
    });

    it('announces a removal that settles synchronously after a cancelled in-flight request', async () => {
        provider.decorations.set(uriA.toString(), { letter: 'A' });
        service.getDecoration(uriA, false);
        await elapse(20);
        events.length = 0;

        // an async re-fetch is superseded by a synchronous one that removes the decoration
        provider.fireDidChange([uriA]);
        provider.asynchronous = false;
        provider.decorations.delete(uriA.toString());
        provider.fireDidChange([uriA]);
        await elapse(20);

        expect(events).to.have.lengthOf(1);
        expect(events[0].has(uriA.toString())).to.equal(false);
        expect(service.getDecoration(uriA, false)).to.have.lengthOf(0);
    });

    it('keeps serving the previous decoration while a selective re-fetch is in flight', async () => {
        provider.decorations.set(uriA.toString(), { letter: 'A' });
        service.getDecoration(uriA, false);
        await elapse(20);

        provider.decorations.set(uriA.toString(), { letter: 'D' });
        provider.fireDidChange([uriA]);

        const whileInFlight = service.getDecoration(uriA, false);
        expect(whileInFlight).to.have.lengthOf(1);
        expect(whileInFlight[0].letter).to.equal('A');

        await elapse(20);
        expect(service.getDecoration(uriA, false)[0].letter).to.equal('D');
    });

    it('keeps serving the last known decoration while a flush re-fetch is in flight', async () => {
        provider.decorations.set(uriA.toString(), { letter: 'A' });
        service.getDecoration(uriA, false);
        await elapse(20);

        provider.decorations.set(uriA.toString(), { letter: 'D' });
        provider.fireDidChange(undefined);
        await elapse(20);

        // the first query after the flush triggers the re-fetch but serves the stale value
        const whileInFlight = service.getDecoration(uriA, false);
        expect(whileInFlight).to.have.lengthOf(1);
        expect(whileInFlight[0].letter).to.equal('A');

        await elapse(20);
        expect(service.getDecoration(uriA, false)[0].letter).to.equal('D');
    });

    it('drops all cached data on a flush event and re-fetches on demand', async () => {
        provider.decorations.set(uriA.toString(), { letter: 'A' });
        service.getDecoration(uriA, false);
        service.getDecoration(uriB, false);
        await elapse(20);
        events.length = 0;
        const queriesAfterWarmUp = provider.queried.length;

        provider.fireDidChange(undefined);
        await elapse(20);
        // the flush itself announces an unspecified change with an empty payload
        expect(events).to.have.lengthOf(1);
        expect(events[0].flushed).to.equal(true);
        expect(events[0].size).to.equal(0);

        service.getDecoration(uriA, false);
        service.getDecoration(uriB, false);
        await elapse(20);
        expect(provider.queried.length).to.equal(queriesAfterWarmUp + 2);
        expect(service.getDecoration(uriA, false)[0].letter).to.equal('A');
    });

    it('does not mark selective changes as flushed', async () => {
        provider.decorations.set(uriA.toString(), { letter: 'A' });
        service.getDecoration(uriA, false);
        await elapse(20);
        expect(events).to.have.lengthOf(1);
        expect(events[0].flushed).to.equal(false);
        events.length = 0;

        provider.decorations.set(uriA.toString(), { letter: 'D' });
        provider.fireDidChange([uriA]);
        await elapse(20);
        expect(events).to.have.lengthOf(1);
        expect(events[0].flushed).to.equal(false);
        expect(events[0].get(uriA.toString())?.letter).to.equal('D');
    });

    it('announces a flush when a provider is registered', async () => {
        service.getDecoration(uriA, false);
        await elapse(20);
        expect(events).to.have.lengthOf(0);

        // a provider registered later may decorate resources already cached as undecorated
        const late = new TestDecorationsProvider();
        late.decorations.set(uriA.toString(), { letter: 'L' });
        service.registerDecorationsProvider(late);
        await elapse(20);

        expect(events).to.have.lengthOf(1);
        expect(events[0].flushed).to.equal(true);

        service.getDecoration(uriA, false);
        await elapse(20);
        expect(service.getDecoration(uriA, false)[0].letter).to.equal('L');
    });

    it('keeps known updates when the same batch also contains a flush', async () => {
        provider.decorations.set(uriA.toString(), { letter: 'D' });
        provider.fireDidChange([uriA]);
        service.registerDecorationsProvider(new TestDecorationsProvider());
        await elapse(20);

        expect(events).to.have.lengthOf(1);
        expect(events[0].flushed).to.equal(true);
        expect(events[0].size).to.equal(0);
        expect(events[0].changedUris).to.deep.equal([uriA.toString()]);
    });

    it('does not publish a queued decoration after its provider is disposed', async () => {
        const late = new TestDecorationsProvider();
        late.asynchronous = false;
        const registration = service.registerDecorationsProvider(late);
        late.decorations.set(uriA.toString(), { letter: 'A' });
        late.fireDidChange([uriA]);
        registration.dispose();
        await elapse(20);

        expect(events).to.have.lengthOf(1);
        expect(events[0].flushed).to.equal(true);
        expect(events[0].size).to.equal(0);
        expect(service.getDecoration(uriA, false)).to.have.lengthOf(0);
    });

    it('disposing the same provider registration twice keeps other providers', async () => {
        const late = new TestDecorationsProvider();
        late.asynchronous = false;
        provider.asynchronous = false;
        late.decorations.set(uriA.toString(), { letter: 'L' });
        const registration = service.registerDecorationsProvider(late);
        registration.dispose();
        // Disposable.create has no double-dispose guard, so a second dispose
        // must not splice(-1, 1) and drop the last provider.
        registration.dispose();
        provider.decorations.set(uriA.toString(), { letter: 'P' });
        expect(service.getDecoration(uriA, false)).to.have.lengthOf(1);
        expect(service.getDecoration(uriA, false)[0].letter).to.equal('P');
    });

});
