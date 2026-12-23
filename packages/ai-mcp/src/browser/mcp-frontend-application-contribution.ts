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

import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { isRemoteMCPServerDescription, MCPOAuthFrontendDelegate, MCPServerDescription, MCPServerManager, MCPServerStatus } from '../common/index.js';
import { MCP_JSON_SECTION } from '../common/mcp-json-preferences.js';
import { MCP_USE_WORKSPACE_AS_ROOT_PREF } from '../common/mcp-preferences.js';
import { MCPFrontendNotificationService, MCPFrontendService } from '../common/mcp-server-manager.js';
import { JSONObject } from '@theia/core/shared/@lumino/coreutils';
import { MessageService, PreferenceService, PreferenceUtils, Progress, ILogger, isObject, URI } from '@theia/core';
import { cancelled } from '@theia/core/lib/common/cancellation';
import { nls } from '@theia/core/lib/common/nls';
import { VariableResolverService } from '@theia/variable-resolver/lib/browser';
import { AiConfigurationService } from '@theia/ai-core/lib/common/ai-configuration-service';
import {
    WorkspaceTrustService,
    WorkspaceRestrictionContribution,
    WorkspaceRestriction
} from '@theia/workspace/lib/browser/workspace-trust-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { MCPServersPreference } from '../common/mcp-server-preference-validator.js';
import { MCPServerConfigurationProvider } from './mcp-server-configuration-provider.js';

@injectable()
export class McpFrontendApplicationContribution implements FrontendApplicationContribution, WorkspaceRestrictionContribution {

    @inject(PreferenceService)
    protected preferenceService: PreferenceService;

    @inject(MCPServerConfigurationProvider)
    protected serverConfigurationProvider: MCPServerConfigurationProvider;

    @inject(VariableResolverService)
    protected variableResolverService: VariableResolverService;

    @inject(MCPServerManager)
    protected manager: MCPServerManager;

    @inject(MCPFrontendService)
    protected frontendMCPService: MCPFrontendService;

    @inject(WorkspaceTrustService)
    protected workspaceTrustService: WorkspaceTrustService;

    @inject(AiConfigurationService)
    protected aiConfigurationService: AiConfigurationService;

    @inject(ILogger) @named('ai-mcp:McpFrontendApplicationContribution')
    protected readonly logger: ILogger;

    @inject(WorkspaceService)
    protected workspaceService: WorkspaceService;

    @inject(MessageService)
    protected messageService: MessageService;

    @inject(MCPOAuthFrontendDelegate)
    protected oauthFrontendDelegate: MCPOAuthFrontendDelegate;

    @inject(MCPFrontendNotificationService)
    protected mcpNotificationService: MCPFrontendNotificationService;

    protected prevServers: Map<string, MCPServerDescription> = new Map();

    /** The files that define the {@link prevServers}, by server name. */
    protected prevServerFiles: Map<string, string> = new Map();

    protected blockedUntrustedServers: Set<string> = new Set();

    protected serverChangeQueue: Promise<void> = Promise.resolve();

    /** Pending OAuth sign-in prompts, keyed by server name. */
    protected readonly pendingSignInPrompts = new Map<string, Progress>();

