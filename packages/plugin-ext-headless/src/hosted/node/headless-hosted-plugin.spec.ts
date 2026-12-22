// *****************************************************************************
// Copyright (C) 2026 EclipseSource and others.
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
import { Emitter } from '@theia/core';
import { HeadlessHostedPluginSupport } from './headless-hosted-plugin.js';

class TestHeadlessHostedPluginSupport extends HeadlessHostedPluginSupport {
    loads = 0;
    terminated = false;

    constructor(readonly onDidDeployEmitter: Emitter<void>) {
        super();
        Object.assign(this, {
            pluginDeployer: { onDidDeploy: onDidDeployEmitter.event },
            pluginProcess: { terminatePluginServer: () => this.terminated = true },
            envServer: { getVariables: async () => [] },
            load: () => this.loads++
        });
        this.init();
    }
}

describe('HeadlessHostedPluginSupport', () => {

    let onDidDeployEmitter: Emitter<void>;
    let support: TestHeadlessHostedPluginSupport;

    beforeEach(() => {
        onDidDeployEmitter = new Emitter<void>();
        support = new TestHeadlessHostedPluginSupport(onDidDeployEmitter);
    });

    afterEach(() => {
        onDidDeployEmitter.dispose();
    });

    it('loads the plugins of each deployment', () => {
        onDidDeployEmitter.fire();
        onDidDeployEmitter.fire();
        expect(support.loads).to.equal(2);
    });

    it('stops loading on shut-down', () => {
        support.shutDown();
        onDidDeployEmitter.fire();
        expect(support.loads).to.equal(0);
        expect(support.terminated).to.be.true;
    });
});
