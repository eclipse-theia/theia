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

import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { Event, MessageService, PreferenceService, URI } from '@theia/core';
import { MCP_SERVERS_PREF } from '../common/mcp-preferences.js';
import { MCPFrontendService, MCPServerDescription, RemoteMCPServerDescription } from '../common/mcp-server-manager.js';
import { MCPServerConfiguration, MCPServerConfigurationProvider } from './mcp-server-configuration-provider.js';
import { MCPInstallEntry, MCPServerEditDialogFactory, MCPServerEditorImpl } from './mcp-server-editor.js';
import type { MCPServerFormData } from './mcp-server-edit-dialog.js';

class FakePreferenceService {
    private readonly store = new Map<string, unknown>();
    get<T>(key: string, optionsOrFallback?: T | { fallback?: T }): T | undefined {
        if (this.store.has(key)) {
            return this.store.get(key) as T;
        }
        if (optionsOrFallback && typeof optionsOrFallback === 'object' && !Array.isArray(optionsOrFallback)
            && 'fallback' in (optionsOrFallback as object)) {
            return (optionsOrFallback as { fallback?: T }).fallback;
        }
        return optionsOrFallback as T | undefined;
    }
    async set(key: string, value: unknown): Promise<void> {
        this.store.set(key, value);
    }
    snapshot<T>(key: string): T | undefined {
        return this.store.get(key) as T | undefined;
    }
}

