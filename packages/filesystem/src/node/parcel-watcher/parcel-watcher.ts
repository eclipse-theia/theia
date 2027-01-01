// *****************************************************************************
// Copyright (C) 2017-2018 TypeFox and others.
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

import * as path from 'path';
import { promises as fsp } from 'fs';
import { Minimatch } from 'minimatch';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { FileChangeType, FileSystemWatcherServiceClient, FileWatchErrorType } from '../../common/filesystem-watcher-protocol.js';
import { FileChangeCollection } from '../file-change-collection.js';
import { timeout } from '@theia/core/lib/common/promise-util';
import parcelWatcher, { Options, AsyncSubscription, Event } from '@theia/core/shared/@parcel/watcher';
import { isOSX, isWindows } from '@theia/core';
import { AbstractFileSystemWatcher, AbstractWatcherProvider, ResolvedWatchOptions, WatcherLogger, WatchRequest } from '../filesystem-watcher.js';

/**
 * The excludes of one parcel watch. Not the same as `ParcelWatcherOptions` in `parcel-options.ts`, which is
 * the injectable token for parcel's own native options.
 */
export interface ParcelWatcherExcludes {
    /** Compiled patterns, used to filter events after they arrive. */
    ignored: Minimatch[]
    /**
     * Raw patterns, passed to the native parcel `ignore` option so excluded directories are never crawled or
     * watched in the first place, rather than only having their events filtered out afterwards. This is what
     * keeps the number of OS file watches bounded on large workspaces.
     */
    ignorePatterns: string[]
}

/** @deprecated since 1.77.0 - use `ParcelWatcherExcludes`, which does not clash with the injectable token. */
export type ParcelWatcherOptions = ParcelWatcherExcludes;

export const ParcelFileSystemWatcherServerOptions = Symbol('ParcelFileSystemWatcherServerOptions');
export interface ParcelFileSystemWatcherServerOptions extends WatcherLogger {
    parcelOptions: Options;
}

/** Bounds how a {@link ParcelWatcher} recovers from failures that may be temporary. */
export interface ParcelWatcherRestartOptions {
    /** Consecutive restarts before giving up. */
    readonly maxRestarts: number;
    /** Time in ms to wait before each restart. */
    readonly restartDelay: number;
    /** Time in ms after which a running watcher counts as recovered, so that a later failure gets all restarts again. */
    readonly recoveryTime: number;
}

/** The first two values are the ones of VS Code. */
export const DEFAULT_PARCEL_RESTART_OPTIONS: ParcelWatcherRestartOptions = {
    maxRestarts: 5,
    restartDelay: 800,
    recoveryTime: 60_000
};

/**
 * This is a flag value passed around upon disposal.
 */
export const WatcherDisposal = Symbol('WatcherDisposal');

/**
 * Because URIs can be watched by different clients, we'll track
 * how many are listening for a given URI.
 *
 * This component wraps the whole start/stop process given some
 * reference count.
 *
 * Once there are no more references the handle
 * will wait for some time before destroying its resources.
 */
export class ParcelWatcher extends AbstractFileSystemWatcher {

    /**
     * When this field is set, it means the watcher instance was successfully started.
     */
    protected watcher: AsyncSubscription | undefined;

    /**
     * The realpath of {@link fsPath}, as resolved by {@link createWatcher}.
     *
     * Parcel is subscribed to the resolved path, so all of its events are reported realpath'd.
     * {@link start} reuses this to report a synthetic creation under the very same path.
     */
    protected resolvedFsPath: string | undefined;

    /** Whether {@link fsPath} came into existence while we were waiting for it, and that was not reported yet. */
    protected createdWhileWaiting = false;

    /** When {@link watcher} was subscribed, in ms since the epoch. */
    protected subscribedAt = 0;

    /** Restarts since this watcher last ran for {@link ParcelWatcherRestartOptions.recoveryTime}. */
    protected restarts = 0;

    /**
     * When the ref count hits zero, we schedule this watch handle to be disposed.
     */
    protected deferredDisposalTimer: NodeJS.Timeout | undefined;

    /**
     * We count each reference made to this watcher, per client.
     *
     * We do this to know where to send events via the network.
     *
     * An entry should be removed when its value hits zero.
     */
    protected readonly refsPerClient = new Map<number, { value: number }>();

    /** Requests served by this watcher, so that releasing one drops the reference of the right client. */
    private readonly requests = new Map<number, WatchRequest>();

    /**
     * Ensures that events are processed in the order they are emitted,
     * despite being processed async.
     */
    protected parcelEventProcessingQueue: Promise<void> = Promise.resolve();

