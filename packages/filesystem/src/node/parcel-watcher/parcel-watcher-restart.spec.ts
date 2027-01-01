// *****************************************************************************
// Copyright (C) 2027 Aditya Swain and others.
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

import * as chai from 'chai';
import * as sinon from 'sinon';
import * as temp from 'temp';
import * as fs from '@theia/core/shared/fs-extra';
import URI from '@theia/core/lib/common/uri';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { FileUri } from '@theia/core/lib/node';
import { DidFilesChangedParams, FileSystemWatcherErrorParams, FileWatchErrorType } from '../../common/filesystem-watcher-protocol.js';
import { WatcherProvider } from '../filesystem-watcher.js';
import { FileSystemWatcherServiceImpl } from '../filesystem-watcher-service-impl.js';
import { NO_LOGGING } from '../test/watcher-test-helper.js';
import { ParcelFileSystemWatcherServerOptions, ParcelWatcherRestartOptions, RecursiveWatcherProvider } from './parcel-watcher.js';

// The default export is the same module object that the production code calls `subscribe` on,
// so that stubbing its `subscribe` export is observed by `ParcelWatcher`.
import parcel, { AsyncSubscription, SubscribeCallback } from '@theia/core/shared/@parcel/watcher';

const expect = chai.expect;
const track = temp.track();

const CLIENT_ID = 7;
const DISPOSAL_TIMEOUT = 10;
/** Scaled down so the suite stays quick. The recovery time is out of reach, unless a test lowers it. */
const RESTART_OPTIONS: ParcelWatcherRestartOptions = { maxRestarts: 3, restartDelay: 20, recoveryTime: 60_000 };

class TestService extends FileSystemWatcherServiceImpl {

    restartOptions = RESTART_OPTIONS;

    protected override createProviders(options: ParcelFileSystemWatcherServerOptions): WatcherProvider[] {
        // Read late, since this runs before the fields of this class are initialized.
        const restartOptions = (): ParcelWatcherRestartOptions => this.restartOptions;
        return [new RecursiveWatcherProvider(options, this.maybeClient, DISPOSAL_TIMEOUT, {
            get maxRestarts(): number { return restartOptions().maxRestarts; },
            get restartDelay(): number { return restartOptions().restartDelay; },
            get recoveryTime(): number { return restartOptions().recoveryTime; }
        })];
    }
}

/** A subscription handed out by the stubbed `subscribe`. */
interface TestSubscription extends AsyncSubscription {
    readonly callback: SubscribeCallback;
    readonly unsubscribe: sinon.SinonSpy<[], Promise<void>>;
}

/**
 * A failed `ParcelWatcher` used to dispose itself on any error, which left the path unwatched for the rest of the
 * session. See https://github.com/eclipse-theia/theia/issues/17922.
 */
