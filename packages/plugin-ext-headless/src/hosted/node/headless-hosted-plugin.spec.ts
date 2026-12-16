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
import { DisposableCollection, Emitter } from '@theia/core';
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

    sync(toDisconnect = new DisposableCollection()): Promise<void> {
        return this.beforeSyncPlugins(toDisconnect);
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

    it('waits for the start-up deployment before syncing plugins', async () => {
        let synced = false;
        const sync = support.sync().then(() => synced = true);
        await Promise.resolve();
        expect(synced).to.be.false;

        onDidDeployEmitter.fire();
        await sync;
        expect(synced).to.be.true;
    });

    it('syncs plugins at once after the start-up deployment', async () => {
        onDidDeployEmitter.fire();
        // Would hang until the next deployment if it still waited for one
        await support.sync();
    });

    it('does not load again for the start-up deployment', () => {
        onDidDeployEmitter.fire();
        expect(support.loads).to.equal(0);
    });

    it('loads the plugins of each later deployment', () => {
        onDidDeployEmitter.fire();
        onDidDeployEmitter.fire();
        onDidDeployEmitter.fire();
        expect(support.loads).to.equal(2);
    });

    it('stops loading on shut-down', () => {
        onDidDeployEmitter.fire();
        support.shutDown();
        onDidDeployEmitter.fire();
        expect(support.loads).to.equal(0);
        expect(support.terminated).to.be.true;
    });

    it('stops waiting for the start-up deployment on disconnection', async () => {
        const toDisconnect = new DisposableCollection();
        const sync = support.sync(toDisconnect);
        await new Promise(resolve => setImmediate(resolve));
        toDisconnect.dispose();
        let rejected = false;
        await sync.catch(() => rejected = true);
        expect(rejected).to.be.true;
    });
});