    onStart(): void {
        // Preflight the backend→frontend RPC channel for OAuth callbacks so a wiring failure surfaces
        // at startup rather than at the first OAuth flow. Failures are logged but not propagated.
        this.oauthFrontendDelegate.getCallbackUrl().catch(error =>
            this.logger.warn('MCP OAuth duplex-channel preflight failed; OAuth callbacks may not work until reconnect.', error));

        this.mcpNotificationService.onDidUpdateMCPServers(() => {
            this.dismissSettledSignInPrompts().catch(error => this.logger.error('Failed to dismiss settled MCP OAuth sign-in prompts', error));
        });

        this.aiConfigurationService.ready.then(async () => {
            // Autostart can take long. A change that arrives in the meantime waits in the queue instead of being lost.
            this.serverChangeQueue = this.initializeServers().catch(error => this.logger.error('Failed to initialize the MCP servers', error));
            this.serverConfigurationProvider.onDidChange(() => this.enqueueServerChanges(() => this.getConfiguredServers()));
            // Registered before waiting, as the user may be prompted for the inputs of a server that is started automatically.
            this.workspaceTrustService.onDidChangeWorkspaceTrust(async trusted => {
                try {
                    if (trusted) {
                        await this.startPreviouslyBlockedServers();
                    } else {
                        await this.stopAllServers();
                    }
                } catch (error) {
                    this.logger.error('Failed to handle workspace trust change for MCP servers', error);
                }
            });
            await this.serverChangeQueue;

            this.preferenceService.onPreferenceChanged(async event => {
                if (event.preferenceName === MCP_USE_WORKSPACE_AS_ROOT_PREF) {
                    await this.updateWorkspaceRoots(true);
                }
            });
        });
    }

    protected async initializeServers(): Promise<void> {
        this.prevServers = this.createServerDescriptions(this.getConfiguredServers());
        this.prevServerFiles = this.getServerFiles();
        await this.syncServers(this.prevServers);

        // Set up workspace roots tracking
        await this.updateWorkspaceRoots(false);
        this.workspaceService.onWorkspaceChanged(async () => {
            await this.updateWorkspaceRoots(false);
        });

        await this.autoStartServers(this.prevServers);
    }

    protected getConfiguredServers(): MCPServersPreference {
        return Object.fromEntries(Array.from(this.serverConfigurationProvider.getServers(), ([name, { value }]) => [name, value]));
    }

    protected async updateWorkspaceRoots(restart: boolean): Promise<void> {
        const startedServerNames = await this.frontendMCPService.getStartedServers();
        if (restart) {
            // stop all servers
            for (const name of startedServerNames) {
                await this.frontendMCPService.stopServer(name);
            }
        }

        // update the roots
        // either roots are supported or not
        const useWorkspaceAsRoot = this.preferenceService.get(MCP_USE_WORKSPACE_AS_ROOT_PREF, true);
        if (!useWorkspaceAsRoot) {
            this.manager.setWorkspaceRoots(undefined);
        } else {
            const roots = this.workspaceService.tryGetRoots().map(root => root.resource.toString());
            this.manager.setWorkspaceRoots(roots);
        }

        if (restart) {
            // restart servers
            for (const name of startedServerNames) {
                await this.frontendMCPService.startServer(name).catch(error => {
                    this.logger.error(`Failed to restart MCP server ${name} after changing workspace root setting`, error);
                });
            }
        }
    }

    protected async startPreviouslyBlockedServers(): Promise<void> {
        if (this.blockedUntrustedServers.size === 0) {
            return;
        }
        const startedServers = await this.frontendMCPService.getStartedServers();
        for (const name of this.blockedUntrustedServers) {
            const serverDesc = this.prevServers.get(name);
            if (serverDesc && serverDesc.autostart && !startedServers.includes(name)) {
                await this.attemptSilentStartOrPromptForOAuth(name, serverDesc);
            }
        }
        this.blockedUntrustedServers.clear();
        this.updateBlockedServersStatusBar();
    }

    protected async stopAllServers(): Promise<void> {
        // Walk active servers (not just running ones) so a server in `Starting`, `Connecting`, or
        // `AuthenticationRequired` at the moment trust is lost is also interrupted.
        // Use `Promise.allSettled` so one hanging server's stop does not prevent the others from
        // being stopped during the untrusted-workspace transition.
        const activeServers = await this.frontendMCPService.getActiveServers();
        const results = await Promise.allSettled(activeServers.map(name => this.frontendMCPService.stopServer(name)));
        results.forEach((result, index) => {
            const name = activeServers[index];
            if (result.status === 'rejected') {
                this.logger.error(`Failed to stop MCP server "${name}" on workspace-trust loss`, result.reason);
                // Skip blocked-set bookkeeping for servers we could not actually stop.
                return;
            }
            const serverDesc = this.prevServers.get(name);
            if (serverDesc?.autostart) {
                this.blockedUntrustedServers.add(name);
            }
        });
        this.updateBlockedServersStatusBar();
    }