    /**
     * Promise that resolves when the watcher is fully started, or got disposed.
     *
     * Will reject if an error occurred while starting, and restarting did not help.
     *
     * @returns `true` if successfully started, `false` if disposed early.
     */
    readonly whenStarted: Promise<boolean>;

    // copied from https://github.com/microsoft/vscode/blob/e3a5acfb517a443235981655413d566533107e92/src/vs/platform/files/node/watcher/parcel/parcelWatcher.ts#L158
    private static readonly PARCEL_WATCHER_BACKEND = isWindows ? 'windows' : isOSX ? 'fs-events' : 'inotify';

    constructor(
        /**
         * Initial reference to this handle.
         * @deprecated since 1.77.0 - pass `undefined` and use {@link addRequest}; references follow requests.
         */
        initialClientId: number | undefined,
        /** Filesystem path to be watched. */
        readonly fsPath: string,
        /** Watcher-specific options */
        readonly watcherOptions: ParcelWatcherExcludes,
        /** Logging and parcel watcher options */
        protected readonly parcelFileSystemWatchServerOptions: ParcelFileSystemWatcherServerOptions,
        /** The client to forward events to. */
        protected readonly fileSystemWatcherClient: FileSystemWatcherServiceClient,
        /** Amount of time in ms to wait once this handle is not referenced anymore. */
        protected readonly deferredDisposalTimeout = 10_000,
        /** How often and when to restart after a failure. */
        protected readonly restartOptions: ParcelWatcherRestartOptions = DEFAULT_PARCEL_RESTART_OPTIONS,
    ) {
        super(fsPath, parcelFileSystemWatchServerOptions);
        if (initialClientId !== undefined) {
            this.refsPerClient.set(initialClientId, { value: 1 });
        }
        this.whenStarted = this.startOrRecover();
        this.debug('NEW', `initialClientId=${initialClientId}`);
    }

    addRequest(watcherId: number, request: WatchRequest): void {
        this.requests.set(watcherId, request);
        this.addRef(request.clientId);
    }

    removeRequest(watcherId: number): void {
        const request = this.requests.get(watcherId);
        if (request) {
            this.requests.delete(watcherId);
            this.removeRef(request.clientId);
        }
    }

    addRef(clientId: number): void {
        let refs = this.refsPerClient.get(clientId);
        if (typeof refs === 'undefined') {
            this.refsPerClient.set(clientId, refs = { value: 1 });
        } else {
            refs.value += 1;
        }
        const totalRefs = this.getTotalReferences();
        // If it was zero before, 1 means we were revived:
        const revived = totalRefs === 1;
        if (revived) {
            this.onRefsRevive();
        }
        this.debug('REF++', `clientId=${clientId}, clientRefs=${refs.value}, totalRefs=${totalRefs}. revived=${revived}`);
    }

    removeRef(clientId: number): void {
        const refs = this.refsPerClient.get(clientId);
        if (typeof refs === 'undefined') {
            this.info('WARN REF--', `removed one too many reference: clientId=${clientId}`);
            return;
        }
        refs.value -= 1;
        // We must remove the key from `this.clientReferences` because
        // we list active clients by reading the keys of this map.
        if (refs.value === 0) {
            this.refsPerClient.delete(clientId);
        }
        const totalRefs = this.getTotalReferences();
        const dead = totalRefs === 0;
        if (dead) {
            this.onRefsReachZero();
        }
        this.debug('REF--', `clientId=${clientId}, clientRefs=${refs.value}, totalRefs=${totalRefs}, dead=${dead}`);
    }

    /**
     * All clients with at least one active reference.
     */
    getClientIds(): number[] {
        return Array.from(this.refsPerClient.keys());
    }

    /**
     * Add the references for each client together.
     */
    getTotalReferences(): number {
        let total = 0;
        for (const refs of this.refsPerClient.values()) {
            total += refs.value;
        }
        return total;
    }

    /**
     * Returns true if at least one client listens to this handle.
     */
    isInUse(): boolean {
        return this.refsPerClient.size > 0;
    }

    /**
     * @throws with {@link WatcherDisposal} if this instance is disposed.
     */
    protected assertNotDisposed(): void {
        if (this.isDisposed) {
            throw WatcherDisposal;
        }
    }

    /**
     * @returns `true` if successfully started, `false` if disposed early.
     * @throws the last error if this watcher gave up.
     */
    protected async startOrRecover(): Promise<boolean> {
        try {
            await this.start();
            return true;
        } catch (error) {
            return this.recover(error);
        }
    }

