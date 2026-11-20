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
import type { OnBeforeSendHeadersListenerDetails, OnHeadersReceivedListenerDetails, Session } from '../../electron-shared/electron/index.cjs';
import { APP_ORIGIN } from './app-scheme.js';
import { ElectronAppSchemeServiceImpl } from './electron-app-scheme-service.js';

const BACKEND_URL = 'http://localhost:3000/some/resource';

/** Exposes the request bridging of the service, which is not reachable without an Electron session otherwise. */
class TestElectronAppSchemeService extends ElectronAppSchemeServiceImpl {
    override isFrontendCrossOriginRequest(details: { initiatorOrigin?: string, url: string }): boolean {
        return super.isFrontendCrossOriginRequest(details);
    }
    override addBackendCorsHeaders(details: OnHeadersReceivedListenerDetails): { responseHeaders?: Record<string, string[]>, statusLine?: string } {
        return super.addBackendCorsHeaders(details);
    }
    override bridgeBackendRequests(electronSession: Session): void {
        super.bridgeBackendRequests(electronSession);
    }
    override storageMigrationScript(entries: [string, string][]): string {
        return super.storageMigrationScript(entries);
    }
}

function request(id: number, requestHeaders: Record<string, string>, method = 'GET', url = BACKEND_URL): OnBeforeSendHeadersListenerDetails {
    return { id, url, method, requestHeaders, initiatorOrigin: APP_ORIGIN } as unknown as OnBeforeSendHeadersListenerDetails;
}

function response(id: number, responseHeaders?: Record<string, string[]>): OnHeadersReceivedListenerDetails {
    return { id, url: BACKEND_URL, responseHeaders } as unknown as OnHeadersReceivedListenerDetails;
}

