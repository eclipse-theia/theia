// *****************************************************************************
// Copyright (C) 2026 Junaid Ahamed and others.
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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
const disableJSDOM = enableJSDOM();
import { expect } from 'chai';
import { URI } from '@theia/core';
import { CollaborationFrontendContribution } from './collaboration-frontend-contribution.js';

disableJSDOM();

class TestCollaborationFrontendContribution extends CollaborationFrontendContribution {
    override resolveAuthEndpoint(serverUrl: string, endpoint: string): URI {
        return super.resolveAuthEndpoint(serverUrl, endpoint);
    }
}

describe('CollaborationFrontendContribution.resolveAuthEndpoint', () => {
    const contribution = new TestCollaborationFrontendContribution();

    for (const serverUrl of ['https://example.test', 'https://example.test/']) {
        it(`joins the provider's path to ${serverUrl} without a duplicate slash`, () => {
            const uri = contribution.resolveAuthEndpoint(serverUrl, '/api/login/simple');

            expect(uri.toString(true)).to.equal('https://example.test/api/login/simple');
        });
    }

    for (const serverUrl of ['https://example.test/collab', 'https://example.test/collab/']) {
        it(`preserves the configured prefix of ${serverUrl}`, () => {
            const uri = contribution.resolveAuthEndpoint(serverUrl, '/api/login/github').withQuery('token=example');

            expect(uri.toString(true)).to.equal('https://example.test/collab/api/login/github?token=example');
        });
    }

    it('continues to accept provider paths with no leading slash', () => {
        const uri = contribution.resolveAuthEndpoint('https://example.test/collab', 'api/login/simple');

        expect(uri.toString(true)).to.equal('https://example.test/collab/api/login/simple');
    });
});
