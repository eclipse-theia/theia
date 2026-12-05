// *****************************************************************************
// Copyright (C) 2026 Eclipse Theia contributors and others.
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

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
try {
    FrontendApplicationConfigProvider.set({});
} catch {
    // Already set by another spec in the same run.
}

import { expect } from 'chai';
import { FormAuthProvider, WebAuthProvider } from 'open-collaboration-protocol';
import { CollaborationFrontendContribution } from './collaboration-frontend-contribution.js';

disableJSDOM();

class TestCollaborationFrontendContribution extends CollaborationFrontendContribution {
    testHandleFormAuth(serverUrl: string, token: string, provider: FormAuthProvider): Promise<boolean> {
        return this.handleFormAuth(serverUrl, token, provider);
    }

    testHandleWebAuth(serverUrl: string, token: string, provider: WebAuthProvider): Promise<boolean> {
        return this.handleWebAuth(serverUrl, token, provider);
    }
}

describe('CollaborationFrontendContribution', () => {

    let contribution: TestCollaborationFrontendContribution;
    let openedUrls: string[];
    let fetchedUrls: string[];
    let originalFetch: typeof globalThis.fetch;

    beforeEach(() => {
        openedUrls = [];
        fetchedUrls = [];
        originalFetch = globalThis.fetch;
        globalThis.fetch = (async (input: RequestInfo | URL) => {
            fetchedUrls.push(String(input));
            return { ok: true } as Response;
        }) as typeof fetch;

        contribution = new TestCollaborationFrontendContribution();
        Object.assign(contribution, {
            messageService: {
                info: () => undefined,
                error: () => undefined
            },
            windowService: {
                openNewWindow: (url: string) => {
                    openedUrls.push(url);
                }
            }
        });
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
    });

    it('resolves form login endpoint without a double slash', async () => {
        const provider: FormAuthProvider = {
            type: 'form',
            name: 'simple',
            group: { code: 'built-in', message: 'Built-in', params: [] },
            label: { code: 'simple', message: 'Simple', params: [] },
            endpoint: '/api/login/simple',
            fields: []
        };

        await contribution.testHandleFormAuth('http://127.0.0.1:8100', 'tok', provider);
        await contribution.testHandleFormAuth('http://127.0.0.1:8100/', 'tok', provider);
        await contribution.testHandleFormAuth('https://example.com/collab', 'tok', provider);

        expect(fetchedUrls).to.deep.equal([
            'http://127.0.0.1:8100/api/login/simple',
            'http://127.0.0.1:8100/api/login/simple',
            'https://example.com/collab/api/login/simple'
        ]);
    });

    it('resolves web login endpoint without a double slash', async () => {
        const provider: WebAuthProvider = {
            type: 'web',
            name: 'github',
            group: { code: 'third-party', message: 'Third-party', params: [] },
            label: { code: 'github', message: 'GitHub', params: [] },
            endpoint: '/api/login/github'
        };

        await contribution.testHandleWebAuth('http://127.0.0.1:8100', 'tok123', provider);
        await contribution.testHandleWebAuth('http://127.0.0.1:8100/', 'tok123', provider);
        await contribution.testHandleWebAuth('https://example.com/collab/', 'tok123', provider);

        expect(openedUrls).to.deep.equal([
            'http://127.0.0.1:8100/api/login/github?token=tok123',
            'http://127.0.0.1:8100/api/login/github?token=tok123',
            'https://example.com/collab/api/login/github?token=tok123'
        ]);
    });
});
