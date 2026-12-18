// *****************************************************************************
// Copyright (C) 2024 EclipseSource GmbH.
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
import { ContainerModule } from '@theia/core/shared/inversify';
import {
    LanguageModelFrontendDelegateImpl,
    LanguageModelRegistryFrontendDelegateImpl,
} from './language-model-frontend-delegate.js';
import {
    ConnectionHandler,
    PreferenceContribution,
    RpcConnectionHandler,
    bindContributionProvider,
} from '@theia/core';
import {
    ConnectionContainerModule
} from '@theia/core/lib/node/messaging/connection-container-module';
import {
    LanguageModelRegistry,
    LanguageModelProvider,
    PromptService,
    PromptServiceImpl,
    LanguageModelDelegateClient,
    LanguageModelFrontendDelegate,
    LanguageModelRegistryFrontendDelegate,
    languageModelDelegatePath,
    languageModelRegistryDelegatePath,
    LanguageModelRegistryClient,
    TokenUsageService,
    TokenUsageServiceClient,
    TOKEN_USAGE_SERVICE_PATH,
    ToolCallExecutor,
    ToolCallExecutorImpl
} from '../common/index.js';
import { BackendLanguageModelRegistryImpl } from './backend-language-model-registry.js';
import { TokenUsageServiceImpl } from './token-usage-service-impl.js';
import { ModelSnapshotStore, ModelSnapshotStoreImpl } from './model-snapshot-store.js';
import { OAuthCredentialFileStore, OAuthCredentialFileStoreImpl } from './oauth-credential-file-store.js';
import { ModelDiscoveryFetcher, ModelDiscoveryFetcherImpl } from './model-discovery-fetcher.js';
import { AgentSettingsPreferenceSchema } from '../common/agent-preferences.js';
import { bindAICorePreferences } from '../common/ai-core-preferences.js';

// We use a connection module to handle AI services separately for each frontend.
const aiCoreConnectionModule = ConnectionContainerModule.create(({ bind, bindBackendService, bindFrontendService }) => {
    bindContributionProvider(bind, LanguageModelProvider);
    bind(BackendLanguageModelRegistryImpl).toSelf().inSingletonScope();
    bind(LanguageModelRegistry).toService(BackendLanguageModelRegistryImpl);

    bind(TokenUsageService).to(TokenUsageServiceImpl).inSingletonScope();

    bind(ConnectionHandler)
        .toDynamicValue(
            ({ container }) =>
                new RpcConnectionHandler<TokenUsageServiceClient>(
                    TOKEN_USAGE_SERVICE_PATH,
                    client => {
                        const service = container.get<TokenUsageService>(TokenUsageService);
                        service.setClient(client);
                        return service;
                    }
                )
        )
        .inSingletonScope();

    bind(LanguageModelRegistryFrontendDelegate).to(LanguageModelRegistryFrontendDelegateImpl).inSingletonScope();
    bind(ConnectionHandler)
        .toDynamicValue(
            ctx =>
                new RpcConnectionHandler<LanguageModelRegistryClient>(
                    languageModelRegistryDelegatePath,
                    client => {
                        const registryDelegate = ctx.container.get<LanguageModelRegistryFrontendDelegateImpl>(
                            LanguageModelRegistryFrontendDelegate
                        );
                        registryDelegate.setClient(client);
                        return registryDelegate;
                    }
                )
        )
        .inSingletonScope();

    bind(LanguageModelFrontendDelegateImpl).toSelf().inSingletonScope();
    bind(LanguageModelFrontendDelegate).toService(LanguageModelFrontendDelegateImpl);
    bind(ConnectionHandler)
        .toDynamicValue(
            ({ container }) =>
                new RpcConnectionHandler<LanguageModelDelegateClient>(
                    languageModelDelegatePath,
                    client => {
                        const service =
                            container.get<LanguageModelFrontendDelegateImpl>(
                                LanguageModelFrontendDelegateImpl
                            );
                        service.setClient(client);
                        return service;
                    }
                )
        )
        .inSingletonScope();

    bind(PromptServiceImpl).toSelf().inSingletonScope();
    bind(PromptService).toService(PromptServiceImpl);
});

export default new ContainerModule(bind => {
    bind(PreferenceContribution).toConstantValue({ schema: AgentSettingsPreferenceSchema });
    bindAICorePreferences(bind);
    bind(ToolCallExecutorImpl).toSelf().inSingletonScope();
    bind(ToolCallExecutor).toService(ToolCallExecutorImpl);
    // Bound in the root container: the snapshots are per provider, not per frontend connection,
    // and the provider managers resolving them live in connection-scoped child containers.
    bind(ModelSnapshotStoreImpl).toSelf().inSingletonScope();
    bind(ModelSnapshotStore).toService(ModelSnapshotStoreImpl);
    bind(OAuthCredentialFileStoreImpl).toSelf().inSingletonScope();
    bind(OAuthCredentialFileStore).toService(OAuthCredentialFileStoreImpl);
    bind(ModelDiscoveryFetcherImpl).toSelf().inSingletonScope();
    bind(ModelDiscoveryFetcher).toService(ModelDiscoveryFetcherImpl);
    bind(ConnectionContainerModule).toConstantValue(aiCoreConnectionModule);
});
