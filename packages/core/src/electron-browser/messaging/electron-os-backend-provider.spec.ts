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
import { enableJSDOM } from '../../browser/test/jsdom.js';
import { OS, OSBackendProvider, OSBackendProviderPath } from '../../common/os.js';
import { ElectronOSBackendProvider } from './electron-os-backend-provider.js';

class TestOSBackendProvider extends ElectronOSBackendProvider {
    readonly proxies: string[] = [];
    constructor() {
        super();
        const remote: OSBackendProvider = { getBackendOS: async () => OS.Type.Windows };
        Object.assign(this, {
            connectionProvider: {
                createProxy: (path: string) => {
                    this.proxies.push(path);
                    return remote;
                }
            }
        });
    }
}

describe('ElectronOSBackendProvider', () => {

    let disableJSDOM: () => void;
    let provider: TestOSBackendProvider;

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    beforeEach(() => provider = new TestOSBackendProvider());

    it('knows the operating system of the local backend without asking it', async () => {
        history.replaceState(undefined, '', '/index.html');
        expect(await provider.getBackendOS()).to.equal(OS.type());
        expect(provider.proxies).to.be.empty;
    });

    it('knows the operating system of the local backend once its port is in the URL', async () => {
        history.replaceState(undefined, '', '/index.html?port=4242');
        expect(await provider.getBackendOS()).to.equal(OS.type());
        expect(provider.proxies).to.be.empty;
    });

    it('asks a remote backend for its operating system', async () => {
        history.replaceState(undefined, '', '/index.html?port=4242&localPort=3030');
        expect(await provider.getBackendOS()).to.equal(OS.Type.Windows);
        expect(provider.proxies).to.deep.equal([OSBackendProviderPath]);
    });
});
