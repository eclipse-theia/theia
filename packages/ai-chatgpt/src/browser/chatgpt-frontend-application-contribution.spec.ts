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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import { Emitter, Event, ILogger, PreferenceChange, PreferenceService } from '@theia/core';
import { Container } from '@theia/core/shared/inversify';
import {
    AICorePreferences, PREFERENCE_NAME_MAX_RETRIES, PREFERENCE_NAME_SERVER_SIDE_COMPACTION, PREFERENCE_NAME_SERVER_SIDE_COMPACTION_TOKEN_THRESHOLD
} from '@theia/ai-core/lib/common/ai-core-preferences';
import { ModelDiscoveryStatusService } from '@theia/ai-core/lib/browser/model-discovery-status-service';
import {
    CHATGPT_AUTHENTICATION_MODE_PREF, ChatGptAuthenticationMode, CHATGPT_ENABLED_PREF, ChatGptAuthService, ChatGptAuthState,
    ChatGptLanguageModelsManager, ChatGptModelDescription, ChatGptPreferencesSchema, MODELS_PREF,
    SERVER_SIDE_COMPACTION_PREF, SERVER_SIDE_COMPACTION_TOKEN_THRESHOLD_PREF
} from '../common/index.js';
import { CHATGPT_DISCOVERY_PROVIDER_ID, ChatGptFrontendApplicationContribution } from './chatgpt-frontend-application-contribution.js';
import { ChatGptCommands } from './chatgpt-command-contribution.js';

disableJSDOM();

class FakeManager implements ChatGptLanguageModelsManager {
    readonly opened = new Emitter<void>();
    readonly onDidOpenConnection = this.opened.event;
    readonly modes: ChatGptAuthenticationMode[] = [];
    onModeChanged: () => void = () => undefined;
    async setAuthenticationMode(mode: ChatGptAuthenticationMode): Promise<void> {
        const previous = this.modes[this.modes.length - 1] ?? 'codex';
        this.modes.push(mode);
        if (previous !== mode) {
            this.onModeChanged();
        }
    }
    readonly created: ChatGptModelDescription[][] = [];
    readonly removed: string[][] = [];
    proxyUrl: string | undefined;
    noProxy: string[] | undefined;
    available: string[] = [];
    availableCalls = 0;

    setProxyUrl(proxyUrl: string | undefined, noProxy?: string[]): void {
        this.proxyUrl = proxyUrl;
        this.noProxy = noProxy;
    }
    async getAvailableModels(): Promise<string[]> {
        this.availableCalls++;
        return this.available;
    }
    async createOrUpdateLanguageModels(...models: ChatGptModelDescription[]): Promise<void> {
        this.created.push(models);
    }
    removeLanguageModels(...modelIds: string[]): void {
        this.removed.push(modelIds);
    }
}

/** Only the parts of the preference service the contribution uses. */
class FakePreferenceService {
    readonly values = new Map<string, unknown>();
    readonly ready = Promise.resolve();

    protected readonly emitter = new Emitter<PreferenceChange>();
    readonly onPreferenceChanged: Event<PreferenceChange> = this.emitter.event;

    get<T>(preferenceName: string, defaultValue: T): T {
        return (this.values.get(preferenceName) as T) ?? defaultValue;
    }
    set(preferenceName: string, value: unknown): void {
        this.values.set(preferenceName, value);
        this.emitter.fire({ preferenceName } as PreferenceChange);
    }
}

function registeredIds(descriptions: ChatGptModelDescription[]): string[] {
    return descriptions.map(description => description.id);
}

/** Lets the refresh triggered by the preceding change run to completion. */
async function flush(): Promise<void> {
    await new Promise(resolve => setImmediate(resolve));
}

