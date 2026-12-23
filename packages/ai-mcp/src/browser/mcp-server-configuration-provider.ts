// *****************************************************************************
// Copyright (C) 2026 EclipseSource and others.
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

import { Emitter, Event, ILogger, PreferenceScope, PreferenceService } from '@theia/core';
import { JSONValue } from '@theia/core/shared/@lumino/coreutils';
import URI from '@theia/core/lib/common/uri';
import { inject, injectable, named, postConstruct } from '@theia/core/shared/inversify';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { MCP_JSON_SECTION } from '../common/mcp-json-preferences.js';
import { MCP_SERVERS_PREF } from '../common/mcp-preferences.js';
import { filterValidValues, MCPServersPreferenceValue } from '../common/mcp-server-preference-validator.js';

/** The server is defined in the `ai-features.mcp.mcpServers` preference. */
export interface MCPServerPreferenceOrigin {
    readonly kind: 'preference';
}

/** The server is defined in an `mcp.json` file. */
export interface MCPServerFileOrigin {
    readonly kind: 'file';
    readonly uri: URI;
    /** The workspace folder that contains the file. */
    readonly workspaceFolder?: URI;
}

export type MCPServerOrigin = MCPServerPreferenceOrigin | MCPServerFileOrigin;

export interface MCPServerConfiguration {
    /** The configuration in the format of the preference, also for a server from an `mcp.json` file. */
    readonly value: MCPServersPreferenceValue;
    readonly origin: MCPServerOrigin;
}

export const MCPServerConfigurationProvider = Symbol('MCPServerConfigurationProvider');
/**
 * Collects the configured MCP servers from all sources. Rebind it to add or remove sources.
 */
export interface MCPServerConfigurationProvider {
    /** Fired when the result of {@link getServers} may have changed. */
    readonly onDidChange: Event<void>;
    /**
     * Returns the effective servers by name. A name that several sources define has the configuration of the most
     * specific one; the fields of different definitions are never mixed.
     */
    getServers(): ReadonlyMap<string, MCPServerConfiguration>;
}

@injectable()
export class MCPServerConfigurationProviderImpl implements MCPServerConfigurationProvider {

    @inject(PreferenceService)
    protected readonly preferenceService: PreferenceService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(ILogger) @named('ai-mcp:MCPServerConfigurationProviderImpl')
    protected readonly logger: ILogger;

    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    /** Kept until a source changes, so that a problem in a source is not reported on every read. */
    protected servers: ReadonlyMap<string, MCPServerConfiguration> | undefined;

    @postConstruct()
    protected init(): void {
        this.preferenceService.onPreferenceChanged(({ preferenceName }) => {
            if (preferenceName === MCP_SERVERS_PREF || preferenceName === MCP_JSON_SECTION) {
                this.handleSourceChanged();
            }
        });
        this.workspaceService.onWorkspaceChanged(() => this.handleSourceChanged());
    }

    protected handleSourceChanged(): void {
        this.servers = undefined;
        this.onDidChangeEmitter.fire();
    }

    getServers(): ReadonlyMap<string, MCPServerConfiguration> {
        return this.servers ??= this.collectServers();
    }

    /** Collects the servers from the least to the most specific source, so that later entries replace earlier ones. */
    protected collectServers(): Map<string, MCPServerConfiguration> {
        const servers = this.collectPreferenceServers();
        for (const root of this.workspaceService.tryGetRoots().toReversed()) {
            for (const [name, configuration] of this.collectFolderServers(root.resource)) {
                servers.set(name, configuration);
            }
        }
        return servers;
    }

    protected collectPreferenceServers(): Map<string, MCPServerConfiguration> {
        const servers = filterValidValues(this.preferenceService.get(MCP_SERVERS_PREF, { fallback: {} }));
        return new Map(Object.entries(servers).map(([name, value]) => [name, { value, origin: { kind: 'preference' } }]));
    }

