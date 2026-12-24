// *****************************************************************************
// Copyright (C) 2026 Ammad Tehseen Khan and others.
//
// This program and the accompanying materials are made available under the
// terms of the Eclipse Public License v. 2.0 which is available at
// https://www.eclipse.org/legal/epl-2.0.
//
// SPDX-License-Identifier: EPL-2.0 OR GPL-2.0-only WITH Classpath-exception-2.0
// *****************************************************************************

import { expect } from 'chai';
import * as fs from 'fs';
import * as vm from 'vm';

const HOST = fs.readFileSync(new URL('../../../../../src/main/browser/webview/pre/host.js', import.meta.url), 'utf8');

interface HostMessage {
    channel: string;
    data?: unknown;
}

function startHost(serviceWorker: object | undefined): { ready: Promise<void>, messages: HostMessage[] } {
    const messages: HostMessage[] = [];
    const parent = { postMessage: (message: HostMessage) => messages.push(message) };
    Object.assign(parent, { parent });
    let ready: Promise<void> | undefined;
    const window = {
        parent,
        frames: [],
        addEventListener: () => { },
        createWebviewManager: (host: { ready: Promise<void> }) => ready = host.ready
    };
    vm.runInNewContext(HOST, {
        window,
        document: { location: { search: '?id=preview' } },
        navigator: { serviceWorker },
        console: { error: () => { } }
    });
    if (!ready) {
        throw new Error('The host created no webview manager');
    }
    return { ready, messages };
}

describe('webview host', () => {

    it('becomes ready and reports the error when the service worker cannot be registered', async () => {
        const { ready, messages } = startHost({
            register: () => Promise.reject(new Error('An SSL certificate error occurred')),
            ready: new Promise(() => { }),
            addEventListener: () => { }
        });

        await ready;

        expect(messages.map(({ channel, data }) => ({ channel, data }))).to.deep.equal([
            { channel: 'service-worker-error', data: 'Error: An SSL certificate error occurred' }
        ]);
    });

    it('becomes ready without an error when the service worker answers with the expected version', async () => {
        const listeners = new Set<(event: { data: object }) => void>();
        const active = {
            postMessage: () => listeners.forEach(listener => listener({ data: { channel: 'version', version: 2 } }))
        };
        const { ready, messages } = startHost({
            register: async () => ({ active }),
            ready: Promise.resolve({ active }),
            addEventListener: (_type: string, listener: (event: { data: object }) => void) => listeners.add(listener),
            removeEventListener: (_type: string, listener: (event: { data: object }) => void) => listeners.delete(listener)
        });

        await ready;

        expect(messages).to.be.empty;
    });
});