    /**
     * Restart after a failure, or give up if that is pointless or was tried too often. Giving up disposes
     * this watcher and tells its clients, so that the next request for the same path gets a new one.
     *
     * @returns `true` if successfully restarted, `false` if disposed early.
     * @throws the last error if this watcher gave up.
     */
    protected async recover(error: unknown): Promise<boolean> {
        if (error === WatcherDisposal || this.isDisposed) {
            return false;
        }
        const { maxRestarts, restartDelay } = this.restartOptions;
        if (this.isWatchLimitError(error) || this.restarts >= maxRestarts) {
            this.error(`Watcher failed at "${this.fsPath}", giving up after ${this.restarts} restarts:`, error);
            this._dispose();
            this.fireError(error);
            throw error;
        }
        this.restarts++;
        this.error(`Watcher failed at "${this.fsPath}", restarting in ${restartDelay}ms (${this.restarts}/${maxRestarts}):`, error);
        await timeout(restartDelay);
        return this.startOrRecover();
    }

    /**
     * Handle the failure of the running subscription.
     */
    protected async onSubscriptionFailed(error: Error): Promise<void> {
        const watcher = this.watcher;
        if (!watcher) {
            // Either disposed, or still starting. `createWatcher` throws the error in the latter case.
            return;
        }
        this.watcher = undefined;
        if (Date.now() - this.subscribedAt >= this.restartOptions.recoveryTime) {
            this.restarts = 0;
        }
        await this.stopWatcher(watcher);
        // Giving up was already logged and reported, and nobody waits for this restart.
        await this.recover(error).catch(() => undefined);
    }

    /**
     * Whether the system ran out of file watches or handles. Restarting would only add to the shortage.
     * Parcel reports the description of a system error without its code, so that is what we have to look for.
     * The last one is how musl, e.g. on Alpine Linux, describes `EMFILE`.
     */
    protected isWatchLimitError(error: unknown): boolean {
        return /no space left on device|too many open files|no file descriptors available/i.test(String(error));
    }

    /**
     * When starting a watcher, we'll first check and wait for the path to exists
     * before running a parcel watcher. If the path only came into existence while we
     * were waiting, its creation is reported synthetically once we are subscribed.
     * Only the watched path itself is reported that way, not entries that were created
     * underneath it within the same interval.
     */
    protected async start(): Promise<void> {
        let watcher: AsyncSubscription | undefined;
        while (!watcher) {
            if (await this.waitUntilPathExists()) {
                this.createdWhileWaiting = true;
            }
            // The path can vanish again while we are subscribing, in which case we have
            // to wait for it to come back instead of failing the watcher for good.
            watcher = await this.subscribeWithRetries();
        }
        this.debug('STARTED', `disposed=${this.isDisposed}`);
        // The watcher could be disposed while it was starting, make sure to check for this:
        if (this.isDisposed) {
            await this.stopWatcher(watcher);
            throw WatcherDisposal;
        }
        this.watcher = watcher;
        this.subscribedAt = Date.now();
        if (this.createdWhileWaiting && this.resolvedFsPath) {
            // The path did not exist when we were asked to watch it, so its creation happened
            // before parcel was subscribed and the event is lost. Report it synthetically under
            // the path parcel resolved, so that it matches all subsequent events of this watcher.
            // Otherwise clients keep the state they observed while the path was still missing.
            // VS Code does the same when it resumes a watch request suspended for a missing path.
            this.handleWatcherEvents([{ type: 'create', path: this.resolvedFsPath }]);
        }
        this.createdWhileWaiting = false;
    }

    /**
     * Poll until {@link fsPath} exists.
     *
     * @returns `true` if the path was absent at least once, i.e. it came into existence while
     * we were waiting for it.
     * @throws with {@link WatcherDisposal} if this instance is disposed while waiting.
     */
    protected async waitUntilPathExists(): Promise<boolean> {
        let wasAbsent = false;
        while (true) {
            const error = await fsp.stat(this.fsPath).then(() => undefined, (reason: NodeJS.ErrnoException) => reason);
            if (!error) {
                this.assertNotDisposed();
                return wasAbsent;
            }
            // Only a genuinely absent path counts. Any other reason for `stat` to fail, e.g. a
            // transient EACCES, must not end up reported as a creation.
            if (this.isAbsenceError(error)) {
                wasAbsent = true;
            }
            await timeout(500);
            this.assertNotDisposed();
        }
    }

