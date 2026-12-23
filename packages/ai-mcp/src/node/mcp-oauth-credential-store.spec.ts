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
import { OAuthCredentialFileStore } from '@theia/ai-core/lib/node/oauth-credential-file-store';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { MCPOAuthCredentialStore } from './mcp-oauth-credential-store.js';

describe('MCPOAuthCredentialStore launch scope hash', () => {
    const SCOPE = 'https://mcp.example.com/mcp';

    let files: Map<string, string>;
    let store: MCPOAuthCredentialStore;

    beforeEach(() => {
        files = new Map();
        const credentialFiles: OAuthCredentialFileStore = {
            read: async service => files.get(service),
            write: async (service, json) => { files.set(service, json); },
            delete: async service => { files.delete(service); }
        };
        store = Object.assign(new MCPOAuthCredentialStore(), { credentialFiles, logger: new MockLogger() });
    });

    it('is kept next to the credentials, also when these are invalidated and stored again', async () => {
        await store.setLaunchScopeHash('server', 'hash');
        await store.write('server', SCOPE, 'tokens', { access_token: 'token', token_type: 'bearer' });
        expect(await store.getLaunchScopeHash('server')).to.equal('hash');
        expect(await store.read('server', SCOPE, 'tokens')).to.deep.include({ access_token: 'token' });

        await store.invalidate('server', SCOPE, 'all');
        expect(await store.getLaunchScopeHash('server')).to.equal('hash');
    });

    it('is removed with the credentials', async () => {
        await store.setLaunchScopeHash('server', 'hash');

        await store.clear('server');

        expect(await store.getLaunchScopeHash('server')).to.equal(undefined);
        expect(files.size).to.equal(0);
    });
});
