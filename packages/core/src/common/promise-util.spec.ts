// *****************************************************************************
// Copyright (C) 2021 Red Hat and others.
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
import * as assert from 'assert/strict';
import { Deferred, firstTrue, retry, timeout, waitForEvent } from './promise-util.js';
import { Emitter } from './event.js';
import { CancellationError, CancellationToken } from './cancellation.js';

describe('promise-util', () => {

    describe('waitForEvent', () => {
        it('should time out', async () => {
            const emitter = new Emitter<string>();
            await assert.rejects(waitForEvent(emitter.event, 1000), reason => reason instanceof CancellationError);
        });

        it('should get event', async () => {
            const emitter = new Emitter<string>();
            setTimeout(() => {
                emitter.fire('abcd');
            }, 500);
            assert.strictEqual(await waitForEvent(emitter.event, 1000), 'abcd');
        });
    });

    type ExecutionHandler<T> = (resolve: (value: T) => void, reject: (error: unknown) => void) => void;

    describe('timeout', () => {
        it('should release its cancellation listener once it elapsed', async () => {
            let listeners = 0;
            const token: CancellationToken = {
                isCancellationRequested: false,
                onCancellationRequested: () => {
                    listeners++;
                    return { dispose: () => listeners-- };
                }
            };
            await timeout(1, token);
            await timeout(1, token);
            assert.equal(listeners, 0);
        });
    });
    describe('retry', () => {
        it('runs the task once when retries is 0', async () => {
            let calls = 0;
            const result = await retry(async () => {
                calls++;
                return 'ok';
            }, 1, 0);
            assert.equal(result, 'ok');
            assert.equal(calls, 1);
        });

        it('makes one initial attempt plus the requested retries', async () => {
            let calls = 0;
            const error = new Error('boom');
            await assert.rejects(
                retry(async () => {
                    calls++;
                    throw error;
                }, 1, 3),
                error
            );
            assert.equal(calls, 4);
        });

        it('returns the first success without exhausting retries', async () => {
            let calls = 0;
            const result = await retry(async () => {
                calls++;
                if (calls < 3) {
                    throw new Error('not yet');
                }
                return 'done';
            }, 1, 5);
            assert.equal(result, 'done');
            assert.equal(calls, 3);
        });
    });

    describe('firstTrue', () => {
        function createSequentialPromises<T>(...executionHandlers: ExecutionHandler<T>[]): Promise<T>[] {
            const deferreds: Deferred<T>[] = [];
            let i = 0;
            for (let k = 0; k < executionHandlers.length; k++) {
                deferreds.push(new Deferred<T>());
            }

            const resolveNext = () => {
                if (i < executionHandlers.length) {
                    executionHandlers[i](value => deferreds[i].resolve(value), error => deferreds[i].reject(error));
                    i++;
                }
                if (i < executionHandlers.length) {
                    setTimeout(resolveNext, 1);
                }
            };

            setTimeout(resolveNext, 1);
            return deferreds.map(deferred => deferred.promise);
        }

        it('should resolve to false when the promises arg is empty', async () => {
            const actual = await firstTrue();
            assert.strictEqual(actual, false);
        });

        it('should resolve to true when the first promise resolves to true', async () => {
            const signals: string[] = [];

            function createHandler(signal: string, result?: boolean): ExecutionHandler<boolean> {
                return (resolve: (value: boolean) => void, reject: (error: unknown) => void) => {
                    signals.push(signal);
                    if (typeof result !== 'undefined') {
                        resolve(result);
                    } else {
                        reject(undefined);
                    }
                };
            }

            const actual = await firstTrue(...createSequentialPromises(
                createHandler('a', false),
                createHandler('b', false),
                createHandler('c', true),
                createHandler('d', false),
                createHandler('e', true)
            ));
            assert.strictEqual(actual, true);
            assert.deepStrictEqual(signals, ['a', 'b', 'c']);
        });

        it('should reject when one of the promises rejects', async () => {
            await assert.rejects(firstTrue(...createSequentialPromises<boolean>(
                (resolve, _) => resolve(false),
                resolve => resolve(false),
                (_, reject) => reject(new Error('my test error')),
                resolve => resolve(true),
            )), /Error: my test error/);
        });
    });

});
