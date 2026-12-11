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

import { ConnectionHandler, PreferenceContribution, RpcConnectionHandler } from '@theia/core';
import { ConnectionContainerModule } from '@theia/core/lib/node/messaging/connection-container-module';
import { ContainerModule, interfaces } from '@theia/core/shared/inversify';
import {
    CHATGPT_AUTH_SERVICE_PATH,
    CHATGPT_LANGUAGE_MODELS_MANAGER_PATH,
    ChatGptAuthService,
    ChatGptAuthServiceClient,
    ChatGptLanguageModelsManager,
    ChatGptPreferencesSchema
} from '../common/index.js';
import { ChatGptAuthServiceImpl, createRemoteAuthService } from './chatgpt-auth-service-impl.js';
import { ChatGptAuthServiceConfig, ChatGptBackendAuthService, DEFAULT_CHATGPT_AUTH_SERVICE_CONFIG } from './chatgpt-auth-service.js';
import { ChatGptAuthServiceRouter } from './chatgpt-auth-service-router.js';
import { ChatGptCodexAuthService, ChatGptCodexAuthServiceConfig } from './chatgpt-codex-auth-service.js';
import { CHATGPT_CLIENT_ID as CODEX_CLIENT_ID } from './chatgpt-codex-oauth.js';
import { ChatGptLanguageModelsManagerImpl } from './chatgpt-language-models-manager-impl.js';
import { ChatGptModelCatalog } from './chatgpt-model-catalog.js';
import { ChatGptCodexResponseApiUtils, ChatGptResponseApiUtils } from './chatgpt-response-api-utils.js';

// The language model registry is scoped to a frontend connection, hence so is the manager driving it.
const chatGptConnectionModule = ConnectionContainerModule.create(({ bind }) => {
    bind(ChatGptLanguageModelsManagerImpl).toSelf().inSingletonScope();
    bind(ChatGptLanguageModelsManager).toService(ChatGptLanguageModelsManagerImpl);
    bind(ConnectionHandler).toDynamicValue(ctx =>
        new RpcConnectionHandler(CHATGPT_LANGUAGE_MODELS_MANAGER_PATH, () => ctx.container.get(ChatGptLanguageModelsManager))
    ).inSingletonScope();
    bind(ConnectionHandler).toDynamicValue(ctx =>
        new RpcConnectionHandler<ChatGptAuthServiceClient>(CHATGPT_AUTH_SERVICE_PATH, client => {
            // The service is owned by the backend container because all frontends share the same stored credentials.
            const authService = ctx.container.get<ChatGptBackendAuthService>(ChatGptBackendAuthService);
            const registration = authService.addClient(client);
            client.onDidCloseConnection(() => registration.dispose());
            return createRemoteAuthService(authService);
        })
    ).inSingletonScope();
});

function validateCredentialStorage<T extends ChatGptAuthServiceImpl>({ container }: interfaces.Context, service: T): T {
    const oss = container.get<ChatGptAuthServiceConfig>(ChatGptAuthServiceConfig);
    const codex = container.get<ChatGptCodexAuthServiceConfig>(ChatGptCodexAuthServiceConfig);
    if (oss.storageId === codex.storageId) {
        throw new Error('ChatGPT OSS and Codex backend authentication configurations must use distinct storageId values.');
    }
    return service;
}

export default new ContainerModule(bind => {
    bind(PreferenceContribution).toConstantValue({ schema: ChatGptPreferencesSchema });
    bind(ChatGptAuthServiceConfig).toConstantValue(DEFAULT_CHATGPT_AUTH_SERVICE_CONFIG);
    bind(ChatGptAuthServiceImpl).toSelf().inSingletonScope().onActivation(validateCredentialStorage);
    bind(ChatGptCodexAuthServiceConfig).toDynamicValue(ctx => {
        const config = ctx.container.get<ChatGptAuthServiceConfig>(ChatGptAuthServiceConfig);
        return { ...config, clientId: CODEX_CLIENT_ID, callbackHost: 'localhost', storageId: 'codex' };
    }).inSingletonScope();
    bind(ChatGptCodexAuthService).toSelf().inSingletonScope().onActivation(validateCredentialStorage);
    bind(ChatGptAuthServiceRouter).toSelf().inSingletonScope();
    bind(ChatGptBackendAuthService).toService(ChatGptAuthServiceRouter);
    bind(ChatGptAuthService).toService(ChatGptBackendAuthService);
    // Owned by the backend container as well, so all frontends share one listing of the account's models.
    bind(ChatGptModelCatalog).toSelf().inSingletonScope();
    // Bound under its own symbol so that the OpenAI models keep using the unmodified `OpenAiResponseApiUtils`.
    bind(ChatGptResponseApiUtils).toSelf().inSingletonScope();
    bind(ChatGptCodexResponseApiUtils).toSelf().inSingletonScope();
    bind(ConnectionContainerModule).toConstantValue(chatGptConnectionModule);
});
