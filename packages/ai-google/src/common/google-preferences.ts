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

import { AI_CORE_PREFERENCES_TITLE, MODEL_PROVIDER_TYPE_DETAIL, ModelProviderTypeDetail } from '@theia/ai-core/lib/common/ai-core-preferences';
import { LINUX_ENV_HINT, nls, PreferenceSchema, PreferenceScope } from '@theia/core';

export const API_KEY_PREF = 'ai-features.google.apiKey';
export const ALLOW_ENV_API_KEY_PREF = 'ai-features.google.allowEnvironmentApiKey';
export const MODEL_OVERRIDES_PREF = 'ai-features.google.modelOverrides';
export const MAX_RETRIES = 'ai-features.google.maxRetriesOnErrors';
export const RETRY_DELAY_RATE_LIMIT = 'ai-features.google.retryDelayOnRateLimitError';
export const RETRY_DELAY_OTHER_ERRORS = 'ai-features.google.retryDelayOnOtherErrors';

export const GooglePreferencesSchema: PreferenceSchema = {
    defaultRestricted: true,
    properties: {
        [API_KEY_PREF]: {
            type: 'string',
            typeDetails: { [MODEL_PROVIDER_TYPE_DETAIL]: { label: 'Google' } satisfies ModelProviderTypeDetail },
            markdownDescription: nls.localize('theia/ai/google/apiKey/description',
                'Enter an API Key of your official Google AI (Gemini) Account. **Please note:** By using this preference the GOOGLE AI API key will be stored in clear text\
            on the machine running Theia. Use the environment variable `GOOGLE_API_KEY` to set the key securely.') + LINUX_ENV_HINT,
            title: AI_CORE_PREFERENCES_TITLE,
        },
        [ALLOW_ENV_API_KEY_PREF]: {
            type: 'boolean',
            default: false,
            scope: PreferenceScope.User,
            title: AI_CORE_PREFERENCES_TITLE,
            markdownDescription: nls.localize('theia/ai/google/allowEnvApiKey/description',
                'Allow Theia to use a Google AI (Gemini) API key found in the environment (`GOOGLE_API_KEY` / `GEMINI_API_KEY`). '
                + 'You are asked to confirm this once before the key is used; set it back to `false` to revoke consent.'),
        },
        [MODEL_OVERRIDES_PREF]: {
            type: 'array',
            default: [],
            items: {
                type: 'string'
            },
            title: AI_CORE_PREFERENCES_TITLE,
            markdownDescription: nls.localize('theia/ai/google/modelOverrides/description',
                'Override the models discovered from Google Gemini. When empty (default), the available models are discovered from the provider. '
                + 'Set explicit model ids to use exactly those instead; discovery is then not used at all.')
        },
        [MAX_RETRIES]: {
            type: 'integer',
            description: nls.localize('theia/ai/google/maxRetriesOnErrors/description',
                'Maximum number of retries in case of errors. If smaller than 1, then the retry logic is disabled'),
            title: AI_CORE_PREFERENCES_TITLE,
            default: 3,
            minimum: 0
        },
        [RETRY_DELAY_RATE_LIMIT]: {
            type: 'number',
            description: nls.localize('theia/ai/google/retryDelayOnRateLimitError/description',
                'Delay in seconds between retries in case of rate limit errors. See https://ai.google.dev/gemini-api/docs/rate-limits'),
            title: AI_CORE_PREFERENCES_TITLE,
            default: 60,
            minimum: 0
        },
        [RETRY_DELAY_OTHER_ERRORS]: {
            type: 'number',
            description: nls.localize('theia/ai/google/retryDelayOnOtherErrors/description',
                'Delay in seconds between retries in case of other errors (sometimes the Google GenAI reports errors such as incomplete JSON syntax returned from the model \
                or 500 Internal Server Error). Setting this to -1 prevents retries in these cases. Otherwise a retry happens either immediately (if set to 0) or after \
                this delay in seconds (if set to a positive number).'),
            title: AI_CORE_PREFERENCES_TITLE,
            default: -1,
            minimum: -1
        }
    }
};
