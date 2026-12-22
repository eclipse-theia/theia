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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();

// @lumino/dragdrop (pulled in transitively via `codicon` from `@theia/core/lib/browser`) extends the
// DragEvent DOM global at module load, which JSDOM does not provide; stub it so the import succeeds.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
if (!(global as any).DragEvent) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (global as any).DragEvent = class DragEvent extends (global as any).Event { };
}

import { expect } from 'chai';
import { flushSync } from '@theia/core/shared/react-dom';
import { createRoot } from '@theia/core/shared/react-dom/client';
import { CommandRegistry, Emitter, nls } from '@theia/core';
import { MarkdownRenderer } from '@theia/core/lib/browser';
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
import { FrontendLanguageModelRegistry, LanguageModel } from '@theia/ai-core/lib/common';
import { ModelDiscoveryStatus } from '@theia/ai-core/lib/common/model-discovery-status';
import { AIActivationService, ModelDiscoveryStatusService } from '@theia/ai-core/lib/browser';
import { AiSettingsRowService } from '@theia/ai-core-ui/lib/browser/ai-configuration/components/ai-settings-row-service';
import { PreferenceService } from '@theia/core/lib/common';
import { WalkthroughService } from '@theia/getting-started/lib/browser/walkthrough-service';
import { IdeChatWelcomeMessageProvider } from './ide-chat-welcome-message-provider.js';

FrontendApplicationConfigProvider.set({});
disableJSDOM();

interface ModelConfig {
    hasModels: boolean;
    errorMessages: string[];
}

type ProviderProbe = IdeChatWelcomeMessageProvider & {
    init(): void;
    checkLanguageModelStatus(): Promise<void>;
    analyzeModelConfiguration(): Promise<ModelConfig>;
    _hasProviders: boolean;
    modelConfig: ModelConfig | undefined;
};