describe('MCPServerEditor.installFromEntry', () => {

    let prefs: FakePreferenceService;
    let editor: MCPServerEditorImpl;

    beforeEach(() => {
        const container = new Container();
        prefs = new FakePreferenceService();
        container.bind(PreferenceService).toConstantValue(prefs as unknown as PreferenceService);
        container.bind(MessageService).toConstantValue({ error: () => undefined } as unknown as MessageService);
        container.bind(MCPFrontendService).toConstantValue({} as unknown as MCPFrontendService);
        container.bind(MCPServerConfigurationProvider).toConstantValue({ onDidChange: Event.None, getServers: () => new Map() });
        // installFromEntry never opens a dialog; bind a factory that fails loudly if it is used.
        container.bind(MCPServerEditDialogFactory).toConstantValue(() => {
            throw new Error('MCPServerEditDialogFactory should not be invoked in these tests');
        });
        container.bind(MCPServerEditorImpl).toSelf().inSingletonScope();
        editor = container.get(MCPServerEditorImpl);
    });

    it('writes the config blob under entry.localName and tags it with registry metadata', async () => {
        const entry: MCPInstallEntry = {
            localName: 'example',
            config: { command: 'npx', args: ['-y', 'example-mcp'] },
            serverId: 'io.github.example/example-mcp',
            version: '^1.0.0',
            configHash: 'hash-v1'
        };

        await editor.installFromEntry(entry);

        expect(prefs.snapshot(MCP_SERVERS_PREF)).to.deep.equal({
            example: {
                command: 'npx',
                args: ['-y', 'example-mcp'],
                registryMetadata: {
                    serverId: 'io.github.example/example-mcp',
                    version: '^1.0.0',
                    configHash: 'hash-v1'
                }
            }
        });
    });

    it('omits registryMetadata when the entry carries no serverId - keeps the preference free of registry-link traces for URL-driven installs', async () => {
        const entry: MCPInstallEntry = {
            localName: 'example',
            config: { command: 'npx', args: ['-y', 'example-mcp'] }
        };

        await editor.installFromEntry(entry);

        const stored = prefs.snapshot<Record<string, Record<string, unknown>>>(MCP_SERVERS_PREF)!.example;
        expect(stored).to.not.have.property('registryMetadata');
    });

    it('omits optional metadata fields the entry does not carry while keeping the required serverId', async () => {
        const entry: MCPInstallEntry = {
            localName: 'example',
            config: { command: 'npx', args: ['-y', 'example-mcp'] },
            serverId: 'io.github.example/example-mcp'
        };

        await editor.installFromEntry(entry);

        const stored = prefs.snapshot<Record<string, { registryMetadata?: Record<string, unknown> }>>(MCP_SERVERS_PREF)!.example;
        expect(stored.registryMetadata).to.deep.equal({ serverId: 'io.github.example/example-mcp' });
    });

    it('applies the autostart override the dialog collected', async () => {
        const entry: MCPInstallEntry = {
            localName: 'example',
            config: { command: 'npx', args: ['-y', 'example-mcp'] }
        };

        await editor.installFromEntry(entry, { autostart: false });

        expect(prefs.snapshot<Record<string, { autostart?: boolean }>>(MCP_SERVERS_PREF)!.example.autostart).to.equal(false);
    });

    it('fills serverAuthToken when the entry config advertises the slot - even if the slot was empty', async () => {
        const entry: MCPInstallEntry = {
            localName: 'example',
            config: { serverUrl: 'https://example.com/mcp', serverAuthToken: '' }
        };

        await editor.installFromEntry(entry, { serverAuthToken: 'secret-123' });

        expect(prefs.snapshot<Record<string, { serverAuthToken?: string }>>(MCP_SERVERS_PREF)!.example.serverAuthToken).to.equal('secret-123');
    });

    it('ignores serverAuthToken when the entry config does not advertise the slot - avoids leaking it onto local entries', async () => {
        const entry: MCPInstallEntry = {
            localName: 'example',
            // No `serverAuthToken` key - entry is local stdio.
            config: { command: 'npx', args: ['-y', 'example-mcp'] }
        };

        await editor.installFromEntry(entry, { serverAuthToken: 'should-be-ignored' });

        expect(prefs.snapshot<Record<string, Record<string, unknown>>>(MCP_SERVERS_PREF)!.example).to.not.have.property('serverAuthToken');
    });

    it('fills the OAuth client credentials while keeping the registry-fixed OAuth parts', async () => {
        const entry: MCPInstallEntry = {
            localName: 'example',
            config: {
                serverUrl: 'https://mcp.example.com/mcp',
                oauth: { clientId: '<clientId>', clientSecret: '<clientSecret>', resource: 'https://mcp.example.com' }
            }
        };

        await editor.installFromEntry(entry, { oauthClientId: 'real-id', oauthClientSecret: 'real-secret' });

        expect(prefs.snapshot<Record<string, { oauth?: object }>>(MCP_SERVERS_PREF)!.example.oauth).to.deep.equal({
            clientId: 'real-id',
            clientSecret: 'real-secret',
            resource: 'https://mcp.example.com'
        });
    });

    it('ignores OAuth credentials when the entry config does not advertise an oauth block', async () => {
        const entry: MCPInstallEntry = {
            localName: 'example',
            config: { command: 'npx', args: ['-y', 'example-mcp'] }
        };

        await editor.installFromEntry(entry, { oauthClientId: 'should-be-ignored', oauthClientSecret: 'should-be-ignored' });

        expect(prefs.snapshot<Record<string, Record<string, unknown>>>(MCP_SERVERS_PREF)!.example).to.not.have.property('oauth');
    });

    it('preserves unrelated servers already in the preference', async () => {
        await prefs.set(MCP_SERVERS_PREF, {
            other: { command: 'node', args: ['unrelated.js'] }
        });
        const entry: MCPInstallEntry = {
            localName: 'example',
            config: { command: 'npx', args: ['-y', 'example-mcp'] }
        };

        await editor.installFromEntry(entry);

        const all = prefs.snapshot<Record<string, unknown>>(MCP_SERVERS_PREF)!;
        expect(Object.keys(all).sort()).to.deep.equal(['example', 'other']);
        expect(all.other).to.deep.equal({ command: 'node', args: ['unrelated.js'] });
    });
});