    /**
     * Subscribe to parcel, retrying transient failures.
     *
     * @returns the subscription, or `undefined` if {@link fsPath} disappeared again, in which
     * case the caller has to wait for it to come back.
     * @throws the underlying error if subscribing keeps failing for another reason.
     */
    protected async subscribeWithRetries(): Promise<AsyncSubscription | undefined> {
        let attempt = 0;
        while (true) {
            try {
                return await this.createWatcher();
            } catch (error) {
                const message: string = (error && error.message) || '';
                // parcel reports this capitalized, Node's `fs` errors in lower case.
                const isMissingPathError = message.toLowerCase().includes('no such file or directory');
                if (isMissingPathError && await this.isPathAbsent()) {
                    // This is not the subtree race handled below: the watched path itself is gone.
                    return undefined;
                }
                // This race is specific to Linux/inotify: parcel-watcher's inotify backend walks
                // the tree and then calls inotify_add_watch on every subdirectory. If a subdirectory
                // disappears between the walk and the add (common when watching dirs that contain
                // auto-rotated log/temp folders), the syscall returns ENOENT and parcel-watcher fails
                // the entire subscribe. Retry a few times: by the next walk the gone-but-not-forgotten
                // dir is no longer present. Windows (ReadDirectoryChangesW) and macOS (FSEvents) watch
                // the whole subtree from a single handle on the root and never register per-subdirectory
                // watches, so they cannot hit this race; the retry is simply a no-op there.
                if (!isMissingPathError || attempt >= 4) {
                    throw error;
                }
                attempt++;
                this.assertNotDisposed();
                await timeout(100 * attempt);
                this.assertNotDisposed();
            }
        }
    }

    /**
     * Whether {@link fsPath} is absent, as opposed to merely not being statable right now.
     *
     * Treating any `stat` failure as an absent path would turn a watcher that cannot be started
     * at all, e.g. because of an EACCES, into an endless wait which never surfaces to the client.
     */
    protected async isPathAbsent(): Promise<boolean> {
        const error = await fsp.stat(this.fsPath).then(() => undefined, (reason: NodeJS.ErrnoException) => reason);
        return error !== undefined && this.isAbsenceError(error);
    }

    protected isAbsenceError(error: NodeJS.ErrnoException): boolean {
        return error.code === 'ENOENT' || error.code === 'ENOTDIR';
    }

    /**
     * Given a started parcel watcher instance, gracefully shut it down.
     */
    protected async stopWatcher(watcher: AsyncSubscription): Promise<void> {
        await watcher.unsubscribe()
            .then(() => 'success=true', error => error)
            .then(status => this.debug('STOPPED', status));
    }

    protected async createWatcher(): Promise<AsyncSubscription> {
        // Remember the resolved path so that `start()` can report a synthetic creation under the
        // very same path. Overrides which subscribe to a different path have to update it as well,
        // otherwise no creation is reported for a path that did not exist yet.
        this.resolvedFsPath = await fsp.realpath(this.fsPath);
        let fsPath = this.resolvedFsPath;
        if ((await fsp.stat(fsPath)).isFile()) {
            fsPath = path.dirname(fsPath);
        }
        let failure: Error | undefined;
        // Called through the module object, so that tests can stub `subscribe`.
        const watcher = await parcelWatcher.subscribe(fsPath, (err, events) => {
            if (failure) {
                // We already gave up on this subscription, and another one may be running by now.
                return;
            }
            if (err) {
                if (err.message && err.message.includes('File system must be re-scanned')) {
                    console.log(`FS Events were dropped on watcher ${fsPath}`);
                } else {
                    failure = err;
                    this.onSubscriptionFailed(err);
                    return;
                }
            }
            if (events) {
                this.handleWatcherEvents(events);
            }
        }, {
            backend: ParcelWatcher.PARCEL_WATCHER_BACKEND,
            ...this.parcelFileSystemWatchServerOptions.parcelOptions,
            // Pass the excludes to parcel's native `ignore` so excluded directories are pruned
            // from the watch tree (no OS watch is placed), not merely filtered out of the event
            // stream. Mirrors VS Code's parcel watcher (`ignore: <request excludes>`).
            ignore: [
                ...(this.parcelFileSystemWatchServerOptions.parcelOptions.ignore ?? []),
                ...this.watcherOptions.ignorePatterns
            ]
        });
        if (failure) {
            // It failed before we got hold of it, which is a failure to start.
            await this.stopWatcher(watcher);
            throw failure;
        }
        return watcher;
    }

