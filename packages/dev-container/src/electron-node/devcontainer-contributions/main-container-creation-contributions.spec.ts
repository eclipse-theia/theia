// *****************************************************************************
// Copyright (C) 2026 Javier MV and others.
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
import * as Docker from 'dockerode';
import { RemoteUserContribution } from './main-container-creation-contributions.js';
import { DevContainerConfiguration } from '../devcontainer-file.js';

describe('RemoteUserContribution', () => {

    async function userFor(config: Partial<DevContainerConfiguration>): Promise<string | undefined> {
        const createOptions: Docker.ContainerCreateOptions = {};
        await new RemoteUserContribution().handleContainerCreation(createOptions, config as DevContainerConfiguration, {} as Docker);
        return createOptions.User;
    }

    it('uses remoteUser over containerUser', async () => {
        expect(await userFor({ remoteUser: 'remote', containerUser: 'container' })).to.equal('remote');
    });

    it('uses containerUser when remoteUser is not set', async () => {
        expect(await userFor({ containerUser: 'container' })).to.equal('container');
    });

    it('leaves the user unset when neither is set', async () => {
        expect(await userFor({})).to.be.undefined;
    });
});