    protected updateBlockedServersStatusBar(): void {
        this.workspaceTrustService.refreshRestrictedModeIndicator();
    }

    getRestrictions(): WorkspaceRestriction[] {
        if (this.blockedUntrustedServers.size === 0) {
            return [];
        }
        return [{
            label: nls.localize('theia/ai/mcp/blockedServersLabel', 'MCP Servers (autostart blocked)'),
            details: Array.from(this.blockedUntrustedServers)
        }];
    }

    protected async autoStartServers(servers: Map<string, MCPServerDescription>): Promise<void> {
        const startedServers = await this.frontendMCPService.getStartedServers();

        const isTrusted = await this.workspaceTrustService.getWorkspaceTrust();

        for (const [name, serverDesc] of servers) {
            if (serverDesc && serverDesc.autostart) {
                if (!startedServers.includes(name)) {
                    // Block MCP autostart in untrusted workspaces to prevent interaction with malicious content.
                    if (!isTrusted) {
                        this.blockedUntrustedServers.add(name);
                        continue;
                    }
                    await this.attemptSilentStartOrPromptForOAuth(name, serverDesc);
                }
            }
        }

        this.updateBlockedServersStatusBar();
    }

    /**
     * Autostart path for a single server. For non-OAuth servers, just calls `startServer`. For OAuth
     * servers, either skips the silent start when no usable credentials exist (and prompts the user)
     * or attempts the silent start; if the silent start lands in `AuthenticationRequired`, prompts
     * the user via a notification with a Sign In action.
     */
    protected async attemptSilentStartOrPromptForOAuth(name: string, serverDesc: MCPServerDescription): Promise<void> {
        try {
            await this.doAttemptSilentStartOrPromptForOAuth(name, serverDesc);
        } catch (error) {
            // Starting rejects when the variables of the server cannot be resolved, which must not affect the other servers.
            this.logger.error(`Failed to autostart MCP server "${name}"`, error);
        }
    }

    protected async doAttemptSilentStartOrPromptForOAuth(name: string, serverDesc: MCPServerDescription): Promise<void> {
        const isOAuthServer = isRemoteMCPServerDescription(serverDesc) && !!serverDesc.oauth;
        if (isOAuthServer && !await this.frontendMCPService.hasStoredOAuthCredentials(name)) {
            // No usable stored credentials — skip the silent attempt and prompt directly.
            this.promptForOAuthSignIn(name);
            return;
        }
        await this.frontendMCPService.startServer(name);
        if (isOAuthServer) {
            const description = await this.frontendMCPService.getServerDescription(name);
            if (description?.status === MCPServerStatus.AuthenticationRequired) {
                this.promptForOAuthSignIn(name);
            }
        }
    }

    /**
     * Prompts the user to authorize the given MCP server via a non-modal notification with a 'Sign In'
     * action. Dismissed automatically once the start attempt concludes, see {@link dismissSettledSignInPrompts}.
     */
    protected promptForOAuthSignIn(serverName: string): void {
        this.pendingSignInPrompts.get(serverName)?.cancel();
        const signInAction = nls.localizeByDefault('Sign In');
        this.messageService.showProgress({
            text: nls.localize('theia/ai/mcp/oauth/notification/signInPrompt',
                'MCP server "{0}" requires authorization to start.', serverName),
            actions: [signInAction],
            options: { cancelable: true }
        }).then(progress => {
            this.pendingSignInPrompts.set(serverName, progress);
            return progress.result.then(action => {
                if (this.pendingSignInPrompts.get(serverName) === progress) {
                    this.pendingSignInPrompts.delete(serverName);
                }
                if (action !== signInAction) {
                    return undefined;
                }
                return this.frontendMCPService.startServerInteractive(serverName);
            });
        }).catch(error => {
            this.logger.error(`Failed to drive OAuth sign-in prompt for MCP server "${serverName}"`, error);
        });
    }

