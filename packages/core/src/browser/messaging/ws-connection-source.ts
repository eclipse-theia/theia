// *****************************************************************************
// Copyright (C) 2023 STMicroelectronics and others.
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

// Manages the socket the frontend logger's RPC rides on, so logging through an ILogger here
// would be circular.
/* eslint-disable @theia/named-logger-check */

import { Emitter, Event } from '../../common/event.js';
import { ConnectionSource } from './connection-source.js';
import { Socket, io } from 'socket.io-client';
import { Endpoint } from '../endpoint.js';
import { AbstractChannel, Channel, ForwardingChannel } from '../../common/message-rpc/channel.js';
import { Uint8ArrayReadBuffer, Uint8ArrayWriteBuffer } from '../../common/message-rpc/uint8-array-message-buffer.js';
import { inject, injectable, postConstruct } from 'inversify';
import { FrontendIdProvider } from './frontend-id-provider.js';
import { FrontendApplicationConfigProvider } from '../frontend-application-config-provider.js';
import { SocketWriteBuffer } from '../../common/messaging/socket-write-buffer.js';
import { ConnectionManagementMessages } from '../../common/messaging/connection-management.js';
import { servicesPath } from '../../common/messaging/handler.js';
import { Disposable, DisposableCollection } from '../../common/disposable.js';

@injectable()
export class WebSocketConnectionSource implements ConnectionSource {
    static readonly NO_CONNECTION = '<none>';

    @inject(FrontendIdProvider)
    protected readonly frontendIdProvider: FrontendIdProvider;

    @inject(SocketWriteBuffer)
    protected readonly writeBuffer: SocketWriteBuffer;

    private _socket: Socket;
    get socket(): Socket {
        return this._socket;
    }

    protected currentChannel: AbstractChannel;
    /** Whether the socket has connected at least once since it was opened. */
    protected everConnected = false;

    protected readonly onConnectionDidOpenEmitter: Emitter<Channel> = new Emitter();
    get onConnectionDidOpen(): Event<Channel> {
        return this.onConnectionDidOpenEmitter.event;
    }

    protected readonly onSocketDidOpenEmitter: Emitter<void> = new Emitter();
    get onSocketDidOpen(): Event<void> {
        return this.onSocketDidOpenEmitter.event;
    }

    protected readonly onSocketDidCloseEmitter: Emitter<void> = new Emitter();
    get onSocketDidClose(): Event<void> {
        return this.onSocketDidCloseEmitter.event;
    }

    protected readonly onIncomingMessageActivityEmitter: Emitter<void> = new Emitter();
    get onIncomingMessageActivity(): Event<void> {
        return this.onIncomingMessageActivityEmitter.event;
    }

    constructor() {
    }

    @postConstruct()
    openSocket(): void {
        const url = this.createWebSocketUrl(servicesPath);
        this._socket = this.createWebSocket(url);

        this._socket.on('connect', () => {
            this.everConnected = true;
            this.onSocketDidOpenEmitter.fire();
            this.handleSocketConnected();
        });
        this._socket.on('connect_error', () => this.handleConnectFailure());
        this._socket.io.on('reconnect_attempt', () => this.handleConnectFailure());

        this._socket.on('disconnect', () => {
            this.onSocketDidCloseEmitter.fire();
        });

        this._socket.on('error', reason => {
            if (this.currentChannel) {
                this.currentChannel.onErrorEmitter.fire(reason);
            };
        });
        this._socket.connect();
    }

    /**
     * `tryAllTransports` makes the client fall back to long-polling only when the WebSocket transport reports an
     * error. A WebSocket that a proxy accepts and then drops, or that hangs until the connection times out, does
     * not report one, and every reconnection would start over with the WebSocket. So once connecting has failed
     * before it ever succeeded, drop the preference for the WebSocket and let the client use its default order,
     * long-polling first with an upgrade to the WebSocket, from the next attempt on.
     */
    protected handleConnectFailure(): void {
        if (!this.everConnected) {
            this._socket.io.opts.transports = undefined;
        }
    }

    protected negogiateReconnect(): void {
        const reconnectListener = (hasConnection: boolean) => {
            this._socket.off(ConnectionManagementMessages.RECONNECT, reconnectListener);
            if (hasConnection) {
                console.info(`reconnect succeeded on ${this.socket.id}`);
                this.writeBuffer!.flush(this.socket);
            } else {
                if (FrontendApplicationConfigProvider.get().reloadOnReconnect) {
                    window.location.reload(); // this might happen in the preload module, when we have no window service yet
                } else {
                    console.info(`reconnect failed on ${this.socket.id}`);
                    this.currentChannel.onCloseEmitter.fire({ reason: 'reconnecting channel' });
                    this.currentChannel.close();
                    this.writeBuffer.drain();
                    this.socket.disconnect();
                    this.socket.connect();
                    this.negotiateInitialConnect();
                }
            }
        };
        this._socket.on(ConnectionManagementMessages.RECONNECT, reconnectListener);
        console.info(`sending reconnect on ${this.socket.id}`);
        this._socket.emit(ConnectionManagementMessages.RECONNECT, this.frontendIdProvider.getId());
    }