describe('MCPServerEditor OAuth form handling', () => {

    let prefs: FakePreferenceService;
    let editor: MCPServerEditorImpl;

    beforeEach(() => {
        const container = new Container();
        prefs = new FakePreferenceService();
        container.bind(PreferenceService).toConstantValue(prefs as unknown as PreferenceService);
        container.bind(MessageService).toConstantValue({ error: () => undefined } as unknown as MessageService);
        container.bind(MCPFrontendService).toConstantValue({} as unknown as MCPFrontendService);
        container.bind(MCPServerConfigurationProvider).toConstantValue({ onDidChange: Event.None, getServers: () => new Map() });
        container.bind(MCPServerEditDialogFactory).toConstantValue(() => {
            throw new Error('MCPServerEditDialogFactory should not be invoked in these tests');
        });
        container.bind(MCPServerEditorImpl).toSelf().inSingletonScope();
        editor = container.get(MCPServerEditorImpl);
    });

    function localFormData(overrides: Partial<MCPServerFormData>): MCPServerFormData {
        return { ...remoteFormData({}), name: 'local-server', serverType: 'local', command: 'node', serverUrl: '', ...overrides };
    }

    it('stores each argument verbatim, so one containing a space stays a single argument', async () => {
        await editor.save(localFormData({ args: ['--root', '/home/me/My Documents', '--verbose'] }));

        expect(prefs.snapshot<Record<string, { args?: string[] }>>(MCP_SERVERS_PREF)!['local-server'].args)
            .to.deep.equal(['--root', '/home/me/My Documents', '--verbose']);
    });

    it('drops blank arguments rather than writing empty strings', async () => {
        await editor.save(localFormData({ args: ['--root', '   ', ''] }));

        expect(prefs.snapshot<Record<string, { args?: string[] }>>(MCP_SERVERS_PREF)!['local-server'].args).to.deep.equal(['--root']);
    });

    function remoteFormData(overrides: Partial<MCPServerFormData>): MCPServerFormData {
        return {
            name: 'oauth-server',
            serverType: 'remote',
            command: '',
            args: [],
            env: '',
            serverUrl: 'https://mcp.example.com/mcp',
            serverAuthToken: '',
            serverAuthTokenHeader: '',
            headers: '',
            oauthClientId: '',
            oauthClientSecret: '',
            oauthScopes: '',
            oauthAuthorizationServer: '',
            oauthResource: '',
            autostart: false,
            deferLoading: false,
            ...overrides
        };
    }

    it('persists OAuth fields for a remote MCP server', async () => {
        await editor.save(remoteFormData({
            serverType: 'remote-oauth',
            oauthClientId: 'client-id',
            oauthClientSecret: 'client-secret',
            oauthScopes: 'mcp.read mcp.write',
            oauthAuthorizationServer: 'https://auth.example.com',
            oauthResource: 'https://mcp.example.com/mcp'
        }));

        expect(prefs.snapshot(MCP_SERVERS_PREF)).to.deep.equal({
            'oauth-server': {
                serverUrl: 'https://mcp.example.com/mcp',
                autostart: false,
                deferLoading: false,
                oauth: {
                    clientId: 'client-id',
                    clientSecret: 'client-secret',
                    scopes: ['mcp.read', 'mcp.write'],
                    authorizationServer: 'https://auth.example.com',
                    resource: 'https://mcp.example.com/mcp'
                }
            }
        });
    });

    it('omits OAuth config when token authentication is selected even if OAuth fields are populated', async () => {
        await editor.save(remoteFormData({
            serverType: 'remote',
            oauthClientId: 'client-id',
            oauthClientSecret: 'client-secret',
            oauthScopes: 'mcp.read mcp.write',
            oauthAuthorizationServer: 'https://auth.example.com',
            oauthResource: 'https://mcp.example.com/mcp'
        }));

        expect(prefs.snapshot(MCP_SERVERS_PREF)).to.deep.equal({
            'oauth-server': {
                serverUrl: 'https://mcp.example.com/mcp',
                autostart: false,
                deferLoading: false
            }
        });
    });

    it('does not persist auth token fields when OAuth authentication is selected', async () => {
        await editor.save(remoteFormData({
            serverType: 'remote-oauth',
            serverAuthToken: 'stale-token',
            serverAuthTokenHeader: 'X-Auth'
        }));

        expect(prefs.snapshot(MCP_SERVERS_PREF)).to.deep.equal({
            'oauth-server': {
                serverUrl: 'https://mcp.example.com/mcp',
                autostart: false,
                deferLoading: false,
                oauth: {}
            }
        });
    });

    it('drops the stored oauth block when an OAuth server is switched to token authentication', async () => {
        await prefs.set(MCP_SERVERS_PREF, {
            'oauth-server': {
                serverUrl: 'https://mcp.example.com/mcp',
                autostart: false,
                oauth: { clientId: 'client-id' },
                registryMetadata: { serverId: 'io.github.example/example-mcp' }
            }
        });

        await editor.save(remoteFormData({ serverType: 'remote', serverAuthToken: 'token-123' }));

        // Extra fields like registryMetadata survive the edit, but the oauth block of the previous
        // server type must not - a retained oauth key would conflict with the new token.
        expect(prefs.snapshot(MCP_SERVERS_PREF)).to.deep.equal({
            'oauth-server': {
                serverUrl: 'https://mcp.example.com/mcp',
                autostart: false,
                deferLoading: false,
                serverAuthToken: 'token-123',
                registryMetadata: { serverId: 'io.github.example/example-mcp' }
            }
        });
    });

    it('drops stale token fields when a token server is switched to OAuth', async () => {
        await prefs.set(MCP_SERVERS_PREF, {
            'oauth-server': {
                serverUrl: 'https://mcp.example.com/mcp',
                autostart: false,
                serverAuthToken: 'old-token',
                serverAuthTokenHeader: 'X-Auth'
            }
        });

        await editor.save(remoteFormData({ serverType: 'remote-oauth', oauthClientId: 'client-id' }));

        expect(prefs.snapshot(MCP_SERVERS_PREF)).to.deep.equal({
            'oauth-server': {
                serverUrl: 'https://mcp.example.com/mcp',
                autostart: false,
                deferLoading: false,
                oauth: { clientId: 'client-id' }
            }
        });
    });

    it('drops remote-only fields when a remote OAuth server is switched to a local command', async () => {
        await prefs.set(MCP_SERVERS_PREF, {
            'oauth-server': {
                serverUrl: 'https://mcp.example.com/mcp',
                autostart: false,
                oauth: { clientId: 'client-id' },
                headers: { 'X-Custom': 'value' }
            }
        });

        await editor.save(remoteFormData({ serverType: 'local', command: 'npx' }));

        expect(prefs.snapshot(MCP_SERVERS_PREF)).to.deep.equal({
            'oauth-server': {
                command: 'npx',
                autostart: false,
                deferLoading: false
            }
        });
    });

    it('preserves the Agent Plugin fields of a local server, which the dialog never edits', async () => {
        await prefs.set(MCP_SERVERS_PREF, {
            'oauth-server': {
                command: 'node',
                cwd: '/plugins/io.example_bq',
                pluginRoot: '/plugins/io.example_bq',
                pluginData: '/plugin-data/io.example_bq',
                registryMetadata: { pluginId: 'io.example/bq' }
            }
        });

        await editor.save(remoteFormData({ serverType: 'local', command: 'node', args: ['server.js'], autostart: true }));

        expect(prefs.snapshot(MCP_SERVERS_PREF)).to.deep.equal({
            'oauth-server': {
                command: 'node',
                args: ['server.js'],
                cwd: '/plugins/io.example_bq',
                pluginRoot: '/plugins/io.example_bq',
                pluginData: '/plugin-data/io.example_bq',
                autostart: true,
                deferLoading: false,
                registryMetadata: { pluginId: 'io.example/bq' }
            }
        });
    });

    it('drops the Agent Plugin fields when a local plugin server is switched to remote', async () => {
        await prefs.set(MCP_SERVERS_PREF, {
            'oauth-server': {
                command: 'node',
                cwd: '/plugins/io.example_bq',
                pluginRoot: '/plugins/io.example_bq',
                pluginData: '/plugin-data/io.example_bq'
            }
        });

        await editor.save(remoteFormData({ serverType: 'remote', autostart: true }));

        expect(prefs.snapshot(MCP_SERVERS_PREF)).to.deep.equal({
            'oauth-server': {
                serverUrl: 'https://mcp.example.com/mcp',
                autostart: true,
                deferLoading: false
            }
        });
    });

    it('pre-populates OAuth fields when converting a remote server to form data', () => {
        const server: RemoteMCPServerDescription = {
            name: 'oauth-server',
            serverUrl: 'https://mcp.example.com/mcp',
            oauth: {
                clientId: 'client-id',
                clientSecret: 'client-secret',
                scopes: ['mcp.read', 'mcp.write'],
                authorizationServer: 'https://auth.example.com',
                resource: 'https://mcp.example.com/mcp'
            }
        };

        const formData = (editor as unknown as { toFormData(server: MCPServerDescription): MCPServerFormData | undefined }).toFormData(server);

        expect(formData).to.deep.include({
            name: 'oauth-server',
            serverType: 'remote-oauth',
            serverUrl: 'https://mcp.example.com/mcp',
            oauthClientId: 'client-id',
            oauthClientSecret: 'client-secret',
            oauthScopes: 'mcp.read mcp.write',
            oauthAuthorizationServer: 'https://auth.example.com',
            oauthResource: 'https://mcp.example.com/mcp'
        });
    });
});

