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

import { AsyncSubscription, SubscribeCallback } from '@theia/core/shared/@parcel/watcher';

/** A subscribe call held back by {@link FakeDirectorySubscriptions.hold} until the test settles it. */
export interface PendingDirectorySubscription {
    resolve(): void;
    reject(error: Error): void;
}

/**
 * Stands in for `@parcel/watcher` subscriptions so that tests can deliver watcher errors,
 * make subscribing fail and decide when a subscribe call settles.
 */
export class FakeDirectorySubscriptions {

    readonly callbacks: SubscribeCallback[] = [];
    unsubscribed = 0;
    /** Number of upcoming subscribe calls to reject. */
    failingSubscribes = 0;
    /** Holds upcoming subscribe calls in {@link pending} until the test settles them. */
    hold = false;
    readonly pending: PendingDirectorySubscription[] = [];

    subscribe(callback: SubscribeCallback): Promise<AsyncSubscription> {
        this.callbacks.push(callback);
        const subscription: AsyncSubscription = {
            unsubscribe: async (): Promise<void> => {
                this.unsubscribed += 1;
            }
        };
        if (this.failingSubscribes > 0) {
            this.failingSubscribes -= 1;
            return Promise.reject(new Error('inotify_add_watch failed'));
        }
        if (this.hold) {
            return new Promise((resolve, reject) => this.pending.push({ resolve: () => resolve(subscription), reject }));
        }
        return Promise.resolve(subscription);
    }

    get count(): number {
        return this.callbacks.length;
    }

    /** Delivers an error to the most recent subscription, as `@parcel/watcher` does when its watcher thread fails. */
    fail(message = 'Unable to poll: Interrupted system call'): void {
        this.callbacks[this.callbacks.length - 1](new Error(message), []);
    }

    /** Resolves once `count` subscribe calls have been made. */
    async waitForCount(count: number, timeout = 1000): Promise<void> {
        const start = Date.now();
        while (this.count < count) {
            if (Date.now() - start > timeout) {
                throw new Error(`Expected ${count} subscriptions, got ${this.count}.`);
            }
            await new Promise(resolve => setTimeout(resolve, 5));
        }
    }
}
