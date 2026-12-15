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
import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
import { Deferred } from '@theia/core/lib/common/promise-util';
import type { BackendEndpointResolver } from '@theia/core/lib/browser/backend-endpoint-resolver';
import type { WebviewEnvironment as WebviewEnvironmentType } from './webview-environment.js';

describe('WebviewEnvironment', () => {

    let disableJSDOM: () => void;
    let WebviewEnvironment: typeof WebviewEnvironmentType;

    before(async () => {
        disableJSDOM = enableJSDOM();
        ({ WebviewEnvironment } = await import('./webview-environment.js'));
    });
    after(() => disableJSDOM());

    function settled(promise: Promise<unknown>): Promise<boolean> {
        return Promise.race([promise.then(() => true, () => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 10))]);
    }

    function createEnvironment(resolver?: BackendEndpointResolver): WebviewEnvironmentType {
        const environment = new WebviewEnvironment();
        Object.assign(environment, {
            environments: { getValue: async () => ({ name: 'THEIA_WEBVIEW_EXTERNAL_ENDPOINT', value: '{{uuid}}.webview.{{hostname}}' }) },
            backendEndpointResolver: resolver
        });
        (environment as unknown as { init(): void }).init();
        return environment;
    }

    it('takes the host of the backend once its address is resolved', async () => {
        const endpoint = new Deferred<void>();
        const environment = createEnvironment({ resolve: () => endpoint.promise });
        expect(await settled(environment.externalEndpoint())).to.be.false;

        endpoint.resolve();

        expect(await environment.externalEndpoint()).to.equal('http://{{uuid}}.webview.localhost/webview');
    });

    it('takes the host of the backend at once without a backend endpoint resolver', async () => {
        expect(await createEnvironment().externalEndpoint()).to.equal('http://{{uuid}}.webview.localhost/webview');
    });

    it('fails when the address of the backend cannot be resolved', async () => {
        const failure = new Error('The backend did not start');
        const environment = createEnvironment({ resolve: () => Promise.reject(failure) });
        let reason: unknown;
        await environment.externalEndpoint().catch(error => reason = error);
        expect(reason).to.equal(failure);
    });
});