    protected handleWatcherEvents(events: Event[]): void {
        // Only process events if someone is listening.
        if (this.isInUse()) {
            // This callback is async, but parcel won't wait for it to finish before firing the next one.
            // We will use a lock/queue to make sure everything is processed in the order it arrives.
            this.parcelEventProcessingQueue = this.parcelEventProcessingQueue.then(async () => {
                const fileChangeCollection = new FileChangeCollection();
                for (const event of events) {
                    const filePath = event.path;
                    if (event.type === 'create') {
                        this.pushFileChange(fileChangeCollection, FileChangeType.ADDED, filePath);
                    } else if (event.type === 'delete') {
                        this.pushFileChange(fileChangeCollection, FileChangeType.DELETED, filePath);
                    } else if (event.type === 'update') {
                        this.pushFileChange(fileChangeCollection, FileChangeType.UPDATED, filePath);
                    }
                }
                const changes = fileChangeCollection.values();
                // If all changes are part of the ignored files, the collection will be empty.
                if (changes.length > 0) {
                    this.fileSystemWatcherClient.onDidFilesChanged({
                        clients: this.getClientIds(),
                        changes,
                    });
                }
            }, console.error);
        }
    }

    protected async resolveEventPath(directory: string, file: string): Promise<string> {
        // parcel already resolves symlinks, the paths should be clean already:
        return path.resolve(directory, file);
    }

    protected pushFileChange(changes: FileChangeCollection, type: FileChangeType, filePath: string): void {
        if (!this.isIgnored(filePath)) {
            const uri = FileUri.create(filePath).toString();
            changes.push({ type, uri });
        }
    }

    protected fireError(error?: unknown): void {
        // Without any client this would be routed to all of them, see `FileSystemWatcherServiceDispatcher`.
        if (this.isInUse()) {
            this.fileSystemWatcherClient.onError({
                clients: this.getClientIds(),
                uri: FileUri.create(this.fsPath).toString(),
                type: this.isWatchLimitError(error) ? FileWatchErrorType.WatchLimitReached : FileWatchErrorType.Unknown
            });
        }
    }

    /**
     * When references hit zero, we'll schedule disposal for a bit later.
     *
     * This allows new references to reuse this watcher instead of creating a new one.
     *
     * e.g. A frontend disconnects for a few milliseconds before reconnecting again.
     */
    protected onRefsReachZero(): void {
        this.deferredDisposalTimer = setTimeout(() => this._dispose(), this.deferredDisposalTimeout);
    }

    /**
     * If we get new references after hitting zero, let's unschedule our disposal and keep watching.
     */
    protected onRefsRevive(): void {
        if (this.deferredDisposalTimer) {
            clearTimeout(this.deferredDisposalTimer);
            this.deferredDisposalTimer = undefined;
        }
    }

    protected isIgnored(filePath: string): boolean {
        return this.watcherOptions.ignored.length > 0
            && this.watcherOptions.ignored.some(m => m.match(filePath));
    }

    /**
     * Internal disposal mechanism.
     */
    protected async _dispose(): Promise<void> {
        if (this.markDisposed()) {
            if (this.watcher) {
                this.stopWatcher(this.watcher);
                this.watcher = undefined;
            }
            this.debug('DISPOSED');
        }
    }

}

/** Serves recursive requests with `@parcel/watcher`, one subscription per path and exclude set. */
export class RecursiveWatcherProvider extends AbstractWatcherProvider {

    constructor(
        protected readonly options: ParcelFileSystemWatcherServerOptions,
        protected readonly client: FileSystemWatcherServiceClient,
        protected readonly deferredDisposalTimeout?: number,
        protected readonly restartOptions?: ParcelWatcherRestartOptions
    ) {
        super();
    }

    canHandle(options: ResolvedWatchOptions): boolean {
        return options.recursive;
    }

    async watch(watcherId: number, request: WatchRequest): Promise<void> {
        this.serve(watcherId, this.getOrCreateWatcher(this.watcherKey(request), () => this.createWatcher(request)), request);
    }

    /** Excludes are part of the key: parcel prunes them from the crawl, so a different set is a different watch. */
    protected watcherKey(request: WatchRequest): string {
        return [request.path, [...request.ignored].sort().join()].join();
    }

    protected createWatcher(request: WatchRequest): ParcelWatcher {
        const watcherOptions: ParcelWatcherExcludes = {
            ignored: request.ignored.map(pattern => new Minimatch(pattern, { dot: true })),
            ignorePatterns: [...request.ignored]
        };
        return new ParcelWatcher(undefined, request.path, watcherOptions, this.options, this.client, this.deferredDisposalTimeout, this.restartOptions);
    }
}
