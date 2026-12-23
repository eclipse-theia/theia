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
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { MCPServerDescription } from '../common/index.js';
import { MCPServerManagerServerClientImpl } from './mcp-server-manager-server-client.js';

describe('MCPServerManagerServerClientImpl', () => {
    const configured: MCPServerDescription = { name: 'server', command: '${input:command}' };
    const resolved: MCPServerDescription = { name: 'server', command: 'node' };

    let client: MCPServerManagerServerClientImpl;

    beforeEach(() => {
        client = Object.assign(new MCPServerManagerServerClientImpl(), { logger: new MockLogger() });
    });

    it('keeps the resolve function of a new server when cleaning up with names that were requested before it was added', async () => {
        const description = client.addServerDescription({ ...configured, resolve: async () => resolved });

        client.cleanServers(['other']);

        expect(await client.resolveServerDescription(description)).to.deep.equal(resolved);
    });

    it('removes the resolve function once the server is removed', () => {
        client.addServerDescription({ ...configured, resolve: async () => resolved });

        client.cleanServers(['server']);
        expect(client.getResolveFunction('server')).to.not.equal(undefined);

        client.cleanServers([]);
        expect(client.getResolveFunction('server')).to.equal(undefined);
    });
});
