// *****************************************************************************
// Copyright (C) 2024 TypeFox GmbH.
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

import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { inject, injectable } from '@theia/core/shared/inversify';
import { OLLAMA_REASONING_SUPPORT, OllamaLanguageModelsManager, OllamaModelDescription } from '../common/index.js';
import { HOST_PREF, MODELS_PREF, REQUEST_TIMEOUT_PREF } from '../common/ollama-preferences.js';
import { PreferenceService } from '@theia/core';

const OLLAMA_PROVIDER_ID = 'ollama';
@injectable()
export class OllamaFrontendApplicationContribution implements FrontendApplicationContribution {

    @inject(PreferenceService)
    protected preferenceService: PreferenceService;

    @inject(OllamaLanguageModelsManager)
    protected manager: OllamaLanguageModelsManager;

    protected prevModels: string[] = [];

    onStart(): void {
        this.preferenceService.ready.then(() => {
            const host = this.preferenceService.get<string>(HOST_PREF);
            this.manager.setHost(host || undefined);

            const proxyUri = this.preferenceService.get<string>('http.proxy', undefined);
            const noProxy = this.preferenceService.get<string[]>('http.noProxy', undefined);
            this.manager.setProxyUrl(proxyUri, noProxy);

            const requestTimeout = this.preferenceService.get<number>(REQUEST_TIMEOUT_PREF);
            this.manager.setRequestTimeout(requestTimeout);

            const models = this.preferenceService.get<string[]>(MODELS_PREF, []);
            this.manager.createOrUpdateLanguageModels(...models.map(modelId => this.createOllamaModelDescription(modelId)));
            this.prevModels = [...models];

            this.preferenceService.onPreferenceChanged(event => {
                if (event.preferenceName === HOST_PREF) {
                    this.manager.setHost(this.preferenceService.get<string>(HOST_PREF));
                    this.updateAllModels();
                } else if (event.preferenceName === MODELS_PREF) {
                    this.handleModelChanges(this.preferenceService.get<string[]>(MODELS_PREF, []));
                } else if (event.preferenceName === 'http.proxy' || event.preferenceName === 'http.noProxy') {
                    this.manager.setProxyUrl(
                        this.preferenceService.get<string>('http.proxy', undefined),
                        this.preferenceService.get<string[]>('http.noProxy', undefined)
                    );
                    this.updateAllModels();
                } else if (event.preferenceName === REQUEST_TIMEOUT_PREF) {
                    this.manager.setRequestTimeout(this.preferenceService.get<number>(REQUEST_TIMEOUT_PREF));
                    this.updateAllModels();
                }
            });
        });
    }

    protected updateAllModels(): void {
        const models = this.preferenceService.get<string[]>(MODELS_PREF, []);
        this.manager.createOrUpdateLanguageModels(...models.map(modelId => this.createOllamaModelDescription(modelId)));
    }

    protected handleModelChanges(newModels: string[]): void {
        const oldModels = new Set(this.prevModels);
        const updatedModels = new Set(newModels);

        const modelsToRemove = [...oldModels].filter(model => !updatedModels.has(model));
        const modelsToAdd = [...updatedModels].filter(model => !oldModels.has(model));

        this.manager.removeLanguageModels(...modelsToRemove);
        this.manager.createOrUpdateLanguageModels(...modelsToAdd.map(modelId => this.createOllamaModelDescription(modelId)));
        this.prevModels = newModels;
    }

    protected createOllamaModelDescription(modelId: string): OllamaModelDescription {
        const id = `${OLLAMA_PROVIDER_ID}/${modelId}`;

        return {
            id: id,
            model: modelId,
            // Whether the underlying model supports thinking is checked per-request via `ollama.show`;
            // for non-thinking models the reasoning level is silently ignored, so it's safe to always
            // advertise reasoning support and let the runtime decide.
            reasoningSupport: OLLAMA_REASONING_SUPPORT
        };
    }
}
