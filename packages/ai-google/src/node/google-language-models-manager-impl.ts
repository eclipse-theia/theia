// *****************************************************************************
// Copyright (C) 2025 EclipseSource GmbH.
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

import {
    ApiKeySource, DiscoveredModel, DiscoveredModels, LanguageModelRegistry, LanguageModelStatus, ModelDiscoveryResult, ReasoningApi, ReasoningSupport
} from '@theia/ai-core';
import { ModelDiscoveryFetcher } from '@theia/ai-core/lib/node';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { ApiError, Model } from '@google/genai';
import { createGoogleClient, GoogleLanguageModelFactory, GoogleModel } from './google-language-model.js';
import { GOOGLE_SERVER_TOOLS } from './google-server-tools.js';
import { GoogleLanguageModelsManager, GoogleModelDescription } from '../common/index.js';
import { ILogger } from '@theia/core';

const GOOGLE_SNAPSHOT_FILE = 'google-models.json';

export interface GoogleLanguageModelRetrySettings {
    maxRetriesOnErrors: number;
    retryDelayOnRateLimitError: number;
    retryDelayOnOtherErrors: number;
}

const GEMINI_REASONING_SUPPORT: ReasoningSupport = {
    supportedLevels: ['off', 'minimal', 'low', 'medium', 'high', 'auto'],
    defaultLevel: 'auto'
};

// Gemini 4 always thinks and rejects the `minimal` level of Gemini 3.
const GEMINI_4_REASONING_SUPPORT: ReasoningSupport = {
    supportedLevels: ['low', 'medium', 'high', 'auto'],
    defaultLevel: 'auto'
};

// Gemini 4 Neon and Hydrogen additionally accept `xhigh`; Argon and Carbon reject it.
const GEMINI_4_XHIGH_REASONING_SUPPORT: ReasoningSupport = {
    supportedLevels: ['low', 'medium', 'high', 'xhigh', 'auto'],
    defaultLevel: 'auto'
};

/**
 * Maps a Gemini model id to its reasoning API shape (Gemini 3 and 4 → `effort`, Gemini 2.5 → `budget`).
 * Inferred from the id because /v1beta/models only exposes a single `thinking` boolean.
 */
export function reasoningApiFromModelId(modelId: string): ReasoningApi | undefined {
    if (/^gemini-[34](?:\.|-)/i.test(modelId)) {
        return 'effort';
    }
    if (/^gemini-2\.5(?:-|$)/i.test(modelId)) {
        return 'budget';
    }
    return undefined;
}

/** The reasoning levels of a Gemini model that supports reasoning, inferred from its id. */
export function reasoningSupportFromModelId(modelId: string): ReasoningSupport {
    if (/^gemini-4-(?:neon|hydrogen)(?:-|$)/i.test(modelId)) {
        return GEMINI_4_XHIGH_REASONING_SUPPORT;
    }
    return /^gemini-4(?:\.|-)/i.test(modelId) ? GEMINI_4_REASONING_SUPPORT : GEMINI_REASONING_SUPPORT;
}

interface ResolvedModelMetadata {
    maxInputTokens?: number;
    reasoningSupport?: ReasoningSupport;
    reasoningApi?: ReasoningApi;
}

@injectable()
export class GoogleLanguageModelsManagerImpl implements GoogleLanguageModelsManager {
    protected _apiKey: string | undefined;
    /**
     * Whether a key found in the environment may be used. Withheld until the user confirms it, so the
     * gate sits on the key itself: every path that reaches for one — discovery, a custom endpoint, a
     * manually configured model — is covered, and revoking the consent takes effect at once.
     */
    protected _allowEnvironmentApiKey = false;
    protected retrySettings: GoogleLanguageModelRetrySettings = {
        maxRetriesOnErrors: 3,
        retryDelayOnRateLimitError: 60,
        retryDelayOnOtherErrors: -1
    };
    // Cached `/v1beta/models` lookups keyed by model id. Successful lookups are kept for the process lifetime;
    // failed lookups are evicted so the next call retries.
    protected readonly modelInfoCache = new Map<string, Promise<Model>>();

    @inject(LanguageModelRegistry)
    protected readonly languageModelRegistry: LanguageModelRegistry;

    @inject(GoogleLanguageModelFactory)
    protected readonly googleLanguageModelFactory: GoogleLanguageModelFactory;

    @inject(ILogger) @named('ai-google:GoogleLanguageModelsManagerImpl')
    protected readonly logger: ILogger;

    @inject(ModelDiscoveryFetcher)
    protected readonly discoveryFetcher: ModelDiscoveryFetcher;

