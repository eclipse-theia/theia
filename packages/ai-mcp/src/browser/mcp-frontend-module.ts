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

import '../../src/browser/style/mcp-server-dialog.css';
import '../../src/browser/style/mcp-configuration-widget.css';

import { CommandContribution } from '@theia/core';
import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution, OpenHandler, RemoteConnectionProvider, ServiceConnectionProvider } from '@theia/core/lib/browser';
import {
    MCPFrontendService,
    MCPServerManager,
    MCPServerManagerPath,
    MCPFrontendNotificationService
} from '../common/mcp-server-manager.js';
import { McpFrontendApplicationContribution } from './mcp-frontend-application-contribution.js';
import { MCPFrontendServiceImpl } from './mcp-frontend-service.js';
import { MCPFrontendNotificationServiceImpl } from './mcp-frontend-notification-service.js';
import { MCPServerManagerServerClientImpl } from './mcp-server-manager-server-client.js';
import { MCPServerManagerServer, MCPServerManagerServerClient, MCPServerManagerServerPath } from '../common/mcp-protocol.js';
import { MCPOAuthFrontendDelegate, MCPOAuthFrontendDelegateClient, mcpOAuthFrontendDelegatePath } from '../common/mcp-oauth.js';
import { MCPOAuthFrontendDelegateClientImpl } from './mcp-oauth-frontend-delegate-client.js';
import { WorkspaceRestrictionContribution } from '@theia/workspace/lib/browser/workspace-trust-service';
import { GenericCapabilitiesContribution } from '@theia/ai-core';
import { MCPGenericCapabilitiesContribution } from './mcp-generic-capabilities-contribution.js';
import { MCPServerEditor, MCPServerEditorImpl, MCPServerEditDialogFactory, MCPServerEditDialogParameters } from './mcp-server-editor.js';
import { MCPServerEditDialog, DEFAULT_MCP_SERVER_FORM_DATA } from './mcp-server-edit-dialog.js';
import { MCPServerInstallDialog, MCPServerInstallDialogFactory, MCPServerInstallDialogOptions } from './mcp-server-install-dialog.js';
import { McpServersConfigurationCategory } from './mcp-servers-configuration-category.js';
import { AiConfigurationCategory } from '@theia/ai-core-ui/lib/browser/ai-configuration/ai-configuration-category';
import { MCPConfigurationCommandContribution } from './mcp-configuration-command-contribution.js';
import { MCPInstallUriConfiguration } from './mcp-install-uri-configuration.js';
import { InstallMcpUriHandler } from './install-mcp-uri-handler.js';
import { JsonSchemaContribution } from '@theia/core/lib/browser/json-schema-store';
import { bindMcpJsonPreferences } from '../common/mcp-json-preferences.js';
import { McpJsonSchemaContribution } from './mcp-json-schema-contribution.js';
import { MCPServerConfigurationProvider, MCPServerConfigurationProviderImpl } from './mcp-server-configuration-provider.js';