    /** Dismisses sign-in prompts whose server was removed or whose start attempt has concluded. */
    protected async dismissSettledSignInPrompts(): Promise<void> {
        for (const [name, prompt] of Array.from(this.pendingSignInPrompts.entries())) {
            const description = await this.frontendMCPService.getServerDescription(name);
            const status = description?.status;
            if (!description || status === MCPServerStatus.Connected || status === MCPServerStatus.Running || status === MCPServerStatus.Errored) {
                this.pendingSignInPrompts.delete(name);
                prompt.cancel();
            }
        }
    }

    /**
     * @param newServers a function is called when the change is processed. This skips intermediate states: when a workspace gets a second folder,
     * the preferences of the first one are reported as removed and added again, which must not stop its servers.
     */
    protected enqueueServerChanges(newServers: MCPServersPreference | (() => MCPServersPreference)): void {
        this.serverChangeQueue = this.serverChangeQueue
            .then(() => this.handleServerChanges(typeof newServers === 'function' ? newServers() : newServers))
            .catch(error => {
                // Catch here (instead of propagating) so a single failed change does not poison the queue.
                this.logger.error('Failed to handle MCP server configuration changes', error);
                this.messageService.warn(nls.localize('theia/ai/mcp/warn/serverPreferenceChangeFailed',
                    'Failed to apply MCP server configuration changes: {0}', error instanceof Error ? error.message : String(error)));
            });
    }

    protected async handleServerChanges(newServers: MCPServersPreference): Promise<void> {
        const oldServers = this.prevServers;
        const updatedServers = this.createServerDescriptions(newServers);
        const oldFiles = this.prevServerFiles;
        const updatedFiles = this.getServerFiles();
        const removedServers = new Set<string>();

        for (const [name, oldDescription] of oldServers) {
            // The same variables have other values in another file, so a running server must not be kept even if its definition looks the same.
            const isMoved = oldFiles.get(name) !== updatedFiles.get(name) && this.usesVariables(oldDescription);
            if (!updatedServers.has(name) || isMoved) {
                await this.manager.removeServer(name);
                this.blockedUntrustedServers.delete(name);
                removedServers.add(name);
            }
        }

        for (const [name, description] of updatedServers) {
            const oldDescription = removedServers.has(name) ? undefined : oldServers.get(name);
            let diff = false;
            try {
                if (!oldDescription || !PreferenceUtils.deepEqual(this.toComparable(oldDescription), this.toComparable(description))) {
                    diff = true;
                }
            } catch (e) {
                // In some cases the deepEqual function throws an error, so we fall back to assuming that there is a difference
                // This seems to happen in cases where the objects are structured differently, e.g. whole sub-objects are missing
                this.logger.debug('Failed to compare MCP server descriptions, assuming a difference', e);
                diff = true;
            }
            if (diff) {
                await this.manager.addOrUpdateServer(description);
            }
        }

        this.prevServers = updatedServers;
        this.prevServerFiles = updatedFiles;
        await this.autoStartServers(updatedServers);
    }

    /** Every description has a `resolve` function of its own, so only its presence is compared. The other values are JSON, as we construct them ourselves. */
    protected toComparable(description: MCPServerDescription): JSONObject {
        return { ...description, resolve: !!description.resolve } as unknown as JSONObject;
    }

    protected async syncServers(servers: Map<string, MCPServerDescription>): Promise<void> {
        // Initial sync only: `prevServers` is assigned to the same map immediately before this call, so a
        // remove-pass would compare the map against itself and never iterate. Server removals on subsequent
        // preference changes are handled by `handleServerChanges`, which holds onto the previous map.
        for (const [, description] of servers) {
            await this.manager.addOrUpdateServer(description);
        }
    }

    protected getServerFiles(): Map<string, string> {
        const files = new Map<string, string>();
        for (const [name, { origin }] of this.serverConfigurationProvider.getServers()) {
            if (origin.kind === 'file') {
                files.set(name, origin.uri.toString());
            }
        }
        return files;
    }

    protected usesVariables(description: MCPServerDescription): boolean {
        return JSON.stringify(description).includes('${');
    }

