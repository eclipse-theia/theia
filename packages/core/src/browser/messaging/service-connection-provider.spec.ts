// *****************************************************************************
// Copyright (C) 2026 STMicroelectronics and others.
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
import { Container } from 'inversify';
import * as sinon from 'sinon';
import { Emitter } from '../../common/event.js';
import { Channel, ChannelMultiplexer } from '../../common/message-rpc/channel.js';
import { ChannelPipe } from '../../common/message-rpc/channel.spec.js';
import { wait } from '../../common/promise-util.js';
import { ConnectionSource } from './connection-source.js';
import { ServiceConnectionProvider } from './service-connection-provider.js';

describe('ServiceConnectionProvider', () => {

    let debug: sinon.SinonStub;
    let connections: Emitter<Channel>;
    let provider: ServiceConnectionProvider;
    let opened: Channel[];

    beforeEach(() => {
        // the provider cannot inject a logger, so it reports an interrupted open on the console
        debug = sinon.stub(console, 'debug');
        connections = new Emitter<Channel>();
        const container = new Container();
        container.bind(ConnectionSource).toConstantValue(<ConnectionSource>{ onConnectionDidOpen: connections.event });
        container.bind(ServiceConnectionProvider).toSelf();
        provider = container.get(ServiceConnectionProvider);
        opened = [];
    });

    afterEach(() => {
        debug.restore();
    });

    /** Connects to a backend that holds every channel and then drops the connection. */
    const interrupt = async (): Promise<void> => {
        const connection = new ChannelPipe();
        connections.fire(connection.left);
        await wait(0);
        connection.left.onCloseEmitter.fire({ reason: 'The connection dropped' });
        await wait(0);
    };

    /** Connects to a backend that acknowledges every channel. */
    const connect = async (): Promise<void> => {
        const connection = new ChannelPipe();
        new ChannelMultiplexer(connection.right);
        connections.fire(connection.left);
        await wait(0);
    };

    it('opens a channel again on the next connection when the first open was interrupted', async () => {
        provider.listen('/services/held', (_, channel) => opened.push(channel), true);

        await interrupt();
        expect(opened).to.be.empty;
        sinon.assert.calledOnce(debug);
        expect(debug.firstCall.args[0]).to.equal("Could not open the channel '/services/held', opening it on the next connection:");

        await connect();
        expect(opened).to.have.lengthOf(1);
    });

    it('listens to a channel before the message that the backend writes as the channel opens', async () => {
        const messages: string[] = [];
        provider.listen('/services/replay', (_, channel) => channel.onMessage(message => messages.push(message().readString())), false);

        // The pipe delivers synchronously, as one Socket.IO polling response delivers the acknowledgement and the message.
        const connection = new ChannelPipe();
        new ChannelMultiplexer(connection.right).onDidOpenChannel(({ channel }) => channel.getWriteBuffer().writeString('replay').commit());
        connections.fire(connection.left);
        await wait(0);

        expect(messages).to.deep.equal(['replay']);
    });

    /** Connects to a backend that records what happens on the channels it opens. */
    const connectRecording = async (): Promise<string[]> => {
        const events: string[] = [];
        const connection = new ChannelPipe();
        new ChannelMultiplexer(connection.right).onDidOpenChannel(({ channel }) => {
            events.push('open');
            channel.onMessage(message => events.push(message().readString()));
            channel.onClose(() => events.push('close'));
        });
        connections.fire(connection.left);
        await wait(0);
        return events;
    };

    it('delivers a message that the handler writes as soon as the channel opens', async () => {
        provider.listen('/services/request', (_, channel) => channel.getWriteBuffer().writeString('request').commit(), false);

        expect(await connectRecording()).to.deep.equal(['open', 'request']);
    });

    it('delivers the close of a channel that the handler closes as soon as the channel opens', async () => {
        provider.listen('/services/closed', (_, channel) => channel.close(), false);

        expect(await connectRecording()).to.deep.equal(['open', 'close']);
    });

    /**
     * Connects to a backend that writes the given messages as a channel opens, replies 'current' to a 'request'
     * and closes the channel on a 'close' request.
     */
    const connectReplying = async (...messagesOnOpen: string[]): Promise<void> => {
        const connection = new ChannelPipe();
        new ChannelMultiplexer(connection.right).onDidOpenChannel(({ channel }) => {
            channel.onMessage(message => {
                const request = message().readString();
                if (request === 'request') {
                    channel.getWriteBuffer().writeString('current').commit();
                } else if (request === 'close') {
                    channel.close();
                }
            });
            messagesOnOpen.forEach(message => channel.getWriteBuffer().writeString(message).commit());
        });
        connections.fire(connection.left);
        await wait(0);
    };

    it('delivers the reply to a message that the handler writes after what the backend wrote as the channel opened', async () => {
        const messages: string[] = [];
        provider.listen('/services/snapshot', (_, channel) => {
            channel.onMessage(message => messages.push(message().readString()));
            channel.getWriteBuffer().writeString('request').commit();
        }, false);

        await connectReplying('snapshot');

        expect(messages).to.deep.equal(['snapshot', 'current']);
    });

    it('delivers the reply to a message sent while the first of the held messages is handled after the others', async () => {
        const events: string[] = [];
        provider.listen('/services/snapshots', (_, channel) => {
            channel.onMessage(message => {
                const data = message().readString();
                events.push(data);
                if (data === 'snapshot') {
                    channel.getWriteBuffer().writeString('request').commit();
                    channel.getWriteBuffer().writeString('close').commit();
                }
            });
            channel.onClose(() => events.push('close'));
        }, false);

        await connectReplying('snapshot', 'snapshot2');

        expect(events).to.deep.equal(['snapshot', 'snapshot2', 'current', 'close']);
    });

    it('does not announce another open when an interrupted open is not to be repeated', async () => {
        provider.listen('/services/once', (_, channel) => opened.push(channel), false);

        await interrupt();
        sinon.assert.calledOnce(debug);
        expect(debug.firstCall.args[0]).to.equal("Could not open the channel '/services/once':");

        await connect();
        expect(opened).to.be.empty;
    });
});
