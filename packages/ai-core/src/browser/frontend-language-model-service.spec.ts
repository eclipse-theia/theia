// *****************************************************************************
// Copyright (C) 2026 Safi Seid-Ahmad, K2view and others.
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
let disableJSDOM = enableJSDOM();
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import { LanguageModel, ReasoningSettings, ReasoningSupport, UserRequest } from '../common/index.js';
import { PREFERENCE_NAME_REASONING, PREFERENCE_NAME_REQUEST_SETTINGS, ReasoningPreferenceEntry, RequestSetting } from '../common/ai-core-preferences.js';
import { FrontendLanguageModelServiceImpl } from './frontend-language-model-service.js';

disableJSDOM();

const O_SERIES: ReasoningSupport = { supportedLevels: ['off', 'low', 'medium', 'high', 'auto'], defaultLevel: 'auto' };
const GPT5: ReasoningSupport = { supportedLevels: ['off', 'minimal', 'low', 'medium', 'high', 'auto'], defaultLevel: 'auto' };

/** Service with the trust check and the preference entries stubbed; nothing else in `sendRequest` needs a container. */
function createService(reasoningEntries: ReasoningPreferenceEntry[] = [], requestSettings: RequestSetting[] = []): FrontendLanguageModelServiceImpl {
    const service = new FrontendLanguageModelServiceImpl();
    const preferences: Record<string, unknown> = { [PREFERENCE_NAME_REASONING]: reasoningEntries, [PREFERENCE_NAME_REQUEST_SETTINGS]: requestSettings };
    Object.assign(service, {
        workspaceTrustService: { getWorkspaceTrust: async () => true },
        aiConfiguration: { get: <T>(key: string, defaultValue?: T): T | undefined => key in preferences ? preferences[key] as T : defaultValue }
    });
    return service;
}

function createModel(id: string, reasoningSupport: ReasoningSupport | undefined, captured: UserRequest[]): LanguageModel {
    return {
        id,
        reasoningSupport,
        status: { status: 'ready' },
        request: async (request: UserRequest) => {
            captured.push(request);
            return { text: '' };
        }
    } as unknown as LanguageModel;
}

function createRequest(reasoning?: ReasoningSettings): UserRequest {
    return { messages: [{ actor: 'user', type: 'text', text: 'hello' }], agentId: 'agent', sessionId: 'session', requestId: 'request', reasoning };
}

describe('FrontendLanguageModelServiceImpl reasoning level', () => {
    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    it('clamps a session-selected level the model does not support to the nearest supported one', async () => {
        const captured: UserRequest[] = [];
        await createService().sendRequest(createModel('openai/o3', O_SERIES, captured), createRequest({ level: 'minimal' }));
        expect(captured[0].reasoning).to.deep.equal({ level: 'low' });
    });

    it('clamps a preference-entry level the model does not support', async () => {
        const captured: UserRequest[] = [];
        const service = createService([{ scope: { providerId: 'openai' }, reasoning: { level: 'minimal' } }]);
        await service.sendRequest(createModel('openai/o3', O_SERIES, captured), createRequest());
        expect(captured[0].reasoning).to.deep.equal({ level: 'low' });
    });

    it('keeps a level the model supports', async () => {
        const captured: UserRequest[] = [];
        await createService().sendRequest(createModel('openai/gpt-5', GPT5, captured), createRequest({ level: 'minimal' }));
        expect(captured[0].reasoning).to.deep.equal({ level: 'minimal' });
    });

    it('leaves the level untouched for models without reasoning support', async () => {
        const captured: UserRequest[] = [];
        await createService().sendRequest(createModel('openai/gpt-4o', undefined, captured), createRequest({ level: 'high' }));
        expect(captured[0].reasoning).to.deep.equal({ level: 'high' });
    });
});

describe('FrontendLanguageModelServiceImpl model scope', () => {
    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    const HUGGING_FACE_MODEL = 'huggingface/meta-llama/Llama-3.2-3B-Instruct';

    it('applies request settings scoped to a model id that contains a slash', async () => {
        const captured: UserRequest[] = [];
        const service = createService([], [{ scope: { providerId: 'huggingface', modelId: 'meta-llama/Llama-3.2-3B-Instruct' }, requestSettings: { max_new_tokens: 2048 } }]);
        await service.sendRequest(createModel(HUGGING_FACE_MODEL, undefined, captured), createRequest());
        expect(captured[0].settings).to.deep.equal({ max_new_tokens: 2048 });
    });

    it('does not apply request settings scoped to only the first part of such a model id', async () => {
        const captured: UserRequest[] = [];
        const service = createService([], [{ scope: { modelId: 'meta-llama' }, requestSettings: { max_new_tokens: 2048 } }]);
        await service.sendRequest(createModel(HUGGING_FACE_MODEL, undefined, captured), createRequest());
        expect(captured[0].settings).to.equal(undefined);
    });

    it('applies request settings scoped to the id of a model without a provider prefix', async () => {
        const captured: UserRequest[] = [];
        const service = createService([], [{ scope: { modelId: 'my-model' }, requestSettings: { max_new_tokens: 2048 } }]);
        await service.sendRequest(createModel('my-model', undefined, captured), createRequest());
        expect(captured[0].settings).to.deep.equal({ max_new_tokens: 2048 });
    });

    it('applies a reasoning entry scoped to a model id that contains a slash', async () => {
        const captured: UserRequest[] = [];
        const service = createService([{ scope: { modelId: 'meta-llama/Llama-3.2-3B-Instruct' }, reasoning: { level: 'high' } }]);
        await service.sendRequest(createModel(HUGGING_FACE_MODEL, GPT5, captured), createRequest());
        expect(captured[0].reasoning).to.deep.equal({ level: 'high' });
    });
});