    protected createServerDescriptions(servers: MCPServersPreference): Map<string, MCPServerDescription> {
        const descriptions = this.convertToMap(servers);
        const configurations = this.serverConfigurationProvider.getServers();
        for (const [name, description] of descriptions) {
            if (configurations.get(name)?.origin.kind === 'file') {
                description.resolve = toResolve => this.resolveVariables(toResolve);
            }
        }
        return descriptions;
    }

    /**
     * Resolves the variables of a server from an `mcp.json` file. Called at every start, so the current origin and inputs are looked up:
     * a change of these does not change the description.
     */
    protected async resolveVariables(description: MCPServerDescription): Promise<MCPServerDescription> {
        const configuration = this.serverConfigurationProvider.getServers().get(description.name);
        if (configuration?.origin.kind !== 'file') {
            // The server is about to be removed or replaced.
            throw cancelled();
        }
        const { origin, inputs = [] } = configuration;
        // Everything else reaches the process or the connection.
        const { name, status, error, tools, autostart, deferLoading, registryMetadata, resolve, ...values } = description;
        this.warnAboutUndeclaredInputs(name, values, inputs, origin.uri);
        const resolved = await this.variableResolverService.resolve(values, {
            context: origin.workspaceFolder,
            configurationSection: MCP_JSON_SECTION,
            inputs
        });
        const currentOrigin = this.serverConfigurationProvider.getServers().get(name)?.origin;
        const isOutdated = currentOrigin?.kind !== 'file' || !currentOrigin.uri.isEqual(origin.uri);
        // While the user was prompted, the server may have been removed or the workspace may have lost its trust.
        if (!resolved || isOutdated) {
            // Returning `undefined` would launch the server with unresolved variables.
            throw cancelled();
        }
        return { ...description, ...resolved };
    }

    protected warnAboutUndeclaredInputs(serverName: string, values: object, inputs: readonly unknown[], file: URI): void {
        const declared = new Set(inputs.map(input => isObject<{ id: unknown }>(input) ? input.id : undefined));
        const used = new Set(Array.from(JSON.stringify(values).matchAll(/\$\{input:(.*?)\}/g), match => match[1]));
        for (const id of used) {
            if (!declared.has(id)) {
                this.logger.warn(`MCP server "${serverName}" uses the input "${id}", which is not declared in ${file}.`);
            }
        }
    }

    protected convertToMap(servers: MCPServersPreference): Map<string, MCPServerDescription> {
        const map = new Map<string, MCPServerDescription>();
        Object.entries(servers).forEach(([name, description]) => {
            let filteredDescription: MCPServerDescription;

            const { registryMetadata } = description;

            if ('serverUrl' in description) {
                // Create RemoteMCPServerDescription by picking only remote-specific properties
                const { serverUrl, serverAuthToken, serverAuthTokenHeader, headers, oauth, autostart, deferLoading } = description;
                filteredDescription = {
                    name,
                    serverUrl,
                    ...(serverAuthToken && { serverAuthToken }),
                    ...(serverAuthTokenHeader && { serverAuthTokenHeader }),
                    ...(headers && { headers }),
                    ...(oauth && { oauth }),
                    autostart: autostart ?? true,
                    ...(registryMetadata && { registryMetadata }),
                    ...(deferLoading !== undefined && { deferLoading }),
                };
            } else {
                // Create LocalMCPServerDescription by picking only local-specific properties
                const { command, args, env, cwd, pluginRoot, pluginData, autostart, deferLoading } = description;
                filteredDescription = {
                    name,
                    command,
                    ...(args && { args }),
                    ...(env && { env }),
                    ...(cwd && { cwd }),
                    ...(pluginRoot && { pluginRoot }),
                    ...(pluginData && { pluginData }),
                    autostart: autostart ?? true,
                    ...(registryMetadata && { registryMetadata }),
                    ...(deferLoading !== undefined && { deferLoading }),
                };
            }

            map.set(name, filteredDescription);
        });
        return map;
    }
}
