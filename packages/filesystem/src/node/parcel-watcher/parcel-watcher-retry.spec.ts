// *****************************************************************************
// Copyright (C) 2026 EclipseSource and others.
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
import { FileUri } from '@theia/core/lib/node';
import { WatcherProvider } from '../filesystem-watcher.js';
import { FileSystemWatcherServiceImpl } from '../filesystem-watcher-service-impl.js';
import { DEFAULT_PARCEL_RESTART_OPTIONS, ParcelFileSystemWatcherServerOptions, RecursiveWatcherProvider } from './parcel-watcher.js';

// The default export is the same module object that the production code calls `subscribe` on,
// so that stubbing its `subscribe` export is observed by `ParcelWatcher`.
import parcel from '@theia/core/shared/@parcel/watcher';

const expect = chai.expect;
const track = temp.track();

/** Covers a single start, the restarts on top of it have their own spec. */
class NoRestartService extends FileSystemWatcherServiceImpl {
    protected override createProviders(options: ParcelFileSystemWatcherServerOptions): WatcherProvider[] {
        return [new RecursiveWatcherProvider(options, this.maybeClient, undefined, { ...DEFAULT_PARCEL_RESTART_OPTIONS, maxRestarts: 0 })];
    }
}

/**
 * Covers the inotify-tree-race fix in `ParcelWatcher.start()`:
 *
 * parcel-watcher walks the directory tree and only then calls `inotify_add_watch`
 * on each subdirectory. If a subdirectory disappears between the walk and the add
 * (common when watching dirs that contain rotated logs/temp folders), the syscall
 * returns ENOENT and parcel-watcher fails the *entire* subscribe. The fix retries
 * `createWatcher` a few times, but only when (a) the underlying error indicates a
 * missing path and (b) the watched root itself still exists.
 */
describe('parcel-filesystem-watcher transient ENOENT handling', function (): void {

    this.timeout(20000);

    let root: URI;
    let service: FileSystemWatcherServiceImpl;
    let subscribeStub: sinon.SinonStub | undefined;
    let consoleErrorStub: sinon.SinonStub;
    let onError: sinon.SinonStub;

    beforeEach(() => {
        const tempPath = temp.mkdirSync('parcel-enoent-root');
        root = FileUri.create(fs.realpathSync(tempPath));
        // start() now logs the underlying error to stderr on failure; silence it
        // so the test output stays readable.
        consoleErrorStub = sinon.stub(console, 'error');
        service = new NoRestartService({ verbose: false });
        onError = sinon.stub();
        service.setClient({
            onDidFilesChanged: () => undefined,
            onError,
        });
    });

    afterEach(() => {
        subscribeStub?.restore();
        consoleErrorStub.restore();
        track.cleanupSync();
    });

    it('retries when subscribe throws a transient ENOENT and the watched root still exists', async () => {
        let attempts = 0;
        subscribeStub = sinon.stub(parcel, 'subscribe').callsFake(async () => {
            attempts++;
            if (attempts < 3) {
                throw new Error('No such file or directory at /tmp/rotated-log');
            }
            return { unsubscribe: async () => undefined };
        });

        await service.watchFileChanges(0, root.toString());
        // Backoff schedule for two retries: 100 + 200 = 300ms. Leave generous margin.
        await new Promise(resolve => setTimeout(resolve, 800));

        expect(attempts, 'subscribe should have been retried until it succeeded').to.equal(3);
        expect(onError.called, 'no error should surface to the client once the retry recovered').to.equal(false);
    });

    it('does not retry on non-ENOENT errors and surfaces the failure immediately', async () => {
        subscribeStub = sinon.stub(parcel, 'subscribe').callsFake(async () => {
            throw new Error('EACCES: permission denied');
        });

        await service.watchFileChanges(0, root.toString());
        await new Promise(resolve => setTimeout(resolve, 200));

        expect(subscribeStub.callCount, 'non-transient errors must not trigger any retry').to.equal(1);
        expect(onError.called, 'error must be reported to the client').to.equal(true);
    });

    it('waits for the path again instead of failing when the watched path itself vanished while subscribing', async () => {
        const target = root.resolve('target');
        const targetPath = FileUri.fsPath(target);
        fs.mkdirSync(targetPath);

        let attempts = 0;
        subscribeStub = sinon.stub(parcel, 'subscribe').callsFake(async () => {
            attempts++;
            if (attempts === 1) {
                // The watched path is gone again by the time parcel gets to subscribe. Node's `fs`
                // reports this in lower case, unlike parcel's own message.
                fs.rmdirSync(targetPath);
                setTimeout(() => fs.mkdirSync(targetPath), 100);
                throw new Error(`ENOENT: no such file or directory, realpath '${targetPath}'`);
            }
            return { unsubscribe: async () => undefined };
        });

        await service.watchFileChanges(0, target.toString());
        // The path is polled every 500ms, so allow a few intervals plus the subscribe.
        await new Promise(resolve => setTimeout(resolve, 1500));

        expect(attempts, 'subscribe should have been repeated once the path came back').to.equal(2);
        expect(onError.called, 'a path that vanished while subscribing must not fail the watcher').to.equal(false);
    });

    it('gives up after the retry budget is exhausted on persistent ENOENT', async () => {
        subscribeStub = sinon.stub(parcel, 'subscribe').callsFake(async () => {
            throw new Error('No such file or directory at /tmp/rotated-log');
        });

        await service.watchFileChanges(0, root.toString());
        // Total backoff is 100+200+300+400 = 1000ms; leave a margin for scheduling.
        await new Promise(resolve => setTimeout(resolve, 1700));

        // Initial attempt + 4 retries = 5 total subscribe calls.
        expect(subscribeStub.callCount, 'should retry up to the budget then give up').to.equal(5);
        expect(onError.called, 'error must surface once the retry budget is exhausted').to.equal(true);
    });
});