    get apiKey(): string | undefined {
        return this._apiKey ?? (this._allowEnvironmentApiKey ? process.env.GOOGLE_API_KEY ?? process.env.GEMINI_API_KEY : undefined);
    }

    async getApiKeySource(): Promise<ApiKeySource> {
        if (this._apiKey) {
            return 'preference';
        }
        if (process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY) {
            return 'environment';
        }
        return 'none';
    }

    async fetchAvailableModels(): Promise<ModelDiscoveryResult> {
        const apiKey = this.apiKey;
        if (!apiKey) {
            return { models: [], fromCache: false };
        }
        return this.discoveryFetcher.fetch({
            snapshotFile: GOOGLE_SNAPSHOT_FILE,
            providerLabel: 'Google',
            listModels: async () => this.toDiscoveredModels(await this.listModels(apiKey)),
            isRetryable: error => this.isRetryableError(error),
            isCredentialError: error => this.isCredentialError(error)
        });
    }

    /**
     * Maps the endpoint's entries onto {@link DiscoveredModel}s. Gemini ids carry no release date
     * today, so collapsing dated variants is a no-op here; it is applied all the same, so a provider
     * that starts pinning releases does not quietly multiply the list.
     */
    protected toDiscoveredModels(models: Model[]): DiscoveredModel[] {
        const byId = new Map<string, DiscoveredModel>();
        for (const model of models) {
            // Only models usable for chat/content generation; older SDKs may omit the field.
            if (model.supportedActions && !model.supportedActions.includes('generateContent')) {
                continue;
            }
            const id = (model.name ?? '').replace(/^models\//, '');
            if (id.length > 0 && this.isChatModelId(id) && !byId.has(id)) {
                byId.set(id, { id, label: model.displayName, description: model.description });
            }
        }
        return DiscoveredModels.withUndatedAliases([...byId.values()]);
    }

    /**
     * Heuristic for the Gemini chat models among the entries that are left once {@link toDiscoveredModels}
     * has dropped what cannot generate content at all. Two things remain to be excluded, and both
     * report `generateContent` like a chat model: a model that does something other than produce text
     * from a conversation (an image, including the `nano-banana` image models, speech, a transcription),
     * and one that answers through an agentic API of its own (deep research, computer use, robotics). Everything outside the `gemini-*` family goes too — Gemma, LearnLM —
     * since being able to generate content does not make a model one of the models this provider is
     * about. Anything this misses can be configured as a custom endpoint.
     *
     * The Live API models need no term of their own: they report `bidiGenerateContent`, so the
     * capability check has already left them out.
     *
     * Without a release date to go by, the ranking that decides which models the chat input offers
     * falls back to the numbers in the id, and those only mean a version within this family: a
     * parameter count (`gemma-3-27b-it`) or an experiment date would otherwise read as the newest
     * model there is.
     */
    protected isChatModelId(id: string): boolean {
        if (!/^gemini-/.test(id)) {
            return false;
        }
        return !/(image|nano-banana|tts|transcribe|deep-research|computer-use|robotics)/.test(id);
    }

    /**
     * Retry transient network errors; auth/quota errors fail fast. The SDK reports them as plain
     * errors, so there is nothing to match on but the message.
     */
    protected isRetryableError(error: unknown): boolean {
        const message = (error instanceof Error ? `${error.name} ${error.message}` : String(error)).toLowerCase();
        return /econn|etimedout|enotfound|network|fetch failed|socket|timeout|aborted/.test(message);
    }

    /**
     * Whether the API refused the key. Besides 401 and 403, the Gemini API answers an invalid or expired
     * key with a 400 whose body gives `API_KEY_INVALID` as the reason.
     */
    protected isCredentialError(error: unknown): boolean {
        if (!(error instanceof ApiError)) {
            return false;
        }
        return error.status === 401 || error.status === 403 || (error.status === 400 && error.message.includes('API_KEY_INVALID'));
    }

    /** Iterates the (auto-paginated) `/v1beta/models` endpoint. Overridable for testing. */
    protected async listModels(apiKey: string): Promise<Model[]> {
        const genAI = createGoogleClient({ apiKey });
        const models: Model[] = [];
        for await (const model of await genAI.models.list()) {
            models.push(model);
        }
        return models;
    }

    protected calculateStatus(effectiveApiKey: string | undefined): LanguageModelStatus {
        return effectiveApiKey
            ? { status: 'ready' }
            : { status: 'unavailable', message: 'No Google API key set' };
    }

    async createOrUpdateLanguageModels(...modelDescriptions: GoogleModelDescription[]): Promise<void> {
        await Promise.all(modelDescriptions.map(description => this.createOrUpdateLanguageModel(description)));
    }

    protected async createOrUpdateLanguageModel(modelDescription: GoogleModelDescription): Promise<void> {
        const model = await this.languageModelRegistry.getLanguageModel(modelDescription.id);
        const apiKeyProvider = () => {
            if (modelDescription.apiKey === true) {
                return this.apiKey;
            }
            if (modelDescription.apiKey) {
                return modelDescription.apiKey;
            }
            return undefined;
        };
        const retrySettingsProvider = () => this.retrySettings;

        const apiKey = apiKeyProvider();
        const status = this.calculateStatus(apiKey);
        const metadata = await this.resolveMetadata(modelDescription, apiKey);

        if (model) {
            if (!(model instanceof GoogleModel)) {
                this.logger.warn(`Gemini: model ${modelDescription.id} is not a Gemini model`);
                return;
            }
            await this.languageModelRegistry.patchLanguageModel<GoogleModel>(modelDescription.id, {
                model: modelDescription.model,
                enableStreaming: modelDescription.enableStreaming,
                apiKey: apiKeyProvider,
                retrySettings: retrySettingsProvider,
                status,
                reasoningSupport: metadata.reasoningSupport,
                reasoningApi: metadata.reasoningApi,
                maxInputTokens: metadata.maxInputTokens
            });
        } else {
            this.languageModelRegistry.addLanguageModels([
                this.googleLanguageModelFactory({
                    id: modelDescription.id,
                    model: modelDescription.model,
                    status,
                    enableStreaming: modelDescription.enableStreaming,
                    apiKey: apiKeyProvider,
                    retrySettings: retrySettingsProvider,
                    reasoningSupport: metadata.reasoningSupport,
                    reasoningApi: metadata.reasoningApi,
                    maxInputTokens: metadata.maxInputTokens,
                    serverTools: GOOGLE_SERVER_TOOLS
                })
            ]);
        }
    }

    /** Description overrides win over the values derived from /v1beta/models. */
    protected async resolveMetadata(description: GoogleModelDescription, apiKey: string | undefined): Promise<ResolvedModelMetadata> {
        const info = await this.fetchModelInfo(description, apiKey);
        const reasoningApi = description.reasoningApi ?? this.deriveReasoningApi(description.model, info);
        return {
            maxInputTokens: info?.inputTokenLimit,
            reasoningSupport: description.reasoningSupport ?? (reasoningApi ? reasoningSupportFromModelId(description.model) : undefined),
            reasoningApi
        };
    }

    protected async fetchModelInfo(modelDescription: GoogleModelDescription, apiKey: string | undefined): Promise<Model | undefined> {
        if (!apiKey) {
            return undefined;
        }
        const cacheKey = modelDescription.model;
        const cached = this.modelInfoCache.get(cacheKey);
        if (cached) {
            return cached;
        }
        const fetchPromise = this.retrieveModelInfo(modelDescription, apiKey);
        this.modelInfoCache.set(cacheKey, fetchPromise);
        try {
            return await fetchPromise;
        } catch (error) {
            this.modelInfoCache.delete(cacheKey);
            this.logger.warn(`Gemini: failed to retrieve model info for '${modelDescription.id}':`,
                error instanceof Error ? error.message : error);
            return undefined;
        }
    }

    protected retrieveModelInfo(modelDescription: GoogleModelDescription, apiKey: string): Promise<Model> {
        const genAI = createGoogleClient({ apiKey });
        return genAI.models.get({ model: modelDescription.model });
    }

    /** API `thinking=false` disables reasoning even when the model id suggests support. */
    protected deriveReasoningApi(modelId: string, info: Model | undefined): ReasoningApi | undefined {
        if (info?.thinking === false) {
            return undefined;
        }
        return reasoningApiFromModelId(modelId);
    }

    removeLanguageModels(...modelIds: string[]): void {
        this.languageModelRegistry.removeLanguageModels(modelIds);
    }

    setAllowEnvironmentApiKey(allowed: boolean): void {
        this._allowEnvironmentApiKey = allowed;
    }

    setApiKey(apiKey: string | undefined): void {
        if (apiKey) {
            this._apiKey = apiKey;
        } else {
            this._apiKey = undefined;
        }
    }

    setMaxRetriesOnErrors(maxRetries: number): void {
        this.retrySettings.maxRetriesOnErrors = maxRetries;
    }

    setRetryDelayOnRateLimitError(retryDelay: number): void {
        this.retrySettings.retryDelayOnRateLimitError = retryDelay;
    }

    setRetryDelayOnOtherErrors(retryDelay: number): void {
        this.retrySettings.retryDelayOnOtherErrors = retryDelay;
    }
}
