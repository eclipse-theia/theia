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
import type { RemoteUserStorageContribution as RemoteUserStorageContributionType } from './remote-user-storage-provider.js';

describe('RemoteUserStorageContribution', () => {

    let disableJSDOM: () => void;
    let RemoteUserStorageContribution: typeof RemoteUserStorageContributionType;

    before(async () => {
        disableJSDOM = enableJSDOM();
        ({ RemoteUserStorageContribution } = await import('./remote-user-storage-provider.js'));
    });
    after(() => disableJSDOM());

    function settled(promise: Promise<unknown>): Promise<boolean> {
        return Promise.race([promise.then(() => true, () => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 10))]);
    }

    function createContribution(backendPort: Promise<void>, requestedPorts: number[]): RemoteUserStorageContributionType {
        const contribution = new RemoteUserStorageContribution();
        Object.assign(contribution, {
            backendPortResolver: { resolve: () => backendPort },
            remoteStatusService: {
                getStatus: async (port: number) => {
                    requestedPorts.push(port);
                    return { alive: false };
                }
            }
        });
        (contribution as unknown as { init(): void }).init();
        return contribution;
    }

    it('asks for the status of the connection once the port of the backend is resolved', async () => {
        history.replaceState(undefined, '', '/index.html');
        const backendPort = new Deferred<void>();
        const requestedPorts: number[] = [];
        const contribution = createContribution(backendPort.promise, requestedPorts);

        history.replaceState(undefined, '', '/index.html?port=4242');
        backendPort.resolve();

        expect(await settled(contribution.isRemoteConnection.promise)).to.be.true;
        expect(await contribution.isRemoteConnection.promise).to.be.false;
        expect(requestedPorts).to.deep.equal([4242]);
    });

    it('does not ask for the status of the connection before the port of the backend is resolved', async () => {
        history.replaceState(undefined, '', '/index.html');
        const requestedPorts: number[] = [];
        const contribution = createContribution(new Promise(() => { }), requestedPorts);

        expect(await settled(contribution.isRemoteConnection.promise)).to.be.false;
        expect(requestedPorts).to.be.empty;
    });

    it('handles a port of the backend that cannot be resolved', async () => {
        const unhandled: unknown[] = [];
        const listener = (reason: unknown) => unhandled.push(reason);
        process.prependListener('unhandledRejection', listener);
        try {
            createContribution(Promise.reject(new Error('The backend did not start')), []);
            await new Promise(resolve => setTimeout(resolve, 10));
        } finally {
            process.removeListener('unhandledRejection', listener);
        }
        expect(unhandled).to.be.empty;
    });
});
