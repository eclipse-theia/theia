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
import { Socket } from 'socket.io-client';
import { enableJSDOM } from '../../browser/test/jsdom.js';
import { Deferred } from '../../common/promise-util.js';
import { ElectronBackendPortResolver } from './electron-backend-port-resolver.js';
import { ElectronWebSocketConnectionSource } from './electron-ws-connection-source.js';

class FakeSocket {
    readonly io = { opts: {}, on: () => this };
    closed = false;
    on(): this {
        return this;
    }
    connect(): void { }
    close(): void {
        this.closed = true;
    }
}

class TestConnectionSource extends ElectronWebSocketConnectionSource {
    readonly urls: string[] = [];
    readonly sockets: FakeSocket[] = [];
    constructor(resolver: ElectronBackendPortResolver) {
        super();
        Object.assign(this, { backendPortResolver: resolver });
    }
    protected override createWebSocketUrl(path: string): string {
        return `ws://localhost:${new URLSearchParams(location.search).get('port')}${path}`;
    }
    protected override createWebSocket(url: string): Socket {
        this.urls.push(url);
        const socket = new FakeSocket();
        this.sockets.push(socket);
        return socket as unknown as Socket;
    }
}

describe('ElectronWebSocketConnectionSource', () => {

    let disableJSDOM: () => void;
    let port: Deferred<void>;
    let source: TestConnectionSource;

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    beforeEach(() => {
        history.replaceState(undefined, '', '/index.html');
        port = new Deferred<void>();
        source = new TestConnectionSource({ resolve: () => port.promise });
    });

    it('opens the socket once the backend port is resolved', async () => {
        source.openSocket();
        await Promise.resolve();
        expect(source.urls).to.be.empty;

        history.replaceState(undefined, '', '/index.html?port=4242');
        port.resolve();
        await port.promise;
        await Promise.resolve();

        expect(source.urls).to.have.length(1);
        expect(source.urls[0]).to.contain('localhost:4242');
    });

    it('opens no socket when the backend port cannot be resolved', async () => {
        source.openSocket();
        port.reject(new Error('The backend did not start'));
        await port.promise.catch(() => undefined);
        await Promise.resolve();

        expect(source.urls).to.be.empty;
    });

    it('stops before the socket is open', () => {
        source.openSocket();
        expect(() => source.onStop()).not.to.throw();
    });

    it('closes the socket when it stops', async () => {
        source.openSocket();
        port.resolve();
        await port.promise;
        await Promise.resolve();

        source.onStop();

        expect(source.sockets[0].closed).to.be.true;
    });
});
