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
        // not provided by the DOM of the tests
        globalThis.requestAnimationFrame = callback => window.setTimeout(callback);
        ({ FrontendApplication } = await import('./frontend-application.js'));
    });
    after(() => {
        delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
        disableJSDOM();
    });

    /** What the contributions did, in order. */
    let started: string[];
    /** The names of the measurements of the application, in the order in which they started. */
    let measured: string[];

    beforeEach(() => {
        started = [];
        measured = [];
    });

    function createApplication(resolver?: BackendEndpointResolver): { start(): Promise<void> } {
        const contribution: FrontendApplicationContribution = {
            initialize: () => { started.push('initialize'); },
            onStart: () => { started.push('onStart'); }
        };
        const onStart = () => { started.push('registries'); };
        const application = new FrontendApplication(
            { onStart } as never, { onStart } as never, { onStart } as never, {} as never,
            { getContributions: () => [contribution] }, {} as never, {} as never);
        const measurement = { info: () => undefined };
        Object.assign(application, {
            stopwatch: {
                start: () => measurement,
                startAsync: (name: string, _message: string, fn: () => unknown) => {
                    measured.push(name);
                    return Promise.resolve(fn());
                }
            },
            backendStopwatch: { start: () => Promise.resolve(0), stop: () => Promise.resolve() },
            logger: { error: () => undefined },
            backendEndpointResolver: resolver,
            // the workbench itself is not part of these tests
            attachShell: () => undefined,
            attachTooltip: () => undefined,
            initializeLayout: () => Promise.resolve(),
            registerEventListeners: () => undefined
        });
        return application;
    }

    it('starts the contributions once the backend endpoint is resolved', async () => {
        const endpoint = new Deferred<void>();
        const starting = createApplication({ resolve: () => endpoint.promise }).start();
        await new Promise(resolve => setTimeout(resolve));
        expect(started).to.be.empty;

        endpoint.resolve();
        await starting;

        expect(started).to.deep.equal(['initialize', 'registries', 'registries', 'registries', 'onStart']);
    });

    it('measures the wait for the backend endpoint apart from the start of the contributions', async () => {
        const endpoint = new Deferred<void>();
        const starting = createApplication({ resolve: () => endpoint.promise }).start();
        await new Promise(resolve => setTimeout(resolve));
        expect(measured).to.deep.equal(['resolveBackendEndpoint']);

        endpoint.resolve();
        await starting;

        expect(measured[1]).to.equal('startContributions');
    });

    it('starts the contributions at once without a backend endpoint resolver', async () => {
        await createApplication().start();
        expect(started).to.deep.equal(['initialize', 'registries', 'registries', 'registries', 'onStart']);
        expect(measured[0]).to.equal('startContributions');
    });

    it('does not start the contributions when the backend endpoint cannot be resolved', async () => {
        const failure = new Error('The backend did not start');
        const starting = createApplication({ resolve: () => Promise.reject(failure) }).start();
        let reason: unknown;
        await starting.catch(error => reason = error);
        expect(reason).to.equal(failure);
        expect(started).to.be.empty;
    });
});
