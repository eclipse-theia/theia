// *****************************************************************************
// Copyright (C) 2026 Aayush Singh and others.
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
import { CancellationToken, CancellationTokenSource } from '@theia/core';
import { LanguageModelFrontendDelegateImpl } from './language-model-frontend-delegate.js';
import { LanguageModelResponse, UserRequest } from '../common/index.js';

type ModelRequest = (request: UserRequest, cancellationToken?: CancellationToken) => Promise<LanguageModelResponse>;

function createDelegate(modelRequest: ModelRequest): {
    delegate: LanguageModelFrontendDelegateImpl;
    sent: unknown[];
    errors: Error[];
    done: Promise<void>;
    mapSize: () => number;
} {
    const delegate = new LanguageModelFrontendDelegateImpl();
    const sent: unknown[] = [];
    const errors: Error[] = [];
    let resolveDone: () => void = () => undefined;
    const done = new Promise<void>(resolve => {
        resolveDone = resolve;
    });
    delegate.setClient({
        toolCall: async () => undefined,
        send: (_id, token) => {
            sent.push(token);
            if (token === undefined) {
                resolveDone();
            }
        },
        error: (_id, error) => {
            errors.push(error);
        }
    });
    (delegate as unknown as { registry: unknown }).registry = {
        getLanguageModel: async () => ({ id: 'test-model', request: modelRequest })
    };
    (delegate as unknown as { logger: unknown }).logger = { error: () => undefined };
    const mapSize = (): number =>
        (delegate as unknown as { requestCancellationTokenMap: Map<string, unknown> }).requestCancellationTokenMap.size;
    return { delegate, sent, errors, done, mapSize };
}

function request(delegate: LanguageModelFrontendDelegateImpl): Promise<unknown> {
    const userRequest = { sessionId: 'session', requestId: 'request-1', messages: [] } as unknown as UserRequest;
    return delegate.request('test-model', userRequest, 'request-1', new CancellationTokenSource().token);
}

describe('LanguageModelFrontendDelegateImpl requestCancellationTokenMap cleanup', () => {

    it('removes the entry after a text response', async () => {
        const { delegate, mapSize } = createDelegate(async () => ({ text: 'hello' }));
        await request(delegate);
        expect(mapSize()).to.equal(0);
    });

    it('removes the entry after a parsed response', async () => {
        const { delegate, mapSize } = createDelegate(async () => ({ parsed: {}, content: 'hello' }));
        await request(delegate);
        expect(mapSize()).to.equal(0);
    });

    it('removes the entry when the request fails', async () => {
        const { delegate, mapSize } = createDelegate(async () => {
            throw new Error('request failed');
        });
        let caught: unknown;
        try {
            await request(delegate);
        } catch (error) {
            caught = error;
        }
        expect((caught as Error).message).to.equal('request failed');
        expect(mapSize()).to.equal(0);
    });

    it('removes the entry when the stream completes', async () => {
        async function* stream(): AsyncIterable<{ content: string }> {
            yield { content: 'hello' };
        }
        const { delegate, sent, done, mapSize } = createDelegate(async () => ({ stream: stream() }));
        await request(delegate);
        await done;
        expect(sent).to.deep.equal([{ content: 'hello' }, undefined]);
        expect(mapSize()).to.equal(0);
    });

    it('removes the entry and still reports the error when the stream fails', async () => {
        async function* stream(): AsyncIterable<{ content: string }> {
            yield { content: 'hello' };
            throw new Error('stream failed');
        }
        const { delegate, errors, done, mapSize } = createDelegate(async () => ({ stream: stream() }));
        await request(delegate);
        await done;
        expect(errors).to.have.lengthOf(1);
        expect(errors[0].message).to.equal('stream failed');
        expect(mapSize()).to.equal(0);
    });
});
