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
import { createHash } from 'crypto';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { isRemoteMCPServerDescription, MCPServerDescription, MCPServerManager, MCPFrontendNotificationService, RemoteMCPServerDescription } from '../common/mcp-server-manager.js';
import { MCPServer } from './mcp-server.js';
import { Disposable } from '@theia/core/lib/common/disposable';
import { CallToolResult, ListResourcesResult, ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import { MCPOAuthClientProviderFactory } from './mcp-oauth-client-provider-factory.js';
import { deriveCredentialScope, MCPOAuthCredentialStore, normalizeOAuthUrl } from './mcp-oauth-credential-store.js';
import { PreferenceUtils, ILogger } from '@theia/core';
import { cancelled } from '@theia/core/lib/common/cancellation';
import { JSONObject } from '@theia/core/shared/@lumino/coreutils';

export interface PendingStart {
    promise: Promise<void>;
    cancelled: boolean;
}

@injectable()
export class MCPServerManagerImpl implements MCPServerManager {

    @inject(ILogger) @named('ai-mcp:MCPServerManagerImpl')
    protected readonly logger: ILogger;

    protected servers: Map<string, MCPServer> = new Map();
    protected client?: MCPFrontendNotificationService;
    protected serverListeners: Map<string, Disposable> = new Map();
    protected roots: string[] | undefined;
    /** Starts in progress, so that concurrent requests do not resolve (and possibly prompt) more than once. */
    protected readonly pendingStarts = new Map<MCPServer, PendingStart>();
    /**
     * The description of the last launch per server with a `resolve` hook. Stored OAuth credentials belong to
     * these resolved values and not to the server's own description. May contain secrets, so never expose it.
     */
    protected readonly lastResolvedDescriptions = new WeakMap<MCPServer, MCPServerDescription>();

    @inject(MCPOAuthClientProviderFactory)
    protected readonly oauthClientProviderFactory: MCPOAuthClientProviderFactory;

    @inject(MCPOAuthCredentialStore)
    protected readonly credentialStore: MCPOAuthCredentialStore;

    async stopServer(serverName: string): Promise<void> {
        const server = this.servers.get(serverName);
        if (!server) {
            throw new Error(`MCP server "${serverName}" not found.`);
        }
        this.cancelPendingStart(server);
        try {
            await server.stop();
            this.logger.info(`MCP server "${serverName}" stopped.`);
        } finally {
            this.notifyClients();
        }
    }

    async signOut(serverName: string): Promise<void> {
        const server = this.servers.get(serverName);
        if (server) {
            this.cancelPendingStart(server);
        }
        try {
            if (server && !server.isStopped()) {
                try {
                    await server.stop();
                } catch (error) {
                    this.logger.error(`Failed to stop MCP server "${serverName}" during sign-out`, error);
                }
            }
            await this.credentialStore.clear(serverName);
        } finally {
            this.notifyClients();
        }
    }

    async hasStoredOAuthCredentials(serverName: string): Promise<boolean> {
        const server = this.servers.get(serverName);
        const description = server && (this.lastResolvedDescriptions.get(server) ?? server.getCachedDescription());
        if (!description || !isRemoteMCPServerDescription(description) || !description.oauth) {
            return false;
        }
        return this.credentialStore.hasTokens(serverName, description.serverUrl, description.oauth);
    }

    async getRunningServers(): Promise<string[]> {
        const runningServers: string[] = [];
        for (const [name, server] of this.servers.entries()) {
            if (server.isRunning()) {
                runningServers.push(name);
            }
        }
        return runningServers;
    }

    async getActiveServers(): Promise<string[]> {
        const activeServers: string[] = [];
        for (const [name, server] of this.servers.entries()) {
            if (!server.isStopped() || this.pendingStarts.has(server)) {
                activeServers.push(name);
            }
        }
        return activeServers;
    }

    callTool(serverName: string, toolName: string, arg_string: string): Promise<CallToolResult> {
        const server = this.servers.get(serverName);
        if (!server) {
            throw new Error(`MCP server "${serverName}" not found.`);
        }
        return server.callTool(toolName, arg_string);
    }

    async startServer(serverName: string, options: { interactive?: boolean } = {}): Promise<void> {
        const server = this.servers.get(serverName);
        if (!server) {
            throw new Error(`MCP server "${serverName}" not found.`);
        }
        let pendingStart = this.pendingStarts.get(server);
        if (!pendingStart) {
            pendingStart = { promise: Promise.resolve(), cancelled: false };
            this.pendingStarts.set(server, pendingStart);
            pendingStart.promise = this.doStartServer(server, !!options.interactive, pendingStart);
        }
        try {
            await pendingStart.promise;
        } finally {
            if (this.pendingStarts.get(server) === pendingStart) {
                this.pendingStarts.delete(server);
            }
        }
        this.notifyClients();
    }

    protected async doStartServer(server: MCPServer, interactive: boolean, pendingStart: PendingStart): Promise<void> {
        if (server.isRunning()) {
            return;
        }
        const launchDescription = await this.resolveForLaunch(server, pendingStart);
        await server.start({ interactive, launchDescription });
    }

    /**
     * Stopping a server has no effect while its description is still being resolved, for example because the user
     * is being prompted. This makes sure that the server is not launched afterwards.
     */
    protected cancelPendingStart(server: MCPServer): void {
        const pendingStart = this.pendingStarts.get(server);
        if (pendingStart) {
            pendingStart.cancelled = true;
            this.pendingStarts.delete(server);
        }
    }

    /**
     * Determines the description to launch the server with. The server keeps its original description, so that
     * `resolve` is called again for the next start and resolved values are not exposed.
     */
    protected async resolveForLaunch(server: MCPServer, pendingStart: PendingStart): Promise<MCPServerDescription> {
        let description: MCPServerDescription;
        let currentDescription = await server.getDescription();
        let launchDescription: MCPServerDescription;
        do {
            description = currentDescription;
            launchDescription = await description.resolve?.(description) ?? description;
            this.checkNotCancelled(pendingStart);
            // The configuration may have changed in the meantime, which makes the resolved values obsolete.
            currentDescription = await server.getDescription();
        } while (this.shouldRestartServer(description, currentDescription));

        await this.clearOAuthCredentialsOfOtherLaunch(server, description, launchDescription);
        if (description.resolve) {
            this.lastResolvedDescriptions.set(server, launchDescription);
        } else {
            this.lastResolvedDescriptions.delete(server);
        }
        this.checkNotCancelled(pendingStart);
        return launchDescription;
    }

    protected checkNotCancelled(pendingStart: PendingStart): void {
        if (pendingStart.cancelled) {
            throw cancelled();
        }
    }

    /**
     * Clears the stored OAuth credentials if they belong to another connection than the one that is about to be launched,
     * and remembers the new one.
     * For a server with a `resolve` hook, a hash of the connection is stored with the credentials, so that this also works
     * for the first launch of a session.
     */
    protected async clearOAuthCredentialsOfOtherLaunch(server: MCPServer, description: MCPServerDescription, launchDescription: MCPServerDescription): Promise<void> {
        const scopeHash = this.connectionScopeHash(launchDescription);
        const storedScopeHash = description.resolve || scopeHash ? await this.readLaunchScopeHash(description.name) : undefined;
        if (storedScopeHash === undefined) {
            await this.clearOutdatedOAuthCredentials(this.lastResolvedDescriptions.get(server) ?? description, launchDescription);
        } else if (storedScopeHash !== scopeHash) {
            await this.credentialStore.clear(description.name);
        }
        if (description.resolve && scopeHash !== undefined && scopeHash !== storedScopeHash) {
            await this.credentialStore.setLaunchScopeHash(description.name, scopeHash);
        }
    }

    protected async readLaunchScopeHash(serverName: string): Promise<string | undefined> {
        try {
            return await this.credentialStore.getLaunchScopeHash(serverName);
        } catch (error) {
            // Must not prevent the start of a server that does not need the credentials. Otherwise the problem is reported when they are used.
            this.logger.warn(`Failed to read the stored OAuth credentials of MCP server "${serverName}"`, error);
            return undefined;
        }
    }

    /** Returns `undefined` if the server does not use OAuth. */
    protected connectionScopeHash(description: MCPServerDescription): string | undefined {
        return isRemoteMCPServerDescription(description) && description.oauth
            ? createHash('sha256').update(this.connectionScopeKey(description)).digest('hex')
            : undefined;
    }

    async getServerNames(): Promise<string[]> {
        return Array.from(this.servers.keys());
    }

    async getServerDescription(name: string): Promise<MCPServerDescription | undefined> {
        const server = this.servers.get(name);
        return server ? await server.getDescription() : undefined;
    }

    public async getTools(serverName: string): ReturnType<MCPServer['getTools']> {
        const server = this.servers.get(serverName);
        if (!server) {
            throw new Error(`MCP server "${serverName}" not found.`);
        }
        return await server.getTools();
    }

    async addOrUpdateServer(description: MCPServerDescription): Promise<void> {
        const existingServer = this.servers.get(description.name);

        if (existingServer) {
            const oldDescription = existingServer.getCachedDescription();
            const restartServer = this.connectionChangeRequiresRestart(existingServer, oldDescription, description);
            if (restartServer) {
                await existingServer.stop();
            }
            await this.clearOutdatedOAuthCredentials(oldDescription, description);
            existingServer.update(description, this.shouldResetStatusAfterUpdate(existingServer, restartServer));
        } else {
            const newServer = new MCPServer(description, this.oauthClientProviderFactory);
            newServer.setWorkspaceRoots(this.roots);
            this.servers.set(description.name, newServer);
            const listener = newServer.onDidUpdateStatus(() => {
                this.notifyClients();
            });
            this.serverListeners.set(description.name, listener);
        }
        this.notifyClients();
    }

    async removeServer(name: string): Promise<void> {
        const server = this.servers.get(name);
        if (server) {
            this.cancelPendingStart(server);
            try {
                await server.stop();
            } catch (error) {
                this.logger.error(`Failed to stop MCP server "${name}" during removal`, error);
            }
            await this.credentialStore.clear(name);
            this.servers.delete(name);
            const listener = this.serverListeners.get(name);
            if (listener) {
                listener.dispose();
                this.serverListeners.delete(name);
            }
        } else {
            this.logger.warn(`MCP server "${name}" not found.`);
        }
        this.notifyClients();
    }

    protected shouldRestartServer(oldDescription: MCPServerDescription, newDescription: MCPServerDescription): boolean {
        return !PreferenceUtils.deepEqual(
            this.connectionDescription(oldDescription) as JSONObject,
            this.connectionDescription(newDescription) as JSONObject
        );
    }

    protected connectionChangeRequiresRestart(server: MCPServer, oldDescription: MCPServerDescription, newDescription: MCPServerDescription): boolean {
        // Any non-terminal state must be cancelled because an in-flight doStart would keep reading the
        // OLD serverUrl/headers/oauth on reconnect/SSE-fallback paths after update() swaps the description.
        return !server.isStopped() && this.shouldRestartServer(oldDescription, newDescription);
    }

    protected shouldResetStatusAfterUpdate(server: MCPServer, restartedByCaller: boolean): boolean {
        return restartedByCaller || (!server.isRunning() && !server.isInFlight());
    }

    /**
     * The part of a description that decides whether a running server has to be restarted rather than
     * merely updated in place. Anything that shapes the connection - or, for a local server, the
     * process - belongs here; anything purely presentational does not.
     */
    protected connectionDescription(description: MCPServerDescription): object {
        if (isRemoteMCPServerDescription(description)) {
            const { serverUrl, serverAuthToken, serverAuthTokenHeader, headers, oauth } = description;
            return { type: 'remote', serverUrl, serverAuthToken, serverAuthTokenHeader, headers, oauth };
        }
        const { command, args, env, cwd, pluginRoot, pluginData } = description;
        // `cwd`, `pluginRoot` and `pluginData` all reach the spawned process, so changing any of them
        // needs a new one. `installedAt` is not configuration at all: it is here because replacing a
        // plugin's root deletes the directory a running child works out of while leaving that child's
        // own configuration identical.
        return { type: 'local', command, args, env, cwd, pluginRoot, pluginData, installedAt: description.registryMetadata?.installedAt };
    }

    protected async clearOutdatedOAuthCredentials(oldDescription: MCPServerDescription, newDescription: MCPServerDescription): Promise<void> {
        await this.clearOAuthCredentialsIfConnectionScopeChanged(oldDescription, newDescription);
        await this.clearOAuthCredentialsIfDisabled(oldDescription, newDescription);
    }

    protected async clearOAuthCredentialsIfConnectionScopeChanged(oldDescription: MCPServerDescription, newDescription: MCPServerDescription): Promise<void> {
        if (isRemoteMCPServerDescription(oldDescription)
            && oldDescription.oauth
            && isRemoteMCPServerDescription(newDescription)
            && newDescription.oauth
            && this.connectionScopeChanged(oldDescription, newDescription)) {
            await this.credentialStore.clear(oldDescription.name);
        }
    }

    protected connectionScopeChanged(
        oldDescription: RemoteMCPServerDescription,
        newDescription: RemoteMCPServerDescription
    ): boolean {
        return this.connectionScopeKey(oldDescription) !== this.connectionScopeKey(newDescription);
    }

    /** Everything that stored credentials depend on. */
    protected connectionScopeKey(description: RemoteMCPServerDescription): string {
        return JSON.stringify([
            this.credentialScopeKey(description),
            this.normalizedAuthorizationServer(description.oauth?.authorizationServer),
            description.oauth?.clientId,
            this.normalizedScopes(description.oauth?.scopes)
        ]);
    }

    protected credentialScopeKey(description: RemoteMCPServerDescription): string {
        // Compare the same normalized resource URL used to look up that server's credentials.
        return deriveCredentialScope(description.serverUrl, description.oauth ?? {});
    }

    protected normalizedAuthorizationServer(authorizationServer: string | undefined): string | undefined {
        // Normalize so a trailing-slash-only edit to the authorization server is not mistaken for a scope change.
        return authorizationServer === undefined ? undefined : normalizeOAuthUrl(authorizationServer);
    }

    protected normalizedScopes(scopes: string[] | undefined): string {
        return JSON.stringify([...(scopes ?? [])].sort());
    }

    protected async clearOAuthCredentialsIfDisabled(oldDescription: MCPServerDescription, newDescription: MCPServerDescription): Promise<void> {
        if (isRemoteMCPServerDescription(oldDescription)
            && oldDescription.oauth
            && (!isRemoteMCPServerDescription(newDescription) || !newDescription.oauth)) {
            await this.credentialStore.clear(oldDescription.name);
        }
    }

    setClient(client: MCPFrontendNotificationService): void {
        if (this.client && this.client !== client) {
            throw new Error('MCP server manager is scoped to a single frontend connection.');
        }
        this.client = client;
    }

    disconnectClient(client: MCPFrontendNotificationService): void {
        if (this.client !== undefined && this.client !== client) {
            this.logger.warn('MCP server manager received disconnectClient for a non-current client; ignoring (one-client-per-container invariant violation).');
            return;
        }
        if (this.client === client) {
            this.client = undefined;
            this.stopServersAfterDisconnect().catch(error => this.logger.error('Failed to stop MCP servers after frontend disconnect', error));
        }
    }

    protected async stopServersAfterDisconnect(): Promise<void> {
        const entries = Array.from(this.servers.entries());
        entries.forEach(([, server]) => this.cancelPendingStart(server));
        const results = await Promise.allSettled(entries.map(async ([, server]) => server.stop()));
        results.forEach((result, index) => {
            if (result.status === 'rejected') {
                const [name] = entries[index];
                this.logger.error(`Failed to stop MCP server "${name}" after frontend disconnect`, result.reason);
            }
        });
    }

    private notifyClients(): void {
        if (!this.client) {
            return;
        }
        try {
            this.client.didUpdateMCPServers();
        } catch (error) {
            this.logger.error('Failed to notify MCP frontend client', error);
        }
    }

    readResource(serverName: string, resourceId: string): Promise<ReadResourceResult> {
        const server = this.servers.get(serverName);
        if (!server) {
            throw new Error(`MCP server "${serverName}" not found.`);
        }
        return server.readResource(resourceId);
    }

    getResources(serverName: string): Promise<ListResourcesResult> {
        const server = this.servers.get(serverName);
        if (!server) {
            throw new Error(`MCP server "${serverName}" not found.`);
        }
        return server.getResources();
    }

    setWorkspaceRoots(roots: string[] | undefined): void {
        this.roots = roots;
        this.servers.forEach(server => {
            server.setWorkspaceRoots(roots);
        });
    }
}