describe('ChatGptFrontendApplicationContribution', () => {

    let contribution: ChatGptFrontendApplicationContribution;
    let manager: FakeManager;
    let preferences: FakePreferenceService;
    let aiCorePreferenceEmitter: Emitter<PreferenceChange>;
    let authStateEmitter: Emitter<ChatGptAuthState>;
    let authState: ChatGptAuthState;
    let discoveryStatus: ModelDiscoveryStatusService;
    let maxRetries: number;

    /** Signs in or out, the way the backend reports it. */
    function setAuthState(state: ChatGptAuthState): void {
        authState = state;
        authStateEmitter.fire(state);
    }

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    /** Runs `onStart` and the microtasks it defers to `preferenceService.ready`. */
    async function start(): Promise<void> {
        contribution.onStart();
        await preferences.ready;
        await new Promise(resolve => setImmediate(resolve));
    }

    beforeEach(() => {
        manager = new FakeManager();
        preferences = new FakePreferenceService();
        aiCorePreferenceEmitter = new Emitter<PreferenceChange>();
        authStateEmitter = new Emitter<ChatGptAuthState>();
        authState = { isAuthenticated: true };
        manager.onModeChanged = () => setAuthState({ isAuthenticated: false });
        maxRetries = 3;

        const container = new Container();
        container.bind(PreferenceService).toConstantValue(preferences as unknown as PreferenceService);
        container.bind(ChatGptLanguageModelsManager).toConstantValue(manager);
        container.bind(AICorePreferences).toConstantValue({
            get: (name: string) => (name === PREFERENCE_NAME_MAX_RETRIES ? maxRetries : undefined),
            onPreferenceChanged: aiCorePreferenceEmitter.event
        } as unknown as AICorePreferences);
        container.bind(ChatGptAuthService).toConstantValue({
            getAuthState: async () => authState,
            onAuthStateChanged: authStateEmitter.event
        } as unknown as ChatGptAuthService);
        container.bind(ILogger).toConstantValue({ error: () => undefined } as unknown as ILogger);
        container.bind(ModelDiscoveryStatusService).toSelf().inSingletonScope();
        container.bind(ChatGptFrontendApplicationContribution).toSelf().inSingletonScope();
        contribution = container.get(ChatGptFrontendApplicationContribution);
        discoveryStatus = container.get(ModelDiscoveryStatusService);
    });

    it('propagates Codex by default and requires a new sign-in after changing modes', async () => {
        manager.available = ['gpt-5.5'];
        await start();
        expect(manager.modes).to.deep.equal(['codex']);
        preferences.set(CHATGPT_AUTHENTICATION_MODE_PREF, 'oss');
        expect(manager.modes).to.deep.equal(['codex', 'oss']);
        await flush();
        expect(manager.removed.flat()).to.include('chatgpt/gpt-5.5');
        expect(manager.created).to.have.lengthOf(1);
        expect(discoveryStatus.getStatus(CHATGPT_DISCOVERY_PROVIDER_ID)?.state).to.equal('no-credentials');
        setAuthState({ isAuthenticated: true });
        await flush();
        expect(registeredIds(manager.created[1])).to.deep.equal(['chatgpt/gpt-5.5']);
    });

    it('restores the current mode, proxy and models on each backend reconnect without a frontend reload', async () => {
        preferences.values.set('http.proxy', 'http://proxy.example.com:3128');
        manager.available = ['gpt-5.5'];
        await start();
        expect(manager.modes).to.deep.equal(['codex']);

        for (const mode of ['codex', 'oss'] as const) {
            if (mode === 'oss') {
                preferences.set(CHATGPT_AUTHENTICATION_MODE_PREF, mode);
                setAuthState({ isAuthenticated: true });
                await flush();
            }
            const previousModes = manager.modes.length;
            manager.created.length = 0;
            manager.proxyUrl = undefined;
            manager.opened.fire();
            await flush();
            expect(manager.modes.slice(previousModes)).to.deep.equal([mode]);
            expect(manager.proxyUrl).to.equal('http://proxy.example.com:3128');
            expect(manager.created.map(registeredIds)).to.deep.equal([['chatgpt/gpt-5.5']]);
        }
    });

    it('changes backend modes immediately even while an older discovery is pending', async () => {
        manager.available = ['codex-model'];
        await start();
        let finish: (models: string[]) => void = () => { };
        let discovering = false;
        manager.getAvailableModels = async () => {
            discovering = true;
            return new Promise<string[]>(resolve => { finish = resolve; });
        };
        preferences.set(MODELS_PREF, []);
        await flush();
        expect(discovering).to.equal(true);
        preferences.set(CHATGPT_AUTHENTICATION_MODE_PREF, 'oss');
        expect(manager.modes).to.deep.equal(['codex', 'oss']);
        manager.getAvailableModels = async () => ['oss-model'];
        finish(['stale-codex-model']);
        await flush();
        expect(manager.created).to.have.lengthOf(1);
        expect(manager.created.flat().map(model => model.model)).not.to.include('stale-codex-model');
        setAuthState({ isAuthenticated: true });
        await flush();
        expect(registeredIds(manager.created[1])).to.deep.equal(['chatgpt/oss-model']);
    });

    it('recovers model discovery after a failed mode change and a successful login retry', async () => {
        manager.available = ['codex-model'];
        await start();
        const updateMode = manager.setAuthenticationMode.bind(manager);
        let failed = true;
        manager.setAuthenticationMode = async mode => {
            await updateMode(mode);
            if (failed) {
                throw new Error('Could not persist the disconnected ChatGPT session.');
            }
        };
        preferences.set(CHATGPT_AUTHENTICATION_MODE_PREF, 'oss');
        await flush();
        expect(manager.created).to.have.lengthOf(1);
        expect(discoveryStatus.getStatus(CHATGPT_DISCOVERY_PROVIDER_ID)?.state).to.equal('error');

        // Explicit sign-in retried the backend's pending durable logout before publishing this event.
        failed = false;
        manager.available = ['oss-model'];
        setAuthState({ isAuthenticated: true, accountLabel: 'other@example.com' });
        await flush();
        expect(registeredIds(manager.created[1])).to.deep.equal(['chatgpt/oss-model']);
        expect(discoveryStatus.getStatus(CHATGPT_DISCOVERY_PROVIDER_ID)?.state).to.equal('ready');
    });

    describe('discovery status', () => {

        function status(): ReturnType<ModelDiscoveryStatusService['getStatus']> {
            return discoveryStatus.getStatus(CHATGPT_DISCOVERY_PROVIDER_ID);
        }

        it('registers the provider under its preference segment with the prefix of its model ids', async () => {
            await start();

            expect(status()?.label).to.equal('ChatGPT');
            expect(status()?.modelIdPrefix).to.equal('chatgpt');
        });

        it('asks for a sign in while signed out, whether or not models are configured', async () => {
            authState = { isAuthenticated: false };
            preferences.values.set(MODELS_PREF, ['gpt-5.5']);

            await start();

            expect(status()?.state).to.equal('no-credentials');
            expect(status()?.action?.commandId).to.equal(ChatGptCommands.SIGN_IN.id);
        });

        it('reports the granted models once signed in and drops the sign in action', async () => {
            authState = { isAuthenticated: false };
            manager.available = ['gpt-5.6-sol', 'gpt-5.5'];
            await start();

            setAuthState({ isAuthenticated: true });
            await flush();

            expect(status()?.state).to.equal('ready');
            expect(status()?.discovered?.map(model => model.id)).to.deep.equal(['gpt-5.6-sol', 'gpt-5.5']);
            expect(status()?.action).to.be.undefined;
        });

        it('reports a configured model list as overridden', async () => {
            authState = { isAuthenticated: true };
            preferences.values.set(MODELS_PREF, ['gpt-5.5']);

            await start();

            expect(status()?.state).to.equal('overridden');
            expect(status()?.discovered?.map(model => model.id)).to.deep.equal(['gpt-5.5']);
        });

        it('refreshes the models on request', async () => {
            authState = { isAuthenticated: true };
            manager.available = ['gpt-5.5'];
            await start();

            manager.available = ['gpt-5.6-sol'];
            await discoveryStatus.refresh(CHATGPT_DISCOVERY_PROVIDER_ID);

            expect(registeredIds(manager.created[1])).to.deep.equal(['chatgpt/gpt-5.6-sol']);
            expect(status()?.discovered?.map(model => model.id)).to.deep.equal(['gpt-5.6-sol']);
        });

        it('reports a failed refresh instead of rejecting', async () => {
            authState = { isAuthenticated: true };
            manager.getAvailableModels = () => Promise.reject(new Error('connection lost'));

            await start();

            expect(status()?.state).to.equal('error');
            expect(status()?.message).to.equal('connection lost');
        });
    });

    for (const configured of [[], ['gpt-5.5']]) {
        it(`does not register ${configured.length ? 'configured' : 'discovered'} models without sharing permission`, async () => {
            authState = { isAuthenticated: true, canUseChatGptPlan: false };
            preferences.values.set(MODELS_PREF, configured);
            await start();
            expect(manager.created).to.be.empty;
            expect(manager.availableCalls).to.equal(0);
            expect(discoveryStatus.getStatus(CHATGPT_DISCOVERY_PROVIDER_ID)?.stateLabel).to.equal('Token sharing disabled');
            expect(discoveryStatus.getStatus(CHATGPT_DISCOVERY_PROVIDER_ID)?.action?.commandId).to.equal(ChatGptCommands.SIGN_IN.id);
        });
    }

    it('removes models immediately when token sharing is withdrawn', async () => {
        preferences.values.set(MODELS_PREF, ['gpt-5.5']);
        await start();
        setAuthState({ isAuthenticated: true, canUseChatGptPlan: false });
        expect(manager.removed).to.deep.equal([['chatgpt/gpt-5.5']]);
        await flush();
        expect(manager.created).to.have.lengthOf(1);
    });

    it('replaces the model list after signing out and signing in with another account', async () => {
        authState = { isAuthenticated: true, accountLabel: 'first@example.com' };
        manager.available = ['gpt-5.5'];
        await start();
        setAuthState({ isAuthenticated: false });
        expect(manager.removed).to.deep.equal([['chatgpt/gpt-5.5']]);
        await flush();
        expect(manager.created).to.have.lengthOf(1);

        manager.available = ['gpt-5.6-sol'];
        setAuthState({ isAuthenticated: true, accountLabel: 'other@example.com' });
        await flush();
        expect(registeredIds(manager.created[1])).to.deep.equal(['chatgpt/gpt-5.6-sol']);
    });

    it('registers the configured models on startup while signed in', async () => {
        preferences.values.set(MODELS_PREF, ['gpt-5.5', 'gpt-5.5-pro']);

        await start();

        expect(manager.created).to.have.lengthOf(1);
        expect(registeredIds(manager.created[0])).to.deep.equal(['chatgpt/gpt-5.5', 'chatgpt/gpt-5.5-pro']);
        expect(manager.created[0][0].maxRetries).to.equal(3);
    });

    it('offers the models the ChatGPT plan grants while none are configured', async () => {
        manager.available = ['gpt-5.6-sol', 'gpt-5.5'];

        await start();

        expect(registeredIds(manager.created[0])).to.deep.equal(['chatgpt/gpt-5.6-sol', 'chatgpt/gpt-5.5']);
    });

    it('prefers the configured models over the ones the plan grants', async () => {
        preferences.values.set(MODELS_PREF, ['gpt-5.5']);
        manager.available = ['gpt-5.6-sol'];

        await start();

        expect(registeredIds(manager.created[0])).to.deep.equal(['chatgpt/gpt-5.5']);
        expect(manager.availableCalls).to.equal(0);
    });

    it('registers the added models and removes the ones that were dropped', async () => {
        preferences.values.set(MODELS_PREF, ['gpt-5.5']);
        await start();

        preferences.set(MODELS_PREF, ['gpt-5.5', 'gpt-5.6-sol']);
        await flush();

        expect(registeredIds(manager.created[1])).to.deep.equal(['chatgpt/gpt-5.5', 'chatgpt/gpt-5.6-sol']);
        expect(manager.removed).to.be.empty;

        preferences.set(MODELS_PREF, ['gpt-5.6-sol']);
        await flush();

        expect(manager.removed).to.deep.equal([['chatgpt/gpt-5.5']]);
        expect(registeredIds(manager.created[2])).to.deep.equal(['chatgpt/gpt-5.6-sol']);
    });

    it('removes configured models on sign-out and restores the preserved list on sign-in', async () => {
        preferences.values.set(MODELS_PREF, ['gpt-5.5']);
        await start();

        setAuthState({ isAuthenticated: false });
        expect(manager.removed).to.deep.equal([['chatgpt/gpt-5.5']]);
        await flush();
        expect(manager.created).to.have.lengthOf(1);
        expect(preferences.get(MODELS_PREF, [])).to.deep.equal(['gpt-5.5']);
        expect(discoveryStatus.getStatus(CHATGPT_DISCOVERY_PROVIDER_ID)?.discovered).to.be.empty;

        setAuthState({ isAuthenticated: true, accountLabel: 'user@example.com' });
        await flush();
        expect(registeredIds(manager.created[1])).to.deep.equal(['chatgpt/gpt-5.5']);
    });

    it('picks up the models the plan grants once the user is signed in', async () => {
        authState = { isAuthenticated: false };
        await start();
        expect(manager.created).to.be.empty;
        expect(manager.availableCalls).to.equal(0);

        manager.available = ['gpt-5.6-sol'];
        setAuthState({ isAuthenticated: true });
        await flush();

        expect(registeredIds(manager.created[0])).to.deep.equal(['chatgpt/gpt-5.6-sol']);
    });

    it('applies overlapping refreshes one after the other', async () => {
        const listings: ((models: string[]) => void)[] = [];
        manager.getAvailableModels = () => new Promise<string[]>(resolve => listings.push(resolve));
        await start();

        const refreshing = discoveryStatus.refresh(CHATGPT_DISCOVERY_PROVIDER_ID);
        await flush();
        expect(listings).to.have.lengthOf(1);

        listings[0](['gpt-5.5']);
        await flush();
        expect(listings).to.have.lengthOf(2);

        listings[1](['gpt-5.6-sol']);
        await refreshing;

        expect(manager.created).to.have.lengthOf(1);
        expect(registeredIds(manager.created[0])).to.deep.equal(['chatgpt/gpt-5.6-sol']);
        expect(manager.removed).to.be.empty;
    });

    for (const configured of [[], ['gpt-5.5']]) {
        it(`registers no models while signed out with ${configured.length ? 'configured' : 'discovered'} models`, async () => {
            authState = { isAuthenticated: false };
            preferences.values.set(MODELS_PREF, configured);
            manager.available = ['gpt-5.5'];
            await start();
            expect(manager.created).to.be.empty;
            expect(manager.availableCalls).to.equal(0);
        });

        it(`registers no models while disabled with ${configured.length ? 'configured' : 'discovered'} models`, async () => {
            preferences.values.set(CHATGPT_ENABLED_PREF, false);
            preferences.values.set(MODELS_PREF, configured);
            manager.available = ['gpt-5.5'];
            await start();
            expect(manager.created).to.be.empty;
            expect(manager.availableCalls).to.equal(0);
            expect(discoveryStatus.getStatus(CHATGPT_DISCOVERY_PROVIDER_ID)?.stateLabel).to.equal('Disabled');
        });
    }

    it('removes models when disabled and restores the configured list when enabled', async () => {
        preferences.values.set(MODELS_PREF, ['gpt-5.5']);
        await start();
        preferences.set(CHATGPT_ENABLED_PREF, false);
        expect(manager.removed).to.deep.equal([['chatgpt/gpt-5.5']]);
        await flush();
        expect(manager.created).to.have.lengthOf(1);
        expect(preferences.get(MODELS_PREF, [])).to.deep.equal(['gpt-5.5']);
        expect(discoveryStatus.getStatus(CHATGPT_DISCOVERY_PROVIDER_ID)?.action).to.be.undefined;
        preferences.set(CHATGPT_ENABLED_PREF, true);
        await flush();
        expect(registeredIds(manager.created[1])).to.deep.equal(['chatgpt/gpt-5.5']);
    });

    for (const change of ['sign-out', 'disable']) {
        it(`discards discovery completed after ${change}`, async () => {
            let resolveListing: (models: string[]) => void = () => undefined;
            manager.getAvailableModels = () => new Promise<string[]>(resolve => resolveListing = resolve);
            await start();
            if (change === 'sign-out') {
                setAuthState({ isAuthenticated: false });
            } else {
                preferences.set(CHATGPT_ENABLED_PREF, false);
            }
            resolveListing(['gpt-5.5']);
            await flush();
            expect(manager.created).to.be.empty;
            expect(discoveryStatus.getStatus(CHATGPT_DISCOVERY_PROVIDER_ID)?.discovered).to.be.empty;
        });

        it(`cleans up registration completed after ${change}`, async () => {
            let finishRegistration: () => void = () => undefined;
            manager.createOrUpdateLanguageModels = (...models) => {
                manager.created.push(models);
                return new Promise<void>(resolve => finishRegistration = resolve);
            };
            preferences.values.set(MODELS_PREF, ['gpt-5.5']);
            await start();
            if (change === 'sign-out') {
                setAuthState({ isAuthenticated: false });
            } else {
                preferences.set(CHATGPT_ENABLED_PREF, false);
            }
            expect(manager.removed).to.have.lengthOf(1);
            finishRegistration();
            await flush();
            expect(manager.removed).to.deep.equal([['chatgpt/gpt-5.5'], ['chatgpt/gpt-5.5']]);
            expect(discoveryStatus.getStatus(CHATGPT_DISCOVERY_PROVIDER_ID)?.discovered).to.be.empty;
        });
    }

    it('discards an auth-state lookup completed after sign-out', async () => {
        let resolveAuth: (state: ChatGptAuthState) => void = () => undefined;
        Object.assign(contribution, {
            authService: {
                getAuthState: () => new Promise<ChatGptAuthState>(resolve => resolveAuth = resolve),
                onAuthStateChanged: authStateEmitter.event
            }
        });
        await start();
        setAuthState({ isAuthenticated: false });
        resolveAuth({ isAuthenticated: true });
        await flush();
        resolveAuth({ isAuthenticated: false });
        await flush();
        expect(manager.created).to.be.empty;
        expect(manager.availableCalls).to.equal(0);
    });

    it('applies a changed retry count to the registered models', async () => {
        preferences.values.set(MODELS_PREF, ['gpt-5.5']);
        await start();

        maxRetries = 7;
        aiCorePreferenceEmitter.fire({ preferenceName: PREFERENCE_NAME_MAX_RETRIES } as PreferenceChange);
        await flush();

        expect(manager.created[1][0].maxRetries).to.equal(7);
    });

    it('declares inheritable compaction and an optional threshold', () => {
        expect(ChatGptPreferencesSchema.properties[SERVER_SIDE_COMPACTION_PREF].default).to.equal('default');
        expect(ChatGptPreferencesSchema.properties[SERVER_SIDE_COMPACTION_TOKEN_THRESHOLD_PREF].default).to.equal(undefined);
        expect(ChatGptPreferencesSchema.properties[SERVER_SIDE_COMPACTION_TOKEN_THRESHOLD_PREF].minimum).to.equal(50_000);
    });

    it('inherits global defaults and refreshes provider/global compaction changes', async () => {
        preferences.values.set(MODELS_PREF, ['gpt-5.5']);
        await start();
        const latest = () => manager.created[manager.created.length - 1][0];
        expect(latest().serverSideCompactionEnabledByDefault).to.equal(true);
        expect(latest().serverSideCompactionTokenThresholdByDefault).to.equal(undefined);
        preferences.set(PREFERENCE_NAME_SERVER_SIDE_COMPACTION, false);
        await flush();
        expect(manager.created).to.have.lengthOf(2);
        expect(latest().serverSideCompactionEnabledByDefault).to.equal(false);
        preferences.set(SERVER_SIDE_COMPACTION_PREF, 'enabled');
        await flush();
        expect(manager.created).to.have.lengthOf(3);
        expect(latest().serverSideCompactionEnabledByDefault).to.equal(true);
        preferences.set(PREFERENCE_NAME_SERVER_SIDE_COMPACTION_TOKEN_THRESHOLD, 100_000);
        await flush();
        expect(manager.created).to.have.lengthOf(4);
        expect(latest().serverSideCompactionTokenThresholdByDefault).to.equal(100_000);
        preferences.set(SERVER_SIDE_COMPACTION_TOKEN_THRESHOLD_PREF, 150_000);
        await flush();
        expect(manager.created).to.have.lengthOf(5);
        expect(latest().serverSideCompactionTokenThresholdByDefault).to.equal(150_000);
        preferences.set(SERVER_SIDE_COMPACTION_PREF, 'disabled');
        await flush();
        expect(latest().serverSideCompactionEnabledByDefault).to.equal(false);
        preferences.set(SERVER_SIDE_COMPACTION_PREF, 'default');
        preferences.set(SERVER_SIDE_COMPACTION_TOKEN_THRESHOLD_PREF, undefined);
        await flush();
        expect(latest().serverSideCompactionEnabledByDefault).to.equal(false);
        expect(latest().serverSideCompactionTokenThresholdByDefault).to.equal(100_000);
    });

    it('forwards the proxy configuration and re-registers the models when it changes', async () => {
        preferences.values.set(MODELS_PREF, ['gpt-5.5']);
        preferences.values.set('http.proxy', 'http://proxy.example.com:3128');
        await start();

        expect(manager.proxyUrl).to.equal('http://proxy.example.com:3128');

        preferences.set('http.proxy', 'http://other.example.com:3128');
        await flush();

        expect(manager.proxyUrl).to.equal('http://other.example.com:3128');
        expect(registeredIds(manager.created[1])).to.deep.equal(['chatgpt/gpt-5.5']);
    });

    it('forwards the proxy bypass list and re-registers the models when it changes', async () => {
        preferences.values.set(MODELS_PREF, ['gpt-5.5']);
        preferences.values.set('http.noProxy', ['localhost']);
        await start();

        expect(manager.noProxy).to.deep.equal(['localhost']);

        preferences.set('http.noProxy', ['localhost', '.corp.internal']);
        await flush();

        expect(manager.noProxy).to.deep.equal(['localhost', '.corp.internal']);
        expect(registeredIds(manager.created[1])).to.deep.equal(['chatgpt/gpt-5.5']);
    });
});
