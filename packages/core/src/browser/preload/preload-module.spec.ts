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
import { Container, ContainerModule } from 'inversify';
import { enableJSDOM } from '../test/jsdom.js';
import { OS, OSBackendProvider } from '../../common/os.js';

describe('preload-module', () => {

    let disableJSDOM: () => void;
    let preloadModule: ContainerModule;

    before(async () => {
        disableJSDOM = enableJSDOM();
        preloadModule = (await import('./preload-module.js')).default;
    });
    after(() => disableJSDOM());

    it('keeps the OSBackendProvider that the messaging module binds', () => {
        const provider: OSBackendProvider = { getBackendOS: async () => OS.Type.Linux };
        const container = new Container();
        container.bind(OSBackendProvider).toConstantValue(provider);
        container.load(preloadModule);
        expect(container.get(OSBackendProvider)).to.equal(provider);
    });

    it('binds an OSBackendProvider when the messaging module does not', () => {
        const container = new Container();
        container.load(preloadModule);
        expect(container.isBound(OSBackendProvider)).to.be.true;
    });
});
