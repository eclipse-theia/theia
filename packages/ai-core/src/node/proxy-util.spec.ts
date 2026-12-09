// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH.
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
import * as http from 'http';
import * as net from 'net';
import { createProxyFetch, getProxyUrl } from './proxy-util.js';

const proxyEnvVariables = ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'no_proxy', 'NO_PROXY'];

describe('createProxyFetch', () => {
    /** A host that is not a loopback host, the proxy tunnels it to the target server. */
    const proxiedHost = 'example.test';
    const savedEnv: Record<string, string | undefined> = {};
    let target: http.Server;
    let proxy: http.Server;
    let targetPort: number;
    let proxyURL: string;
    /** The `host:port` of each CONNECT request the proxy received. */
    let tunnels: string[];

    before(async () => {
        // requests to `/slow` are never answered
        target = http.createServer((req, res) => req.url === '/slow' ? undefined : res.end('ok'));
        proxy = http.createServer();
        proxy.on('connect', (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
            tunnels.push(req.url!);
            const upstream = net.connect(targetPort, '127.0.0.1', () => {
                socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
                upstream.write(head);
                upstream.pipe(socket);
                socket.pipe(upstream);
            });
            upstream.on('error', () => socket.destroy());
            socket.on('error', () => upstream.destroy());
        });
        targetPort = await listen(target);
        proxyURL = `http://127.0.0.1:${await listen(proxy)}`;
    });

    after(() => {
        target.closeAllConnections();
        proxy.closeAllConnections();
        target.close();
        proxy.close();
    });

    beforeEach(() => {
        tunnels = [];
        for (const key of proxyEnvVariables) {
            savedEnv[key] = process.env[key];
            delete process.env[key];
        }
    });

    afterEach(() => {
        for (const key of proxyEnvVariables) {
            if (savedEnv[key] !== undefined) {
                process.env[key] = savedEnv[key];
            } else {
                delete process.env[key];
            }
        }
    });

    it('should return undefined when no proxy is configured', () => {
        expect(createProxyFetch()).to.be.undefined;
    });

    it('should use the given proxy', async () => {
        const response = await createProxyFetch(proxyURL)!(`http://${proxiedHost}/`);
        expect(await response.text()).to.equal('ok');
        expect(tunnels).to.deep.equal([`${proxiedHost}:80`]);
    });

    it('should use the proxy of the environment variables when no proxy is given', async () => {
        process.env.HTTP_PROXY = proxyURL;
        const response = await createProxyFetch()!(`http://${proxiedHost}/`);
        expect(await response.text()).to.equal('ok');
        expect(tunnels).to.deep.equal([`${proxiedHost}:80`]);
    });

    it('should bypass the proxy for the noProxy hosts', async () => {
        const proxyFetch = createProxyFetch(proxyURL, { noProxy: [proxiedHost] })!;
        // the request fails without the proxy because the host does not resolve
        await proxyFetch(`http://${proxiedHost}/`).catch(() => undefined);
        expect(tunnels).to.be.empty;
    });

    it('should bypass the proxy for the hosts of the NO_PROXY environment variable when no noProxy hosts are given', async () => {
        process.env.NO_PROXY = proxiedHost;
        await createProxyFetch(proxyURL)!(`http://${proxiedHost}/`).catch(() => undefined);
        expect(tunnels).to.be.empty;
    });

    it('should return a fetch function when only a request timeout is given', () => {
        expect(createProxyFetch(undefined, { requestTimeout: 1000 })).to.be.a('function');
        expect(createProxyFetch(undefined, 1000)).to.be.a('function');
    });

    it('should apply the request timeout without a proxy', async () => {
        const error = await createProxyFetch(undefined, { requestTimeout: 100 })!(`http://127.0.0.1:${targetPort}/slow`).catch(e => e);
        expect(error).to.be.instanceOf(Error);
    });

    it('should apply the request timeout to proxied requests', async () => {
        const error = await createProxyFetch(proxyURL, { requestTimeout: 100 })!(`http://${proxiedHost}/slow`).catch(e => e);
        expect(error).to.be.instanceOf(Error);
        expect(tunnels).to.deep.equal([`${proxiedHost}:80`]);
    });
});

async function listen(server: http.Server): Promise<number> {
    await new Promise<void>(resolve => server.listen(0, resolve));
    return (server.address() as net.AddressInfo).port;
}