describe('IdeChatWelcomeMessageProvider', () => {

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    function createProvider(options: {
        models?: LanguageModel[];
        statuses?: ModelDiscoveryStatus[];
        providerPreferenceIds?: string[];
    } = {}): {
        provider: ProviderProbe;
        discoveryEmitter: Emitter<ModelDiscoveryStatus>;
        statuses: ModelDiscoveryStatus[];
    } {
        const models = options.models ?? [];
        const statuses = options.statuses ? [...options.statuses] : [];
        const providerPreferenceIds = options.providerPreferenceIds ?? [];
        const registryEmitter = new Emitter<void>();
        const discoveryEmitter = new Emitter<ModelDiscoveryStatus>();
        const prefEmitter = new Emitter<unknown>();
        const walkthroughEmitter = new Emitter<void>();
        const canRunEmitter = new Emitter<boolean>();
        const activeEmitter = new Emitter<boolean>();

        const provider = new IdeChatWelcomeMessageProvider() as ProviderProbe;
        const deps = provider as unknown as Record<string, unknown>;
        deps.markdownRenderer = {
            render: (md: { value: string }) => {
                const element = document.createElement('div');
                element.textContent = md.value;
                return { element, dispose: () => { } };
            }
        } as unknown as MarkdownRenderer;
        deps.commandRegistry = {
            executeCommand: async () => undefined
        } as unknown as CommandRegistry;
        deps.languageModelRegistry = {
            getLanguageModels: async () => models,
            onChange: registryEmitter.event
        } as unknown as FrontendLanguageModelRegistry;
        deps.preferenceService = {
            ready: Promise.resolve(),
            get: (_key: string, defaultValue?: unknown) => defaultValue,
            set: async () => undefined,
            onPreferenceChanged: prefEmitter.event
        } as unknown as PreferenceService;
        deps.activationService = {
            isActive: true,
            canRun: true,
            onDidChangeCanRun: canRunEmitter.event,
            onDidChangeActiveStatus: activeEmitter.event
        } as unknown as AIActivationService;
        deps.walkthroughService = {
            getStepProgress: () => ({ completed: 0, total: 0 }),
            onDidChangeWalkthroughs: walkthroughEmitter.event
        } as unknown as WalkthroughService;
        deps.discoveryStatus = {
            getStatuses: () => statuses,
            onDidChange: discoveryEmitter.event
        } as unknown as ModelDiscoveryStatusService;
        deps.settingsRowService = {
            aiFeaturePreferenceIds: () => providerPreferenceIds,
            isModelProviderPreference: (id: string) => providerPreferenceIds.includes(id)
        } as unknown as AiSettingsRowService;

        provider.init();
        return { provider, discoveryEmitter, statuses };
    }

    function renderText(provider: IdeChatWelcomeMessageProvider): string {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        flushSync(() => root.render(provider.renderWelcomeMessage()));
        const text = container.textContent ?? '';
        flushSync(() => root.unmount());
        container.remove();
        return text;
    }

    it('shows the no-providers message when neither models nor providers are present', async () => {
        const { provider } = createProvider({ models: [], statuses: [], providerPreferenceIds: [] });
        await provider.checkLanguageModelStatus();

        expect(provider._hasProviders).to.equal(false);
        const text = renderText(provider);
        expect(text).to.include('No Language Model Providers Available');
        expect(text).to.include('No language model provider packages are installed in this IDE');
    });

    it('shows the configure-provider screen when a provider is registered and awaiting sign-in', async () => {
        const { provider } = createProvider({
            models: [],
            statuses: [{
                providerId: 'copilot',
                label: 'GitHub Copilot',
                state: 'no-credentials',
                message: 'Not signed in to GitHub Copilot. Sign in to discover the models it offers.'
            }]
        });
        await provider.checkLanguageModelStatus();

        expect(provider.modelConfig?.hasModels).to.equal(false);
        expect(provider._hasProviders).to.equal(true);
        expect(provider.modelConfig?.errorMessages).to.deep.equal([
            'Not signed in to GitHub Copilot. Sign in to discover the models it offers.'
        ]);

        const text = renderText(provider);
        expect(text).to.include('Configure a Language Model');
        expect(text).to.include('Not signed in to GitHub Copilot. Sign in to discover the models it offers.');
        expect(text).to.not.include('No language model provider packages are installed in this IDE');
    });

    it('detects non-discovery providers such as Ollama via preference metadata', async () => {
        const { provider } = createProvider({
            models: [],
            statuses: [],
            providerPreferenceIds: ['ai-features.ollama.ollamaHost']
        });
        await provider.checkLanguageModelStatus();

        expect(provider._hasProviders).to.equal(true);
        const text = renderText(provider);
        expect(text).to.include('Configure a Language Model');
        expect(text).to.not.include('No language model provider packages are installed in this IDE');
    });

    it('does not treat Claude Code or Codex as Theia language model providers', async () => {
        const { provider } = createProvider({
            models: [],
            statuses: [],
            providerPreferenceIds: [
                'ai-features.claudeCode.executablePath',
                'ai-features.codex.apiKey'
            ]
        });
        await provider.checkLanguageModelStatus();

        expect(provider._hasProviders).to.equal(false);
        const text = renderText(provider);
        expect(text).to.include('No Language Model Providers Available');
    });

    it('ignores ready, overridden, idle, and disabled discovery statuses in errorMessages', async () => {
        const { provider } = createProvider({
            models: [{
                id: 'openai/gpt-4',
                status: { status: 'unavailable', message: 'API key missing' }
            } as LanguageModel],
            statuses: [
                {
                    providerId: 'openai',
                    label: 'OpenAI',
                    state: 'no-credentials',
                    message: 'API key missing'
                },
                {
                    providerId: 'anthropic',
                    label: 'Anthropic',
                    state: 'ready',
                    message: 'Loaded 3 models'
                },
                {
                    providerId: 'openAiOfficial',
                    label: 'OpenAI',
                    state: 'overridden',
                    message: 'The model list is configured manually.'
                },
                {
                    providerId: 'copilot',
                    label: 'GitHub Copilot',
                    state: 'no-credentials',
                    stateLabel: nls.localizeByDefault('Disabled'),
                    message: 'The GitHub Copilot provider is disabled. Enable it to discover models.'
                },
                {
                    providerId: 'google',
                    label: 'Google',
                    state: 'error',
                    message: 'Request timed out'
                }
            ]
        });
        await provider.checkLanguageModelStatus();

        expect(provider._hasProviders).to.equal(true);
        expect(provider.modelConfig?.errorMessages).to.deep.equal([
            'API key missing',
            'Google: Request timed out'
        ]);
    });

    it('updates status when discoveryStatus fires onDidChange', async () => {
        const { provider, discoveryEmitter, statuses } = createProvider({ models: [], statuses: [] });
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(provider._hasProviders).to.equal(false);

        const nextStatus: ModelDiscoveryStatus = {
            providerId: 'copilot',
            label: 'GitHub Copilot',
            state: 'no-credentials',
            message: 'Sign in required'
        };
        statuses.push(nextStatus);
        discoveryEmitter.fire(nextStatus);
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(provider._hasProviders).to.equal(true);
        expect(provider.modelConfig?.errorMessages).to.deep.equal(['Sign in required']);
    });
});
