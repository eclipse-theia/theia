// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH.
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
import { CancellationTokenSource } from '@theia/core';
import { LanguageModelResponse, LanguageModelStreamResponsePart, UserRequest } from '../common/index.js';
import { LanguageModelFrontendDelegateImpl } from './language-model-frontend-delegate.js';

const request = { sessionId: 'session', requestId: 'request' } as UserRequest;

function createDelegate(model: { request: (req: UserRequest) => Promise<LanguageModelResponse> }): {
    delegate: LanguageModelFrontendDelegateImpl;
    sent: Array<LanguageModelStreamResponsePart | undefined>;
} {
    const delegate = new LanguageModelFrontendDelegateImpl();
    (delegate as unknown as { registry: unknown }).registry = {
        getLanguageModel: async () => model,
    };
    (delegate as unknown as { logger: unknown }).logger = {
        error: () => undefined,
    };
    const sent: Array<LanguageModelStreamResponsePart | undefined> = [];
    delegate.setClient({
        toolCall: async () => ({} as never),
        send: (_id: string, token: LanguageModelStreamResponsePart | undefined) => {
            sent.push(token);
        },
        error: () => undefined,
    });
    return { delegate, sent };
}

function tokenMap(delegate: LanguageModelFrontendDelegateImpl): Map<string, unknown> {
    return (delegate as unknown as { requestCancellationTokenMap: Map<string, unknown> }).requestCancellationTokenMap;
}

async function waitFor(condition: () => boolean): Promise<void> {
    const deadline = Date.now() + 2000;
    while (!condition()) {
        if (Date.now() > deadline) {
            throw new Error('condition not met within 2s');
        }
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}

describe('LanguageModelFrontendDelegateImpl cancellation token cleanup', () => {
    it('releases the token source after a text response', async () => {
        const { delegate } = createDelegate({ request: async () => ({ text: 'hi' }) });
        const response = await delegate.request('model', request, 'req-1', new CancellationTokenSource().token);
        expect(response).to.deep.equal({ text: 'hi' });
        expect(tokenMap(delegate).size).to.equal(0);
    });

    it('releases the token source when the request fails', async () => {
        const { delegate } = createDelegate({
            request: async () => {
                throw new Error('boom');
            },
        });
        let rejected = false;
        try {
            await delegate.request('model', request, 'req-2', new CancellationTokenSource().token);
        } catch {
            rejected = true;
        }
        expect(rejected).to.be.true;
        expect(tokenMap(delegate).size).to.equal(0);
    });

    it('keeps the token source while a stream runs and releases it when the stream ends', async () => {
        let release: (value: { done: boolean }) => void;
        const gate = new Promise<{ done: boolean }>(resolve => {
            release = resolve;
        });
        const { delegate, sent } = createDelegate({
            request: async () => ({
                stream: {
                    async *[Symbol.asyncIterator](): AsyncGenerator<LanguageModelStreamResponsePart> {
                        yield { content: 'hi' } as LanguageModelStreamResponsePart;
                        await gate;
                    },
                },
            }),
        });
        const delegateResponse = await delegate.request('model', request, 'req-3', new CancellationTokenSource().token);
        expect('streamId' in delegateResponse).to.be.true;
        expect(tokenMap(delegate).has('req-3')).to.be.true;
        release!({ done: true });
        await waitFor(() => tokenMap(delegate).size === 0);
        expect(sent[sent.length - 1]).to.be.undefined;
    });
});