describe('MCPServerEditor with names that mcp.json defines', () => {

    let prefs: FakePreferenceService;
    let editor: MCPServerEditorImpl;
    let warnings: string[];
    let offeredNames: string[] | undefined;
    let dialogResult: MCPServerFormData | undefined;

    const entry = (localName: string): MCPInstallEntry => ({ localName, config: { command: 'npx' } });
    const form = (name: string): MCPServerFormData => ({
        name, serverType: 'local', command: 'npx', args: [], env: '', serverUrl: '', serverAuthToken: '', serverAuthTokenHeader: '', headers: '',
        oauthClientId: '', oauthClientSecret: '', oauthScopes: '', oauthAuthorizationServer: '', oauthResource: '', autostart: false, deferLoading: false
    });

    beforeEach(async () => {
        warnings = [];
        offeredNames = undefined;
        dialogResult = undefined;
        prefs = new FakePreferenceService();
        await prefs.set(MCP_SERVERS_PREF, { configured: { command: 'a' }, hidden: { command: 'b' } });
        const value = { command: 'node' };
        const file = { value, origin: { kind: 'file', uri: new URI('user-storage:/user/mcp.json') } } as const;
        const configurations = new Map<string, MCPServerConfiguration>([
            ['configured', { value, origin: { kind: 'preference' } }], ['shared', file], ['hidden', file]
        ]);
        const container = new Container();
        container.bind(PreferenceService).toConstantValue(prefs as unknown as PreferenceService);
        container.bind(MessageService).toConstantValue({
            error: () => undefined,
            // Stays open until the user closes it, which saving must not wait for.
            warn: (message: string) => { warnings.push(message); return new Promise(() => { }); }
        } as unknown as MessageService);
        container.bind(MCPFrontendService).toConstantValue({
            getServerNames: async () => ['configured', 'shared', 'hidden', 'github']
        } as unknown as MCPFrontendService);
        container.bind(MCPServerConfigurationProvider).toConstantValue({ onDidChange: Event.None, getServers: () => configurations });
        container.bind(MCPServerEditDialogFactory).toConstantValue((parameters => {
            offeredNames = parameters.existingServerNames;
            return { open: async () => dialogResult };
        }) as MCPServerEditDialogFactory);
        container.bind(MCPServerEditorImpl).toSelf().inSingletonScope();
        editor = container.get(MCPServerEditorImpl);
    });

    it('saves a server added in the dialog and warns that it has no effect', async () => {
        dialogResult = form('shared');
        await editor.openAddServer();

        expect(prefs.snapshot<object>(MCP_SERVERS_PREF)).to.have.property('shared');
        expect(warnings).to.have.lengthOf(1);
        expect(warnings[0]).to.contain('"shared"').and.to.contain('no effect');
    });

    it('lets the dialog reject only names that the preference or other code uses, including a hidden entry of the preference', async () => {
        await editor.openAddServer();

        expect(offeredNames).to.deep.equal(['configured', 'hidden', 'github']);
    });

    it('installs a server and warns that it has no effect', async () => {
        await editor.installFromEntry(entry('shared'));

        expect(prefs.snapshot<object>(MCP_SERVERS_PREF)).to.have.property('shared');
        expect(warnings).to.have.lengthOf(1);
    });

    it('does not warn about a new name or a name that only the preference defines', async () => {
        await editor.save(form('configured'));
        await editor.save(form('new'));
        await editor.installFromEntry(entry('configured'));

        expect(warnings).to.be.empty;
    });

    it('does not warn when saving failed', async () => {
        prefs.set = async () => { throw new Error('read-only'); };
        await editor.save(form('shared'));

        expect(warnings).to.be.empty;
    });
});
