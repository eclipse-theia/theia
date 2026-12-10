// *****************************************************************************
// Copyright (C) 2021 Red Hat, Inc. and others.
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

import { assert, expect } from 'chai';
import * as sinon from 'sinon';
import { Uint8ArrayReadBuffer, Uint8ArrayWriteBuffer } from './uint8-array-message-buffer.js';
import { ChannelMultiplexer, ForwardingChannel, MessageProvider, MessageTypes } from './channel.js';
import { RpcProtocol } from './rpc-protocol.js';
import { CancellationToken, CancellationTokenSource } from '../cancellation.js';
import { Deferred, timeoutReject, wait } from '../promise-util.js';

/**
 * A pipe with two channels at each end for testing.
 */
export class ChannelPipe {
    readonly left: ForwardingChannel = new ForwardingChannel('left', () => this.right.onCloseEmitter.fire({ reason: 'Left channel has been closed' }), () => {
        const leftWrite = new Uint8ArrayWriteBuffer();
        leftWrite.onCommit(buffer => {
            this.right.onMessageEmitter.fire(() => new Uint8ArrayReadBuffer(buffer));
        });
        return leftWrite;
    });
    readonly right: ForwardingChannel = new ForwardingChannel('right', () => this.left.onCloseEmitter.fire({ reason: 'Right channel has been closed' }), () => {
        const rightWrite = new Uint8ArrayWriteBuffer();
        rightWrite.onCommit(buffer => {
            this.left.onMessageEmitter.fire(() => new Uint8ArrayReadBuffer(buffer));
        });
        return rightWrite;
    });
}
describe('Message Channel', () => {
    describe('Channel multiplexer', () => {
        it('should forward messages to intended target channel', async () => {
            const pipe = new ChannelPipe();

            const leftMultiplexer = new ChannelMultiplexer(pipe.left);
            const rightMultiplexer = new ChannelMultiplexer(pipe.right);
            const openChannelSpy = sinon.spy();

            rightMultiplexer.onDidOpenChannel(openChannelSpy);
            leftMultiplexer.onDidOpenChannel(openChannelSpy);

            const leftFirst = await leftMultiplexer.open('first');
            const leftSecond = await leftMultiplexer.open('second');

            const rightFirst = rightMultiplexer.getOpenChannel('first');
            const rightSecond = rightMultiplexer.getOpenChannel('second');

            assert.isNotNull(rightFirst);
            assert.isNotNull(rightSecond);

            const leftSecondSpy = sinon.spy((buf: MessageProvider) => {
                const message = buf().readString();
                expect(message).equal('message for second');
            });

            leftSecond.onMessage(leftSecondSpy);

            const rightFirstSpy = sinon.spy((buf: MessageProvider) => {
                const message = buf().readString();
                expect(message).equal('message for first');
            });

            rightFirst!.onMessage(rightFirstSpy);

            leftFirst.getWriteBuffer().writeString('message for first').commit();
            rightSecond!.getWriteBuffer().writeString('message for second').commit();

            expect(leftSecondSpy.called).to.be.true;
            expect(rightFirstSpy.called).to.be.true;

            expect(openChannelSpy.callCount).to.equal(4);
        });

        it('should reject pending open() promises when underlying channel closes', async () => {
            const pipe = new ChannelPipe();
            const leftMultiplexer = new ChannelMultiplexer(pipe.left);
            // Don't create a right multiplexer, so no AckOpen will arrive

            const openPromise = leftMultiplexer.open('test');

            // Close the underlying channel
            pipe.left.onCloseEmitter.fire({ reason: 'test close' });

            // The open promise should reject, not hang forever
            try {
                await openPromise;
                assert.fail('Expected open() promise to be rejected');
            } catch (err) {
                expect(err).to.be.instanceOf(Error);
                expect((err as Error).message).to.contain('test close');
            }
        });

        it('should fire onClose on sub-channels when underlying channel closes', async () => {
            const pipe = new ChannelPipe();
            const leftMultiplexer = new ChannelMultiplexer(pipe.left);
            const rightMultiplexer = new ChannelMultiplexer(pipe.right);

            const leftChannel = await leftMultiplexer.open('test');
            const rightChannel = rightMultiplexer.getOpenChannel('test');
            assert.isDefined(rightChannel);

            const leftCloseSpy = sinon.spy();
            leftChannel.onClose(leftCloseSpy);

            // Close the underlying channel from the remote side
            pipe.left.onCloseEmitter.fire({ reason: 'underlying closed' });

            expect(leftCloseSpy.called).to.be.true;
        });

        it('should deliver Data and Close messages sent in the same batch as AckOpen', async () => {
            const pipe = new ChannelPipe();
            const leftMultiplexer = new ChannelMultiplexer(pipe.left);
            // Don't create a right multiplexer to avoid AckOpen arriving synchronously;
            // the test will send the acknowledgement in a later macrotask, as a real transport does.

            const open = leftMultiplexer.open('test');

            const received: string[] = [];
            const closed = new Promise<void>(resolve => {
                open.then(channel => {
                    channel.onMessage(provider => received.push(provider().readString()));
                    channel.onClose(() => resolve());
                });
            });

            await wait(0); // delay sending AckOpen to a separate macrotask to simulate a real transport

            // Send data and close the channel from the remote side in the same transport batch as
            // the acknowledgement of the open, i.e. before the continuation of the local open() has
            // run and installed its listeners on the channel.
            const fireFrame = (type: MessageTypes, id: string, payload?: string): void => {
                const buffer = new Uint8ArrayWriteBuffer();
                buffer.writeUint8(type).writeString(id);
                if (payload) {
                    buffer.writeString(payload);
                }
                pipe.left.onMessageEmitter.fire(() => new Uint8ArrayReadBuffer(buffer.getCurrentContents()));
            };
            fireFrame(MessageTypes.AckOpen, 'test');
            fireFrame(MessageTypes.Data, 'test', 'payload');
            fireFrame(MessageTypes.Close, 'test');

            await Promise.race([closed, timeoutReject(1000, 'Timed out waiting for the channel to close')]);
            expect(received).to.deep.equal(['payload']);
        });
    });

    describe('Channel close event ordering', () => {
        it('should not deliver onClose after close() has been called', () => {
            const channel = new ForwardingChannel('test', () => { }, () => new Uint8ArrayWriteBuffer());

            const closeSpy = sinon.spy();
            channel.onClose(closeSpy);

            // Bug pattern: close() first (disposes emitters), then fire (no-op)
            channel.close();
            channel.onCloseEmitter.fire({ reason: 'too late' });

            // The listener should not be called because close() already disposed the emitter
            expect(closeSpy.called).to.be.false;
        });

        it('should deliver onClose when fired before close()', () => {
            const channel = new ForwardingChannel('test', () => { }, () => new Uint8ArrayWriteBuffer());

            const closeSpy = sinon.spy();
            channel.onClose(closeSpy);

            // Correct pattern: fire first, then close
            channel.onCloseEmitter.fire({ reason: 'proper close' });
            channel.close();

            expect(closeSpy.called).to.be.true;
        });
    });

    describe('RPC protocol with write buffer overflow', () => {
        it('should reject the promise when commit fails due to buffer overflow', async () => {
            // Simulate a channel whose write buffer throws on commit (e.g. SocketWriteBuffer overflow)
            const channel = new ForwardingChannel('test', () => { }, () => {
                const buffer = new Uint8ArrayWriteBuffer();
                buffer.onCommit(() => {
                    throw new Error('Max disconnected buffer size exceeded');
                });
                return buffer;
            });

            const protocol = new RpcProtocol(channel, undefined, { mode: 'clientOnly' });

            // sendRequest should return a rejected promise, not throw synchronously
            const promise = protocol.sendRequest('testMethod', []);

            try {
                await promise;
                assert.fail('Expected promise to be rejected');
            } catch (err) {
                expect(err).to.be.instanceOf(Error);
                expect((err as Error).message).to.contain('buffer size exceeded');
            }
        });

        it('should not leak pending requests when commit fails', async () => {
            const channel = new ForwardingChannel('test', () => { }, () => {
                const buffer = new Uint8ArrayWriteBuffer();
                buffer.onCommit(() => {
                    throw new Error('Max disconnected buffer size exceeded');
                });
                return buffer;
            });

            const protocol = new RpcProtocol(channel, undefined, { mode: 'clientOnly' });

            // sendRequest should return a rejected promise and clean up pendingRequests
            try {
                await protocol.sendRequest('testMethod', []);
            } catch {
                // expected: the promise is rejected due to buffer overflow
            }

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            expect((protocol as any).pendingRequests.size).to.equal(0);
        });
    });

    describe('RPC protocol cancellation', () => {
        it('should cancel the token of a request still being handled when the channel closes', async () => {
            const pipe = new ChannelPipe();
            const handling = new Deferred<CancellationToken>();
            new RpcProtocol(pipe.right, (_method, args) => {
                const requestToken: CancellationToken = args[args.length - 1];
                handling.resolve(requestToken);
                return new Promise(resolve => requestToken.onCancellationRequested(resolve));
            });
            const client = new RpcProtocol(pipe.left, undefined, { mode: 'clientOnly' });

            client.sendRequest('longRunning', [new CancellationTokenSource().token]).catch(() => { });
            const token = await handling.promise;
            expect(token.isCancellationRequested).to.be.false;

            pipe.right.onCloseEmitter.fire({ reason: 'connection lost' });

            expect(token.isCancellationRequested).to.be.true;
        });
    });
});