    protected collectFolderServers(workspaceFolder: URI): Map<string, MCPServerConfiguration> {
        const resource = workspaceFolder.toString();
        // Reads the folder only: the effective value of the section is merged with the user-level file.
        const content = this.preferenceService.inspectInScope<JSONValue>(MCP_JSON_SECTION, PreferenceScope.Folder, resource);
        const uri = this.preferenceService.getConfigUri(PreferenceScope.Folder, resource, MCP_JSON_SECTION);
        return content !== undefined && uri ? this.parseServers(content, { kind: 'file', uri, workspaceFolder }) : new Map();
    }

    protected parseServers(content: JSONValue, origin: MCPServerFileOrigin): Map<string, MCPServerConfiguration> {
        const result = new Map<string, MCPServerConfiguration>();
        const servers = isRecord(content) ? content.servers : undefined;
        if (servers === undefined) {
            return result;
        }
        if (!isRecord(servers)) {
            this.logger.warn(`Ignoring the MCP servers in ${origin.uri}: "servers" must be an object.`);
            return result;
        }
        for (const [name, entry] of Object.entries(servers)) {
            const value = this.parseServer(name, entry, origin);
            if (value) {
                result.set(name, { value, origin });
            }
        }
        return result;
    }

    /** Maps an entry of an `mcp.json` file to the format of the preference. Returns `undefined` if the entry is invalid. */
    protected parseServer(name: string, entry: unknown, origin: MCPServerFileOrigin): MCPServersPreferenceValue | undefined {
        const invalid = (reason: string): undefined => {
            this.logger.warn(`Ignoring invalid MCP server "${name}" in ${origin.uri}: ${reason}`);
            return undefined;
        };
        if (!isRecord(entry)) {
            return invalid('Expected a JSON object.');
        }
        const { type, command, args, env, cwd, url, headers, autostart = false, ...unsupported } = entry;
        if (type !== undefined && type !== 'stdio' && type !== 'http' && type !== 'sse') {
            return invalid('Field "type" must be "stdio", "http" or "sse".');
        }
        if (typeof autostart !== 'boolean') {
            return invalid('Field "autostart" must be a boolean.');
        }
        const isLocal = type ? type === 'stdio' : command !== undefined;
        const ignored = Object.entries({ ...unsupported, ...(isLocal ? { url, headers } : { command, args, env, cwd }) })
            .filter(([, value]) => value !== undefined)
            .map(([field]) => `"${field}"`);

        let result: MCPServersPreferenceValue;
        if (isLocal) {
            if (typeof command !== 'string' || !command) {
                return invalid('Field "command" must be a non-empty string.');
            }
            if (args !== undefined && !(Array.isArray(args) && args.every(arg => typeof arg === 'string'))) {
                return invalid('Field "args" must be an array of strings.');
            }
            if (env !== undefined && !(isRecord(env) && Object.values(env).every(value => typeof value === 'string' || typeof value === 'number'))) {
                return invalid('Field "env" must be an object mapping strings to strings or numbers.');
            }
            if (cwd !== undefined && typeof cwd !== 'string') {
                return invalid('Field "cwd" must be a string.');
            }
            result = {
                command,
                ...(args && { args }),
                ...(env && { env: Object.fromEntries(Object.entries(env).map(([key, value]) => [key, String(value)])) }),
                ...(cwd && { cwd }),
                autostart
            };
        } else {
            if (typeof url !== 'string' || !url) {
                return invalid(type ? 'Field "url" must be a non-empty string.' : 'Either "command" (local) or "url" (remote) is required.');
            }
            if (headers !== undefined && !isStringRecord(headers)) {
                return invalid('Field "headers" must be an object mapping strings to strings.');
            }
            result = { serverUrl: url, ...(headers && { headers }), autostart };
        }
        if (ignored.length) {
            this.logger.warn(`Ignoring unsupported fields of MCP server "${name}" in ${origin.uri}: ${ignored.join(', ')}`);
        }
        return result;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
    return isRecord(value) && Object.values(value).every(entry => typeof entry === 'string');
}
