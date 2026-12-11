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
import type { OnBeforeSendHeadersListenerDetails } from '../../electron-shared/electron/index.cjs';
import { ElectronSecurityToken } from '../electron-common/electron-token.js';
import { APP_ORIGIN } from './app-scheme.js';
import { ElectronSecurityTokenService } from './electron-security-token-service.js';

const PORT = 3000;
const TOKEN: ElectronSecurityToken = { value: 'secret' };
const TOKEN_COOKIE = `${ElectronSecurityToken}=${encodeURIComponent(JSON.stringify(TOKEN))}`;

/** Exposes the handling of a single request, which is not reachable without an Electron session otherwise. */
class TestElectronSecurityTokenService extends ElectronSecurityTokenService {
    override getRequestHeaders(details: OnBeforeSendHeadersListenerDetails, port: number): Record<string, string> {
        return super.getRequestHeaders(details, port);
    }
}

function request(initiatorOrigin: string | undefined, url = `http://localhost:${PORT}/some/resource`,
    requestHeaders: Record<string, string> = {}): OnBeforeSendHeadersListenerDetails {
    return { id: 1, url, method: 'GET', requestHeaders, initiatorOrigin } as unknown as OnBeforeSendHeadersListenerDetails;
}

describe('ElectronSecurityTokenService', () => {

    let service: TestElectronSecurityTokenService;
    let tracked: OnBeforeSendHeadersListenerDetails[];

    beforeEach(() => {
        tracked = [];
        service = new TestElectronSecurityTokenService();
        Object.assign(service, {
            electronSecurityToken: TOKEN,
            appSchemeService: { trackBackendRequest: (details: OnBeforeSendHeadersListenerDetails) => tracked.push(details) }
        });
    });

    it('adds the token to the backend requests of the frontend loaded through the application scheme', () => {
        const details = request(APP_ORIGIN);
        expect(service.getRequestHeaders(details, PORT)).to.deep.equal({ Cookie: TOKEN_COOKIE });
        expect(tracked).to.deep.equal([details]);
    });

    it('adds the token to the backend requests of a frontend loaded from a file', () => {
        expect(service.getRequestHeaders(request('file://'), PORT)).to.deep.equal({ Cookie: TOKEN_COOKIE });
    });

    it('adds the token to same-origin requests and to requests without an initiator', () => {
        const webview = `http://abc.webview.localhost:${PORT}`;
        expect(service.getRequestHeaders(request(webview, `${webview}/index.html`), PORT)).to.deep.equal({ Cookie: TOKEN_COOKIE });
        expect(service.getRequestHeaders(request(undefined), PORT)).to.deep.equal({ Cookie: TOKEN_COOKIE });
    });

    it('appends the token to the cookies of a request and keeps a token that the request has already', () => {
        expect(service.getRequestHeaders(request(APP_ORIGIN, undefined, { Cookie: 'a=b' }), PORT)).to.deep.equal({ Cookie: `a=b; ${TOKEN_COOKIE}` });
        const withToken = { Cookie: `${ElectronSecurityToken}=other` };
        expect(service.getRequestHeaders(request(APP_ORIGIN, undefined, { ...withToken }), PORT)).to.deep.equal(withToken);
    });

    it('neither adds the token to nor tracks the requests of other pages or to other ports', () => {
        expect(service.getRequestHeaders(request('https://example.com'), PORT)).to.deep.equal({});
        expect(service.getRequestHeaders(request(APP_ORIGIN, 'http://localhost:4000/x'), PORT)).to.deep.equal({});
        expect(tracked).to.be.empty;
    });

});
