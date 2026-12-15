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
import { Container } from 'inversify';
import { enableJSDOM } from '../../browser/test/jsdom.js';
import { ElectronBackendPortResolver } from './electron-backend-port-resolver.js';

describe('electron-messaging-frontend-module', () => {

    let disableJSDOM: () => void;

    before(async () => {
        disableJSDOM = enableJSDOM();
        const { FrontendApplicationConfigProvider } = await import('../../browser/frontend-application-config-provider.js');
        try {
            FrontendApplicationConfigProvider.get();
        } catch {
            FrontendApplicationConfigProvider.set({});
        }
    });
    after(() => disableJSDOM());

    function settled(promise: Promise<unknown>): Promise<boolean> {
        return Promise.race([promise.then(() => true, () => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 100))]);
    }

    it('runs the default preload contributions without waiting for a local backend', async () => {
        history.replaceState(undefined, '', '/index.html');
        const { messagingFrontendModule } = await import('./electron-messaging-frontend-module.js');
        const preloadModule = (await import('../../browser/preload/preload-module.js')).default;
        const { Preloader } = await import('../../browser/preload/preloader.js');

        // Loaded in the order of the generated `index.js`. The backend never listens, so the socket never opens.
        const container = new Container();
        container.load(messagingFrontendModule);
        container.rebind(ElectronBackendPortResolver).toConstantValue({ resolve: () => new Promise<void>(() => { }) });
        container.load(preloadModule);

        expect(await settled(container.get(Preloader).initialize())).to.be.true;
    });
});