describe('parcel-filesystem-watcher restart', function (): void {

    this.timeout(20000);

    let root: URI;
    let service: TestService;
    let subscribe: sinon.SinonStub<Parameters<typeof parcel.subscribe>, Promise<AsyncSubscription>>;
    let subscriptions: TestSubscription[];
    let errors: FileSystemWatcherErrorParams[];
    let changes: DidFilesChangedParams[];

    /** Fails as often as there are errors, and hands out a subscription from then on. */
    function failWith(...messages: string[]): void {
        subscribe.callsFake(async (_, callback) => {
            const message = messages.shift();
            if (message) {
                throw new Error(message);
            }
            return createSubscription(callback);
        });
    }

    function createSubscription(callback: SubscribeCallback): TestSubscription {
        const subscription = { callback, unsubscribe: sinon.spy(async () => undefined) };
        subscriptions.push(subscription);
        return subscription;
    }

    function fail(subscription: TestSubscription, message: string): void {
        subscription.callback(new Error(message), []);
    }

    function change(subscription: TestSubscription, name: string): void {
        // eslint-disable-next-line no-null/no-null
        subscription.callback(null, [{ type: 'update', path: FileUri.fsPath(root.resolve(name)) }]);
    }

    beforeEach(() => {
        root = FileUri.create(fs.realpathSync(temp.mkdirSync('parcel-restart-root')));
        subscriptions = [];
        errors = [];
        changes = [];
        subscribe = sinon.stub(parcel, 'subscribe');
        failWith();
        service = new TestService(NO_LOGGING);
        service.setClient({
            onDidFilesChanged: event => changes.push(event),
            onError: event => errors.push(event)
        });
    });

    afterEach(() => {
        subscribe.restore();
        track.cleanupSync();
    });

    it('recovers when subscribing fails for a while', async () => {
        failWith('EACCES: permission denied', 'Error opening directory');

        await service.watchFileChanges(CLIENT_ID, root.toString());
        await waitFor(() => subscriptions.length === 1);
        change(subscriptions[0], 'file');
        await waitFor(() => changes.length === 1);

        expect(subscribe.callCount).to.equal(3);
        expect(changes[0].clients).to.deep.equal([CLIENT_ID]);
        expect(errors, 'a failure it recovered from must not surface').to.be.empty;
    });

    it('replaces a running subscription that fails', async () => {
        await service.watchFileChanges(CLIENT_ID, root.toString());
        await waitFor(() => subscriptions.length === 1);

        fail(subscriptions[0], 'Buffer overflow. Some events may have been lost.');
        await waitFor(() => subscriptions.length === 2);
        change(subscriptions[0], 'stale');
        change(subscriptions[1], 'file');
        await waitFor(() => changes.length > 0);

        expect(subscriptions[0].unsubscribe.callCount).to.equal(1);
        expect(changes.flatMap(event => event.changes.map(({ uri }) => uri))).to.deep.equal([root.resolve('file').toString()]);
        expect(errors).to.be.empty;
    });

    it('restarts only once when a subscription reports several errors', async () => {
        await service.watchFileChanges(CLIENT_ID, root.toString());
        await waitFor(() => subscriptions.length === 1);

        fail(subscriptions[0], 'Unknown error');
        fail(subscriptions[0], 'Unknown error');
        await sleep(RESTART_OPTIONS.restartDelay * 5);

        expect(subscriptions).to.have.lengthOf(2);
    });

    it('restarts when the subscription fails before parcel returned it', async () => {
        const returned = new Deferred<void>();
        subscribe.onFirstCall().callsFake(async (_, callback) => {
            const subscription = createSubscription(callback);
            fail(subscription, 'Unknown error');
            await returned.promise;
            return subscription;
        });

        await service.watchFileChanges(CLIENT_ID, root.toString());
        await waitFor(() => subscriptions.length === 1);
        returned.resolve();
        await waitFor(() => subscriptions.length === 2);

        expect(subscriptions[0].unsubscribe.callCount).to.equal(1);
        expect(errors).to.be.empty;
    });

    it('reports the path once it gives up, and watches again on the next request', async () => {
        failWith(...new Array(RESTART_OPTIONS.maxRestarts + 1).fill('EACCES: permission denied'));

        await service.watchFileChanges(CLIENT_ID, root.toString());
        await waitFor(() => errors.length > 0);

        expect(subscribe.callCount).to.equal(RESTART_OPTIONS.maxRestarts + 1);
        expect(errors).to.deep.equal([{ clients: [CLIENT_ID], uri: root.toString(), type: FileWatchErrorType.Unknown }]);

        await service.watchFileChanges(CLIENT_ID, root.toString());
        await waitFor(() => subscriptions.length === 1);
    });

    it('gives up on a subscription that fails again after every restart', async () => {
        subscribe.callsFake(async (_, callback) => {
            const subscription = createSubscription(callback);
            setTimeout(() => fail(subscription, 'Unknown error'), 5);
            return subscription;
        });

        await service.watchFileChanges(CLIENT_ID, root.toString());
        await waitFor(() => errors.length > 0);
        await sleep(RESTART_OPTIONS.restartDelay * 3);

        expect(subscribe.callCount).to.equal(RESTART_OPTIONS.maxRestarts + 1);
        expect(errors).to.have.lengthOf(1);
    });

    it('gets all restarts again after it ran for a while', async () => {
        service.restartOptions = { maxRestarts: 1, restartDelay: 5, recoveryTime: 50 };
        await service.watchFileChanges(CLIENT_ID, root.toString());

        for (let failures = 1; failures <= 3; failures++) {
            await waitFor(() => subscriptions.length === failures);
            await sleep(service.restartOptions.recoveryTime * 2);
            fail(subscriptions[failures - 1], 'Unknown error');
        }
        await waitFor(() => subscriptions.length === 4);

        expect(errors).to.be.empty;
    });

    for (const description of ['No space left on device', 'Too many open files', 'No file descriptors available']) {
        it(`does not restart on "${description}"`, async () => {
            failWith(`inotify_add_watch on '${FileUri.fsPath(root)}' failed: ${description}`);

            await service.watchFileChanges(CLIENT_ID, root.toString());
            await waitFor(() => errors.length > 0);
            await sleep(RESTART_OPTIONS.restartDelay * 3);

            expect(subscribe.callCount).to.equal(1);
            expect(errors).to.deep.equal([{ clients: [CLIENT_ID], uri: root.toString(), type: FileWatchErrorType.WatchLimitReached }]);
        });
    }

    it('does not restart once it is no longer needed', async () => {
        service.restartOptions = { ...RESTART_OPTIONS, restartDelay: DISPOSAL_TIMEOUT * 10 };
        failWith('EACCES: permission denied');

        const watcherId = await service.watchFileChanges(CLIENT_ID, root.toString());
        await waitFor(() => subscribe.callCount === 1);
        await service.unwatchFileChanges(watcherId);
        await sleep(service.restartOptions.restartDelay * 2);

        expect(subscribe.callCount).to.equal(1);
        expect(errors).to.be.empty;
    });
});

function sleep(time: number): Promise<void> {
    return new Promise<void>(resolve => setTimeout(resolve, time));
}

async function waitFor(condition: () => boolean, timeout: number = 5000): Promise<void> {
    const deadline = Date.now() + timeout;
    while (!condition()) {
        if (Date.now() > deadline) {
            expect.fail(`condition was not met within ${timeout}ms`);
        }
        await sleep(5);
    }
}