export default new ContainerModule(bind => {
    bindMcpJsonPreferences(bind);
    bind(McpJsonSchemaContribution).toSelf().inSingletonScope();
    bind(JsonSchemaContribution).toService(McpJsonSchemaContribution);
    bind(MCPServerConfigurationProviderImpl).toSelf().inSingletonScope();
    bind(MCPServerConfigurationProvider).toService(MCPServerConfigurationProviderImpl);

    bind(McpFrontendApplicationContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(McpFrontendApplicationContribution);
    bind(WorkspaceRestrictionContribution).toService(McpFrontendApplicationContribution);
    bind(MCPFrontendService).to(MCPFrontendServiceImpl).inSingletonScope();
    bind(MCPFrontendNotificationService).to(MCPFrontendNotificationServiceImpl).inSingletonScope();

    bind(MCPServerEditDialogFactory).toFactory(ctx =>
        (parameters: MCPServerEditDialogParameters) => new MCPServerEditDialog(
            parameters.props,
            parameters.initialData ?? { ...DEFAULT_MCP_SERVER_FORM_DATA },
            parameters.existingServerNames,
            parameters.isEditing,
            () => ctx.container.get<MCPOAuthFrontendDelegate>(MCPOAuthFrontendDelegate).getEffectiveRedirectUrl()
        ));
    bind(MCPServerInstallDialogFactory).toFactory(ctx =>
        (options: MCPServerInstallDialogOptions) => new MCPServerInstallDialog(
            options,
            () => ctx.container.get<MCPOAuthFrontendDelegate>(MCPOAuthFrontendDelegate).getEffectiveRedirectUrl()
        ));
    bind(MCPServerEditorImpl).toSelf().inSingletonScope();
    bind(MCPServerEditor).toService(MCPServerEditorImpl);

    bind(McpServersConfigurationCategory).toSelf().inSingletonScope();
    bind(AiConfigurationCategory).toService(McpServersConfigurationCategory);
    bind(MCPConfigurationCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(MCPConfigurationCommandContribution);

    bind(MCPInstallUriConfiguration).toSelf().inSingletonScope();
    bind(InstallMcpUriHandler).toSelf().inSingletonScope();
    bind(OpenHandler).toService(InstallMcpUriHandler);

    bind(MCPGenericCapabilitiesContribution).toSelf().inSingletonScope();
    bind(GenericCapabilitiesContribution).toService(MCPGenericCapabilitiesContribution);
    bind(MCPServerManagerServerClient).to(MCPServerManagerServerClientImpl).inSingletonScope();
    bind(MCPOAuthFrontendDelegateClient).to(MCPOAuthFrontendDelegateClientImpl).inSingletonScope();

    bind(MCPOAuthFrontendDelegate).toDynamicValue(ctx => {
        const connection = ctx.container.get<ServiceConnectionProvider>(RemoteConnectionProvider);
        const client = ctx.container.get<MCPOAuthFrontendDelegateClient>(MCPOAuthFrontendDelegateClient);
        return connection.createProxy<MCPOAuthFrontendDelegate>(mcpOAuthFrontendDelegatePath, client);
    }).inSingletonScope();

    bind(MCPServerManagerServer).toDynamicValue(ctx => {
        const connection = ctx.container.get<ServiceConnectionProvider>(RemoteConnectionProvider);
        const client = ctx.container.get<MCPServerManagerServerClient>(MCPServerManagerServerClient);
        return connection.createProxy<MCPServerManagerServer>(MCPServerManagerServerPath, client);
    }).inSingletonScope();

    bind(MCPServerManager).toDynamicValue(ctx => {
        const mgrServer = ctx.container.get<MCPServerManagerServer>(MCPServerManagerServer);
        const connection = ctx.container.get<ServiceConnectionProvider>(RemoteConnectionProvider);
        const client = ctx.container.get<MCPFrontendNotificationService>(MCPFrontendNotificationService);
        const serverClient = ctx.container.get<MCPServerManagerServerClient>(MCPServerManagerServerClient);
        const backendServerManager = connection.createProxy<MCPServerManager>(MCPServerManagerPath, client);

        // Listen to server updates to clean up removed servers
        client.onDidUpdateMCPServers(() =>
            backendServerManager.getServerNames()
                .then(names => serverClient.cleanServers(names))
                .catch((error: unknown) => {
                    console.error('Error cleaning server descriptions:', error);
                }));

        // We proxy the MCPServerManager to override addOrUpdateServer and getServerDescription
        // to handle the resolve functions via the MCPServerManagerServerClient.
        return new Proxy(backendServerManager, {
            get(target: MCPServerManager, prop: PropertyKey): unknown {
                // override addOrUpdateServer to store the original description in the MCPServerManagerServerClient
                // to be used in resolveServerDescription if a resolve function is provided
                if (prop === 'addOrUpdateServer') {
                    return async function (this: MCPServerManager, ...args: [serverDescription: Parameters<MCPServerManager['addOrUpdateServer']>[0]]): Promise<void> {
                        const updated = serverClient.addServerDescription(args[0]);
                        await mgrServer.addOrUpdateServer(updated);
                    };
                }
                // override getServerDescription to mix in the resolve function from the client
                if (prop === 'getServerDescription') {
                    return async function (this: MCPServerManager, name: string): ReturnType<MCPServerManager['getServerDescription']> {
                        const description = await Reflect.apply(target.getServerDescription, target, [name]);
                        if (description) {
                            const resolveFunction = serverClient.getResolveFunction(name);
                            if (resolveFunction) {
                                return {
                                    ...description,
                                    resolve: resolveFunction
                                };
                            }
                        }
                        return description;
                    };
                }
                return Reflect.get(target, prop, target);
            }
        });
    }).inSingletonScope();
});