    protected negotiateInitialConnect(): void {
        const initialConnectListener = () => {
            console.info(`initial connect received on ${this.socket.id}`);

            this._socket.off(ConnectionManagementMessages.INITIAL_CONNECT, initialConnectListener);
            this.connectNewChannel();
        };
        this._socket.on(ConnectionManagementMessages.INITIAL_CONNECT, initialConnectListener);
        console.info(`sending initial connect on ${this.socket.id}`);

        this._socket.emit(ConnectionManagementMessages.INITIAL_CONNECT, this.frontendIdProvider.getId());
    }

    protected handleSocketConnected(): void {
        if (this.currentChannel) {
            this.negogiateReconnect();
        } else {
            this.negotiateInitialConnect();
        }
    }

    connectNewChannel(): void {
        if (this.currentChannel) {
            this.currentChannel.onCloseEmitter.fire({ reason: 'reconnecting channel' });
            this.currentChannel.close();
        }
        this.writeBuffer.drain();
        this.currentChannel = this.createChannel();
        this.onConnectionDidOpenEmitter.fire(this.currentChannel);
    }

    protected createChannel(): AbstractChannel {
        const toDispose = new DisposableCollection();

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const messageHandler = (data: any) => {
            this.onIncomingMessageActivityEmitter.fire();
            if (this.currentChannel) {
                // In the browser context socketIO receives binary messages as ArrayBuffers.
                // So we have to convert them to a Uint8Array before delegating the message to the read buffer.
                const buffer = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
                this.currentChannel.onMessageEmitter.fire(() => new Uint8ArrayReadBuffer(buffer));
            };
        };
        this._socket.on('message', messageHandler);
        toDispose.push(Disposable.create(() => {
            this.socket.off('message', messageHandler);
        }));

        const channel = new ForwardingChannel('any', () => {
            toDispose.dispose();
        }, () => {
            const result = new Uint8ArrayWriteBuffer();

            result.onCommit(buffer => {
                if (this.socket.connected) {
                    this.socket.send(buffer);
                } else {
                    this.writeBuffer.buffer(buffer);
                }
            });

            return result;
        });
        return channel;
    }

    /**
     * @param path The handler to reach in the backend.
     */
    protected createWebSocketUrl(path: string): string {
        // Since we are using Socket.io, the path should look like the following:
        // proto://domain.com/{path}
        return this.createEndpoint(path).getWebSocketUrl().withPath(path).toString();
    }

    protected createHttpWebSocketUrl(path: string): string {
        return this.createEndpoint(path).getRestUrl().toString();
    }

    protected createEndpoint(path: string): Endpoint {
        return new Endpoint({ path });
    }

    /**
     * Creates a web socket for the given url
     */
    protected createWebSocket(url: string): Socket {
        return io(url, {
            path: this.createSocketIoPath(url),
            transports: this.createSocketIoTransports(),
            tryAllTransports: true,
            reconnection: true,
            reconnectionDelay: 1000,
            reconnectionDelayMax: 10000,
            reconnectionAttempts: Infinity
        });
    }

    /**
     * Path for Socket.io to make its requests to.
     */
    protected createSocketIoPath(url: string): string | undefined {
        if (!Endpoint.isServedByBackend(location)) {
            // The page is not served by the backend (a file or application scheme origin): the backend is at its root.
            return '/socket.io';
        }
        let { pathname } = location;
        if (!pathname.endsWith('/')) {
            pathname += '/';
        }
        return pathname + 'socket.io';
    }

    /**
     * Transports for Socket.io to connect with, in the order in which to try them.
     */
    protected createSocketIoTransports(): string[] {
        if (!Endpoint.isServedByBackend(location)) {
            // The page's origin differs from the backend's: HTTP long-polling would be a cross-origin request
            // without the security token cookie, whereas the WebSocket handshake is not subject to CORS.
            return ['websocket'];
        }
        // Try the WebSocket first instead of socket.io's default of HTTP long-polling followed by an
        // upgrade, which costs several round trips before the first message can be sent. Fall back to
        // long-polling if the WebSocket cannot be established, e.g. because a proxy blocks it.
        return ['websocket', 'polling'];
    }
}