describe('ElectronAppSchemeServiceImpl', () => {

    let service: TestElectronAppSchemeService;

    beforeEach(() => {
        service = new TestElectronAppSchemeService();
    });

    describe('isFrontendCrossOriginRequest', () => {

        it('accepts HTTP(S) requests of the frontend', () => {
            expect(service.isFrontendCrossOriginRequest({ initiatorOrigin: APP_ORIGIN, url: 'http://localhost:3000/x' })).to.be.true;
            expect(service.isFrontendCrossOriginRequest({ initiatorOrigin: APP_ORIGIN, url: 'https://example.com/x' })).to.be.true;
        });

        it('rejects requests of other origins or to other schemes', () => {
            expect(service.isFrontendCrossOriginRequest({ initiatorOrigin: 'http://localhost:3000', url: BACKEND_URL })).to.be.false;
            expect(service.isFrontendCrossOriginRequest({ url: BACKEND_URL })).to.be.false;
            expect(service.isFrontendCrossOriginRequest({ initiatorOrigin: APP_ORIGIN, url: `${APP_ORIGIN}/bundle.js` })).to.be.false;
            expect(service.isFrontendCrossOriginRequest({ initiatorOrigin: APP_ORIGIN, url: 'ws://localhost:3000/socket' })).to.be.false;
        });
    });

    describe('trackBackendRequest', () => {

        it('ignores requests of other origins or to other schemes', () => {
            service.trackBackendRequest({ ...request(1, {}), initiatorOrigin: 'http://localhost:3000' } as OnBeforeSendHeadersListenerDetails);
            service.trackBackendRequest(request(2, {}, 'GET', 'ws://localhost:3000/socket'));
            expect(service.addBackendCorsHeaders(response(1, {}))).to.deep.equal({});
            expect(service.addBackendCorsHeaders(response(2, {}))).to.deep.equal({});
        });
    });

    describe('addBackendCorsHeaders', () => {

        it('leaves responses to requests that are not backend requests alone', () => {
            expect(service.addBackendCorsHeaders(response(1, { 'Content-Type': ['text/plain'] }))).to.deep.equal({});
        });

        it('allows the frontend origin in the response to a backend request', () => {
            service.trackBackendRequest(request(1, {}));
            const result = service.addBackendCorsHeaders(response(1, {
                'Content-Type': ['text/plain'],
                'access-control-allow-origin': ['*']
            }));
            expect(result).to.deep.equal({
                responseHeaders: {
                    'Content-Type': ['text/plain'],
                    'Access-Control-Allow-Origin': [APP_ORIGIN],
                    'Access-Control-Allow-Credentials': ['true']
                }
            });
        });

        it('treats an OPTIONS request without a requested method as a plain request', () => {
            service.trackBackendRequest(request(1, {}, 'OPTIONS'));
            const result = service.addBackendCorsHeaders(response(1));
            expect(result.statusLine).to.be.undefined;
            expect(result.responseHeaders).to.not.have.property('Access-Control-Allow-Methods');
        });

        it('answers a preflight as successful, with the requested headers, whatever their casing', () => {
            service.trackBackendRequest(request(1, {
                'access-control-request-method': 'PUT',
                'Access-Control-Request-Headers': 'x-custom'
            }, 'OPTIONS'));
            const result = service.addBackendCorsHeaders(response(1, {}));
            expect(result.statusLine).to.equal('HTTP/1.1 204 No Content');
            expect(result.responseHeaders!['Access-Control-Allow-Origin']).to.deep.equal([APP_ORIGIN]);
            expect(result.responseHeaders!['Access-Control-Allow-Methods']).to.have.lengthOf(1);
            expect(result.responseHeaders!['Access-Control-Allow-Methods'][0]).to.include('PUT');
            expect(result.responseHeaders!['Access-Control-Allow-Headers']).to.deep.equal(['x-custom']);
        });

        it('omits the allowed headers of a preflight that requests none', () => {
            service.trackBackendRequest(request(1, { 'Access-Control-Request-Method': 'DELETE' }, 'OPTIONS'));
            const result = service.addBackendCorsHeaders(response(1, {}));
            expect(result.statusLine).to.equal('HTTP/1.1 204 No Content');
            expect(result.responseHeaders).to.not.have.property('Access-Control-Allow-Headers');
        });

        it('forgets a backend request once it is answered', () => {
            service.trackBackendRequest(request(1, {}));
            service.addBackendCorsHeaders(response(1, {}));
            expect(service.addBackendCorsHeaders(response(1, {}))).to.deep.equal({});
        });
    });

    describe('bridgeBackendRequests', () => {

        type HeadersReceived = (details: OnHeadersReceivedListenerDetails, callback: (response: object) => void) => void;
        type ErrorOccurred = (details: { id: number }) => void;

        let headersReceived: HeadersReceived;
        let errorOccurred: ErrorOccurred;
        let beforeSendHeadersRegistered: boolean;

        beforeEach(() => {
            beforeSendHeadersRegistered = false;
            const electronSession = {
                webRequest: {
                    onBeforeSendHeaders: () => beforeSendHeadersRegistered = true,
                    onHeadersReceived: (listener: HeadersReceived) => headersReceived = listener,
                    onErrorOccurred: (listener: ErrorOccurred) => errorOccurred = listener
                }
            } as unknown as Session;
            service.bridgeBackendRequests(electronSession);
        });

        const receiveHeaders = (details: OnHeadersReceivedListenerDetails): Promise<object> =>
            new Promise(resolve => headersReceived(details, resolve));

        it('leaves the request headers to the security token service', () => {
            expect(beforeSendHeadersRegistered).to.be.false;
        });

        it('adds the CORS headers to the response to a tracked backend request of the frontend', async () => {
            service.trackBackendRequest(request(1, {}));
            const result = await receiveHeaders(response(1, {})) as { responseHeaders: Record<string, string[]> };
            expect(result.responseHeaders['Access-Control-Allow-Origin']).to.deep.equal([APP_ORIGIN]);
        });

        it('passes responses to other requests through unchanged', async () => {
            expect(await receiveHeaders(response(1, {}))).to.deep.equal({});
        });

        it('forgets a backend request that fails', async () => {
            service.trackBackendRequest(request(1, {}));
            errorOccurred({ id: 1 });
            expect(await receiveHeaders(response(1, {}))).to.deep.equal({});
        });
    });

    describe('storageMigrationScript', () => {

        /** Runs the script as the migration page would, against the given storage. */
        function runScript(storage: Map<string, string>, entries: [string, string][]): number {
            const localStorage = {
                getItem: (key: string) => storage.get(key),
                setItem: (key: string, value: string) => storage.set(key, value)
            };
            return new Function('localStorage', `return ${service.storageMigrationScript(entries)};`)(localStorage);
        }

        it('copies the entries that the storage does not have', () => {
            const storage = new Map<string, string>();
            const copied = runScript(storage, [['theia:/workspace:layout', '{"version":5}'], ['localeId', 'de']]);
            expect(copied).to.equal(2);
            expect([...storage]).to.deep.equal([['theia:/workspace:layout', '{"version":5}'], ['localeId', 'de']]);
        });

        it('keeps the entries that the storage has already', () => {
            const storage = new Map<string, string>([['localeId', 'fr']]);
            const copied = runScript(storage, [['localeId', 'de'], ['other', 'a "quoted" value\nover two lines']]);
            expect(copied).to.equal(1);
            expect(storage.get('localeId')).to.equal('fr');
            expect(storage.get('other')).to.equal('a "quoted" value\nover two lines');
        });
    });
});
