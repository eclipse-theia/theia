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

import { OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js';
import { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { OAuthCredentialFileStore } from '@theia/ai-core/lib/node/oauth-credential-file-store';
import { ILogger, isObject } from '@theia/core';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { MCPOAuthConfig } from '../common/mcp-oauth.js';

/** Normalize URLs the same way when comparing configuration changes and when keying credentials. */
export function normalizeOAuthUrl(url: string): string {
    // A configured URL may contain variables that are only resolved when the server starts.
    return URL.canParse(url) ? new URL(url).toString() : url;
}

export function deriveCredentialScope(serverUrl: string, config: MCPOAuthConfig): string {
    return normalizeOAuthUrl(config.resource ?? serverUrl);
}

export type StoredOAuthTokens = OAuthTokens & { saved_at?: number };

interface StoredOAuthScope {
    tokens?: StoredOAuthTokens;
    client?: OAuthClientInformationMixed;
    discovery?: OAuthDiscoveryState;
    launch?: { scopeHash: string };
}

/** Key of the record about the last launch. Cannot clash with the other records, whose keys are URLs. */
const LAST_LAUNCH = 'last-launch';

/** One credential file per server, with separate records for each resource URL and one about the last launch. */
@injectable()
export class MCPOAuthCredentialStore {

    @inject(OAuthCredentialFileStore)
    protected readonly credentialFiles: OAuthCredentialFileStore;

    @inject(ILogger) @named('ai-mcp:MCPOAuthCredentialStore')
    protected readonly logger: ILogger;

    // Frontend connections share this queue so read-modify-write updates cannot drop other records.
    protected operations: Promise<unknown> = Promise.resolve();

    async hasTokens(serverName: string, serverUrl: string, config: MCPOAuthConfig): Promise<boolean> {
        const tokens = await this.read(serverName, deriveCredentialScope(serverUrl, config), 'tokens');
        return !!tokens && (this.isUsableTokenString(tokens.refresh_token) || this.hasUnexpiredAccessToken(tokens));
    }

    protected isUsableTokenString(value: unknown): boolean {
        return typeof value === 'string' && value.length > 0;
    }

    protected hasUnexpiredAccessToken(tokens: StoredOAuthTokens): boolean {
        if (!this.isUsableTokenString(tokens.access_token) || !Number.isFinite(tokens.saved_at)) {
            return false;
        }
        if (tokens.expires_in === undefined) {
            return true; // Auth server omitted expiry.
        }
        // Do not silently autostart with a near-expiry token. The runtime read omits this buffer.
        return Number.isFinite(tokens.expires_in) && Date.now() < tokens.saved_at! + tokens.expires_in * 1000 - 30_000;
    }

    /** The hash that was set by {@link setLaunchScopeHash} for the stored credentials, if any. */
    async getLaunchScopeHash(serverName: string): Promise<string | undefined> {
        return (await this.read(serverName, LAST_LAUNCH, 'launch'))?.scopeHash;
    }

    /**
     * Remembers for which connection the credentials of a server are stored, until they are cleared.
     * @param scopeHash a hash, because the connection may contain secrets
     */
    setLaunchScopeHash(serverName: string, scopeHash: string): Promise<void> {
        return this.write(serverName, LAST_LAUNCH, 'launch', { scopeHash });
    }

    read<K extends keyof StoredOAuthScope>(server: string, scope: string, key: K): Promise<StoredOAuthScope[K]> {
        return this.enqueue(async () => {
            const record = (await this.load(server))[scope];
            return isObject(record) && isObject(record[key]) ? record[key] : undefined;
        });
    }

    write<K extends keyof StoredOAuthScope>(server: string, scope: string, key: K, value: NonNullable<StoredOAuthScope[K]>): Promise<void> {
        return this.enqueue(async () => {
            const records = await this.load(server);
            records[scope] = { ...records[scope], [key]: value };
            await this.credentialFiles.write(`mcp_${server}`, JSON.stringify(records));
        });
    }

    invalidate(server: string, scope: string, key: keyof StoredOAuthScope | 'all'): Promise<void> {
        return this.enqueue(async () => {
            const records = await this.load(server);
            if (!Object.hasOwn(records, scope)) {
                return;
            }
            const record = records[scope];
            if (key === 'all' || !isObject(record)) {
                delete records[scope];
            } else {
                delete record[key];
                if (!Object.keys(record).length) {
                    delete records[scope];
                }
            }
            if (Object.keys(records).length) {
                await this.credentialFiles.write(`mcp_${server}`, JSON.stringify(records));
            } else {
                await this.credentialFiles.delete(`mcp_${server}`);
            }
        });
    }

    clear(serverName: string): Promise<void> {
        return this.enqueue(() => this.credentialFiles.delete(`mcp_${serverName}`));
    }

    protected async load(server: string): Promise<Record<string, StoredOAuthScope>> {
        const json = await this.credentialFiles.read(`mcp_${server}`);
        if (json !== undefined) {
            try {
                const parsed: unknown = JSON.parse(json);
                if (isObject(parsed) && !Array.isArray(parsed)) {
                    return parsed as Record<string, StoredOAuthScope>;
                }
            } catch {
                // Do not log parser errors: they can contain fragments of credentials.
            }
            this.logger.warn(`Discarding corrupt MCP OAuth credentials for server "${server}".`);
            await this.credentialFiles.delete(`mcp_${server}`);
        }
        return {};
    }

    protected enqueue<T>(operation: () => Promise<T>): Promise<T> {
        const result = this.operations.then(operation);
        this.operations = result.catch(() => undefined);
        return result;
    }
}