describe('getProxyUrl', () => {
    const savedEnv: Record<string, string | undefined> = {};
    const envVars = proxyEnvVariables;

    beforeEach(() => {
        for (const key of envVars) {
            savedEnv[key] = process.env[key];
            delete process.env[key];
        }
    });

    afterEach(() => {
        for (const key of envVars) {
            if (savedEnv[key] !== undefined) {
                process.env[key] = savedEnv[key];
            } else {
                delete process.env[key];
            }
        }
    });

    it('should return settingsProxy when provided', () => {
        expect(getProxyUrl('http://example.com', 'http://settings-proxy:8080')).to.equal('http://settings-proxy:8080');
    });

    it('should return undefined when no proxy is configured', () => {
        expect(getProxyUrl('http://example.com')).to.be.undefined;
    });

    it('should return undefined when targetUrl is undefined and no settingsProxy', () => {
        expect(getProxyUrl(undefined)).to.be.undefined;
    });

    it('should return undefined when targetUrl is not parseable', () => {
        expect(getProxyUrl('not-a-url')).to.be.undefined;
    });

    it('should resolve http_proxy for http URLs', () => {
        process.env.http_proxy = 'http://http-proxy:3128';
        expect(getProxyUrl('http://example.com')).to.equal('http://http-proxy:3128');
    });

    it('should resolve HTTP_PROXY for http URLs when http_proxy is not set', () => {
        process.env.HTTP_PROXY = 'http://HTTP-PROXY:3128';
        expect(getProxyUrl('http://example.com')).to.equal('http://HTTP-PROXY:3128');
    });

    (process.platform === 'win32' ? it.skip : it)('should prefer http_proxy over HTTP_PROXY for http URLs', () => {
        process.env.http_proxy = 'http://lower-proxy:3128';
        process.env.HTTP_PROXY = 'http://upper-proxy:3128';
        expect(getProxyUrl('http://example.com')).to.equal('http://lower-proxy:3128');
    });

    it('should resolve https_proxy for https URLs', () => {
        process.env.https_proxy = 'http://https-proxy:3128';
        expect(getProxyUrl('https://example.com')).to.equal('http://https-proxy:3128');
    });

    it('should fall back to http_proxy for https URLs', () => {
        process.env.http_proxy = 'http://http-proxy:3128';
        expect(getProxyUrl('https://example.com')).to.equal('http://http-proxy:3128');
    });

    it('should prefer https_proxy over http_proxy for https URLs', () => {
        process.env.https_proxy = 'http://https-proxy:3128';
        process.env.http_proxy = 'http://http-proxy:3128';
        expect(getProxyUrl('https://example.com')).to.equal('http://https-proxy:3128');
    });

    it('should resolve HTTPS_PROXY for https URLs', () => {
        process.env.HTTPS_PROXY = 'http://HTTPS-PROXY:3128';
        expect(getProxyUrl('https://example.com')).to.equal('http://HTTPS-PROXY:3128');
    });

    (process.platform === 'win32' ? it.skip : it)('should follow https resolution order: https_proxy > HTTPS_PROXY > http_proxy > HTTP_PROXY', () => {
        process.env.HTTP_PROXY = 'http://HTTP-PROXY:3128';
        expect(getProxyUrl('https://example.com')).to.equal('http://HTTP-PROXY:3128');

        process.env.http_proxy = 'http://http-proxy:3128';
        expect(getProxyUrl('https://example.com')).to.equal('http://http-proxy:3128');

        process.env.HTTPS_PROXY = 'http://HTTPS-PROXY:3128';
        expect(getProxyUrl('https://example.com')).to.equal('http://HTTPS-PROXY:3128');

        process.env.https_proxy = 'http://https-proxy:3128';
        expect(getProxyUrl('https://example.com')).to.equal('http://https-proxy:3128');
    });

    it('should bypass proxy when no_proxy matches', () => {
        process.env.http_proxy = 'http://proxy:3128';
        process.env.no_proxy = 'example.com';
        expect(getProxyUrl('http://example.com')).to.be.undefined;
    });

    it('should bypass proxy when NO_PROXY matches', () => {
        process.env.http_proxy = 'http://proxy:3128';
        process.env.NO_PROXY = 'example.com';
        expect(getProxyUrl('http://example.com')).to.be.undefined;
    });

    (process.platform === 'win32' ? it.skip : it)('should prefer no_proxy over NO_PROXY', () => {
        process.env.http_proxy = 'http://proxy:3128';
        process.env.no_proxy = 'example.com';
        process.env.NO_PROXY = 'other.com';
        expect(getProxyUrl('http://example.com')).to.be.undefined;
        expect(getProxyUrl('http://other.com')).to.equal('http://proxy:3128');
    });

    it('should not bypass proxy when no_proxy does not match', () => {
        process.env.http_proxy = 'http://proxy:3128';
        process.env.no_proxy = 'other.com';
        expect(getProxyUrl('http://example.com')).to.equal('http://proxy:3128');
    });

    it('should bypass proxy even when settingsProxy is provided', () => {
        process.env.no_proxy = 'example.com';
        expect(getProxyUrl('http://example.com', 'http://settings-proxy:8080')).to.be.undefined;
    });

    it('should bypass proxy with NO_PROXY (uppercase) when settingsProxy is provided', () => {
        process.env.NO_PROXY = 'example.com';
        expect(getProxyUrl('http://example.com', 'http://settings-proxy:8080')).to.be.undefined;
    });
});
