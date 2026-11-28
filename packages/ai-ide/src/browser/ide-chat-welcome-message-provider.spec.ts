// *****************************************************************************
// Copyright (C) 2026 Shu Chen and others.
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
import * as React from '@theia/core/shared/react';
import { LanguageModelStatus } from '@theia/ai-core/lib/common';
import { ModelDiscoveryStatus } from '@theia/ai-core/lib/common/model-discovery-status';
import { IdeChatWelcomeMessageProvider } from './ide-chat-welcome-message-provider.js';
disableJSDOM();

class TestWelcomeMessageProvider extends IdeChatWelcomeMessageProvider {
    analyze(): ReturnType<IdeChatWelcomeMessageProvider['analyzeModelConfiguration']> {
        return this.analyzeModelConfiguration();
    }
    async renderConfigurationScreen(): Promise<React.ReactElement<{ className: string }>> {
        this.modelConfig = await this.analyzeModelConfiguration();
        return this.renderModelConfigurationScreen() as React.ReactElement<{ className: string }>;
    }
}

describe('IdeChatWelcomeMessageProvider', () => {

    before(() => {
        disableJSDOM = enableJSDOM();
    });
    after(() => {
        disableJSDOM();
    });

    function createProvider(models: { status: LanguageModelStatus }[], providers: Partial<ModelDiscoveryStatus>[]): TestWelcomeMessageProvider {
        const provider = new TestWelcomeMessageProvider();
        const dependencies = provider as unknown as Record<string, unknown>;
        dependencies.languageModelRegistry = { getLanguageModels: async () => models };
        dependencies.discoveryStatus = { getStatuses: () => providers };
        return provider;
    }

    const copilotSignedOut: Partial<ModelDiscoveryStatus> = {
        providerId: 'copilot',
        state: 'no-credentials',
        message: 'Not signed in to GitHub Copilot. Sign in to discover the models it offers.'
    };

    it('reports no providers when neither models nor discovering providers are present', async () => {
        const provider = createProvider([], []);
        expect(await provider.analyze()).to.deep.equal({ hasModels: false, hasProviders: false, errorMessages: [] });
        expect((await provider.renderConfigurationScreen()).props.className).to.equal('theia-WelcomeMessage');
    });

    it('counts a discovering provider without models as installed and reports what it needs', async () => {
        const provider = createProvider([], [copilotSignedOut]);
        expect(await provider.analyze()).to.deep.equal({
            hasModels: false,
            hasProviders: true,
            errorMessages: ['Not signed in to GitHub Copilot. Sign in to discover the models it offers.']
        });
        expect((await provider.renderConfigurationScreen()).props.className).to.equal('theia-WelcomeMessage theia-WelcomeMessage-Main');
    });

    it('keeps the decision of an override that does not report hasProviders', async () => {
        class OverridingProvider extends TestWelcomeMessageProvider {
            protected override async analyzeModelConfiguration(): Promise<{ hasModels: boolean; errorMessages: string[] }> {
                return { hasModels: this.overrideHasModels, errorMessages: [] };
            }
            overrideHasModels = false;
        }
        const withoutModels = Object.assign(new OverridingProvider(), { discoveryStatus: { getStatuses: () => [copilotSignedOut] } });
        expect((await withoutModels.renderConfigurationScreen()).props.className).to.equal('theia-WelcomeMessage');
        const withModels = Object.assign(new OverridingProvider(), { overrideHasModels: true });
        expect((await withModels.renderConfigurationScreen()).props.className).to.equal('theia-WelcomeMessage theia-WelcomeMessage-Main');
    });

    it('reports providers that await consent or failed, but not those that are fine', async () => {
        const provider = createProvider([], [
            { providerId: 'a', state: 'awaiting-consent', message: 'Confirm the key' },
            { providerId: 'b', state: 'error', message: 'Request failed' },
            { providerId: 'c', state: 'ready', message: undefined },
            { providerId: 'd', state: 'fetching' },
            { providerId: 'e', state: 'idle' },
            { providerId: 'f', state: 'overridden', message: 'The model list is configured manually.' },
            { providerId: 'g', state: 'no-credentials' }
        ]);
        const { hasProviders, errorMessages } = await provider.analyze();
        expect(hasProviders).to.be.true;
        expect(errorMessages).to.deep.equal(['Confirm the key', 'Request failed']);
    });

    it('lists the messages of unavailable models and providers once each', async () => {
        const provider = createProvider([
            { status: { status: 'unavailable', message: 'No Hugging Face API key set' } },
            { status: { status: 'unavailable', message: 'No Hugging Face API key set' } },
            { status: { status: 'ready' } }
        ], [copilotSignedOut, copilotSignedOut]);
        expect(await provider.analyze()).to.deep.equal({
            hasModels: true,
            hasProviders: true,
            errorMessages: ['No Hugging Face API key set', 'Not signed in to GitHub Copilot. Sign in to discover the models it offers.']
        });
    });
});
