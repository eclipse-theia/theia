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
import { enableJSDOM } from './test/jsdom.js';
import { Deferred } from '../common/promise-util.js';
import type { FrontendApplication as FrontendApplicationType } from './frontend-application.js';
import type { FrontendApplicationContribution } from './frontend-application-contribution.js';
import type { BackendEndpointResolver } from './backend-endpoint-resolver.js';

describe('FrontendApplication', () => {

    let disableJSDOM: () => void;
    let FrontendApplication: typeof FrontendApplicationType;

    before(async () => {
        disableJSDOM = enableJSDOM();
        ({ FrontendApplication } = await import('./frontend-application.js'));
    });
    after(() => disableJSDOM());

    function createApplication(started: string[], resolver?: BackendEndpointResolver): { startContributions(): Promise<void> } {
        const contribution: FrontendApplicationContribution = {
            initialize: () => { started.push('initialize'); },
            onStart: () => { started.push('onStart'); }
        };
        const onStart = () => { started.push('registries'); };
        const application = new FrontendApplication(
            { onStart } as never, { onStart } as never, { onStart } as never, {} as never,
            { getContributions: () => [contribution] }, {} as never, {} as never);
        Object.assign(application, {
            stopwatch: { startAsync: (_name: string, _message: string, fn: () => unknown) => Promise.resolve(fn()) },
            logger: { error: () => undefined },
            backendEndpointResolver: resolver
        });
        return application as unknown as { startContributions(): Promise<void> };
    }

    it('starts the contributions once the backend endpoint is resolved', async () => {
        const started: string[] = [];
        const endpoint = new Deferred<void>();
        const starting = createApplication(started, { resolve: () => endpoint.promise }).startContributions();
        await new Promise(resolve => setTimeout(resolve));
        expect(started).to.be.empty;

        endpoint.resolve();
        await starting;

        expect(started).to.deep.equal(['initialize', 'registries', 'registries', 'registries', 'onStart']);
    });

    it('starts the contributions at once without a backend endpoint resolver', async () => {
        const started: string[] = [];
        await createApplication(started).startContributions();
        expect(started).to.deep.equal(['initialize', 'registries', 'registries', 'registries', 'onStart']);
    });

    it('does not start the contributions when the backend endpoint cannot be resolved', async () => {
        const started: string[] = [];
        const failure = new Error('The backend did not start');
        const starting = createApplication(started, { resolve: () => Promise.reject(failure) }).startContributions();
        let reason: unknown;
        await starting.catch(error => reason = error);
        expect(reason).to.equal(failure);
        expect(started).to.be.empty;
    });
});
