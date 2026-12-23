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
import * as http from 'http';
import { AddressInfo } from 'net';
import { format } from 'util';
import { MCPServerDescription } from '../common/index.js';
import { MCPOAuthClientProviderFactory } from './mcp-oauth-client-provider-factory.js';
import { MCPServerManagerImpl } from './mcp-server-manager-impl.js';
import { MCPOAuthCredentialStore } from './mcp-oauth-credential-store.js';
import { MCPServer } from './mcp-server.js';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';

describe('MCPServerManagerImpl OAuth cleanup', () => {
    it('stops a running server before clearing OAuth credentials', async () => {
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            isRunning: () => true,
            isStopped: () => false,
            isInFlight: () => false,
            stop: async () => { calls.push('stop'); }
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); }
        };

        await manager.signOut('asana');

        expect(calls).to.deep.equal(['stop', 'clear']);
    });

    it('stops the server and notifies clients on stopServer', async () => {
        // Cancellation of an in-flight OAuth flow is now MCPServer.stop()'s responsibility (via
        // authProvider.cancel()); the manager only orchestrates stop + notify.
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            stop: async () => { calls.push('stop'); }
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {};
        const client = { onDidUpdateMCPServers: () => ({ dispose: () => { } }), didUpdateMCPServers: () => { calls.push('notify'); } };
        manager.setClient(client as never);

        await manager.stopServer('asana');

        expect(calls).to.deep.equal(['stop', 'notify']);
    });

    it('still notifies clients when stopping a server fails', async () => {
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            stop: async () => { calls.push('stop'); throw new Error('transport hung'); }
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {};
        const client = { onDidUpdateMCPServers: () => ({ dispose: () => { } }), didUpdateMCPServers: () => { calls.push('notify'); } };
        manager.setClient(client as never);

        try {
            await manager.stopServer('asana');
            throw new Error('Expected stopServer to propagate stop failure');
        } catch (error) {
            expect((error as Error).message).to.equal('transport hung');
        }

        expect(calls).to.deep.equal(['stop', 'notify']);
    });

    it('stops every managed server when the frontend disconnects', async () => {
        // Server.stop() now cancels its own in-flight OAuth flow; the manager just iterates and stops.
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const client = { onDidUpdateMCPServers: () => ({ dispose: () => { } }), didUpdateMCPServers: () => { } };
        const server = {
            stop: async () => { calls.push('stop'); }
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {};

        manager.setClient(client as never);
        manager.disconnectClient(client as never);
        await Promise.resolve();

        expect(calls).to.deep.equal(['stop']);
    });

    it('clears OAuth credentials when removing a server after stopping it', async () => {
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            stop: async () => { calls.push('stop'); }
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); }
        };

        await manager.removeServer('asana');

        expect(calls).to.deep.equal(['stop', 'clear']);
    });

    it('still clears OAuth credentials and removes the server when stopping it fails', async () => {
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            stop: async () => { calls.push('stop'); throw new Error('transport hung'); }
        };
        const servers = new Map<string, MCPServer>([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = servers;
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); }
        };

        await manager.removeServer('asana');

        expect(calls).to.deep.equal(['stop', 'clear']);
        expect(servers.has('asana')).to.be.false;
    });

    it('does not stop a running server for non-connection preference changes', async () => {
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            isRunning: () => true,
            isStopped: () => false,
            isInFlight: () => false,
            stop: async () => { calls.push('stop'); },
            getCachedDescription: () => ({ name: 'asana', serverUrl: 'https://mcp.example.com/mcp', autostart: true }),
            update: () => { calls.push('update'); },
            setWorkspaceRoots: () => { },
            onDidUpdateStatus: () => ({ dispose: () => { } })
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); }
        };

        await manager.addOrUpdateServer({ name: 'asana', serverUrl: 'https://mcp.example.com/mcp', autostart: false });

        expect(calls).to.deep.equal(['update']);
    });

    describe('an Agent Plugin server', () => {

        const pluginServer = (overrides: Record<string, unknown> = {}) => ({
            name: 'bigquery',
            command: 'node',
            args: ['server.js'],
            cwd: '/home/u/.agents/plugins/acme_bq',
            pluginRoot: '/home/u/.agents/plugins/acme_bq',
            pluginData: '/home/u/.agents/plugin-data/acme_bq',
            autostart: true,
            registryMetadata: { pluginId: 'io.github.acme/bq', configHash: 'h1', installedAt: '2026-08-17T10:00:00.000Z' },
            ...overrides
        });

        async function apply(next: Record<string, unknown>): Promise<string[]> {
            const calls: string[] = [];
            const manager = new MCPServerManagerImpl();
            const server = {
                isRunning: () => true,
                isStopped: () => false,
                isInFlight: () => false,
                stop: async () => { calls.push('stop'); },
                getCachedDescription: () => pluginServer(),
                update: () => { calls.push('update'); },
                setWorkspaceRoots: () => { },
                onDidUpdateStatus: () => ({ dispose: () => { } })
            };
            (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
                ['bigquery', server as unknown as MCPServer]
            ]);
            (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = { clear: async () => { } };
            await manager.addOrUpdateServer(next as unknown as Parameters<typeof manager.addOrUpdateServer>[0]);
            return calls;
        }

        it('restarts when the plugin was re-installed, even though its own configuration is identical', async () => {
            // An update or a Fix deletes and re-creates the very directory the child is working in while
            // changing nothing the server declared. Without a restart the process keeps running against
            // a root that no longer exists.
            const reinstalled = { ...pluginServer().registryMetadata, installedAt: '2026-08-17T12:00:00.000Z' };

            expect(await apply(pluginServer({ registryMetadata: reinstalled }))).to.deep.equal(['stop', 'update']);
        });

        it('restarts when the working directory or either plugin path changes, because all three reach the process', async () => {
            expect(await apply(pluginServer({ cwd: '/somewhere/else' }))).to.deep.equal(['stop', 'update']);
            expect(await apply(pluginServer({ pluginRoot: '/other/root' }))).to.deep.equal(['stop', 'update']);
            expect(await apply(pluginServer({ pluginData: '/other/data' }))).to.deep.equal(['stop', 'update']);
        });

        it('does not restart when nothing that reaches the process changed', async () => {
            expect(await apply(pluginServer())).to.deep.equal(['update']);
            expect(await apply(pluginServer({ autostart: false }))).to.deep.equal(['update']);
        });
    });

    it('restarts a running server for connection preference changes', async () => {
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            isRunning: () => true,
            isStopped: () => false,
            isInFlight: () => false,
            stop: async () => { calls.push('stop'); },
            getCachedDescription: () => ({ name: 'asana', serverUrl: 'https://mcp.example.com/mcp', headers: { old: 'header' } }),
            update: () => { calls.push('update'); },
            setWorkspaceRoots: () => { },
            onDidUpdateStatus: () => ({ dispose: () => { } })
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); }
        };

        await manager.addOrUpdateServer({ name: 'asana', serverUrl: 'https://mcp.example.com/mcp', headers: { new: 'header' } });

        // cancel is now MCPServer.stop()'s responsibility; the manager only orchestrates stop + update.
        expect(calls).to.deep.equal(['stop', 'update']);
    });

    it('clears credentials when OAuth client scope changes for a stopped server', async () => {
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            isRunning: () => false,
            isStopped: () => true,
            isInFlight: () => false,
            stop: async () => { calls.push('stop'); },
            getCachedDescription: () => ({
                name: 'asana', serverUrl: 'https://mcp.example.com/mcp', oauth: { clientId: 'old', scopes: ['old'] }
            }),
            update: () => { calls.push('update'); },
            setWorkspaceRoots: () => { },
            onDidUpdateStatus: () => ({ dispose: () => { } })
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); }
        };

        await manager.addOrUpdateServer({
            name: 'asana', serverUrl: 'https://mcp.example.com/mcp', oauth: { clientId: 'new', scopes: ['new'] }
        });

        expect(calls).to.deep.equal(['clear', 'update']);
    });

    it('clears credentials when OAuth client scope changes', async () => {
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            isRunning: () => true,
            isStopped: () => false,
            isInFlight: () => false,
            stop: async () => { calls.push('stop'); },
            getCachedDescription: () => ({
                name: 'asana', serverUrl: 'https://mcp.example.com/mcp', oauth: { clientId: 'old', scopes: ['old'] }
            }),
            update: () => { calls.push('update'); },
            setWorkspaceRoots: () => { },
            onDidUpdateStatus: () => ({ dispose: () => { } })
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); }
        };

        await manager.addOrUpdateServer({
            name: 'asana', serverUrl: 'https://mcp.example.com/mcp', oauth: { clientId: 'new', scopes: ['new'] }
        });

        expect(calls).to.deep.equal(['stop', 'clear', 'update']);
    });

    it('stops a running server and clears credentials before disabling OAuth', async () => {
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            isRunning: () => true,
            isStopped: () => false,
            isInFlight: () => false,
            stop: async () => { calls.push('stop'); },
            getCachedDescription: () => ({ name: 'asana', serverUrl: 'https://mcp.example.com/mcp', oauth: {} }),
            update: () => { calls.push('update'); },
            setWorkspaceRoots: () => { },
            onDidUpdateStatus: () => ({ dispose: () => { } })
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); }
        };

        await manager.addOrUpdateServer({ name: 'asana', serverUrl: 'https://mcp.example.com/mcp' });

        expect(calls).to.deep.equal(['stop', 'clear', 'update']);
    });

    it('clears OAuth credentials when a resolve() rewrites the credential scope on startServer', async () => {
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const initialDescription = {
            name: 'asana',
            serverUrl: 'https://mcp.example.com/mcp',
            oauth: { clientId: 'old', scopes: ['old'] },
            // resolve mixed in by getDescription path; the rewrite changes the credential scope.
            resolve: async () => ({
                name: 'asana',
                serverUrl: 'https://mcp.example.com/mcp',
                oauth: { clientId: 'new', scopes: ['new'] }
            })
        };
        const server = {
            isRunning: () => false,
            stop: async () => { calls.push('stop'); },
            start: async () => { calls.push('start'); },
            getDescription: async () => initialDescription,
            update: () => { calls.push('update'); }
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); },
            getLaunchScopeHash: async () => undefined,
            setLaunchScopeHash: async () => { }
        };

        await manager.startServer('asana');

        // clear must run before start so the previous scope's credentials are wiped before the new
        // scope-keyed credential lookups happen during server.start().
        expect(calls).to.deep.equal(['clear', 'start']);
    });

    it('does not re-update or clear when resolve() returns the same configuration during startServer', async () => {
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const sameConfiguration = {
            name: 'asana',
            serverUrl: 'https://mcp.example.com/mcp',
            oauth: { clientId: 'static' }
        };
        const server = {
            isRunning: () => false,
            stop: async () => { calls.push('stop'); },
            start: async () => { calls.push('start'); },
            // getDescription mixes in runtime status/tools/error fields; resolve() must still be considered
            // equivalent because only configuration fields are compared.
            getDescription: async () => ({
                ...sameConfiguration,
                status: 'Not Connected',
                tools: [],
                resolve: async () => ({ ...sameConfiguration })
            }),
            update: () => { calls.push('update'); }
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); },
            getLaunchScopeHash: async () => undefined,
            setLaunchScopeHash: async () => { }
        };

        await manager.startServer('asana');

        expect(calls).to.deep.equal(['start']);
    });

    it('does not re-update when resolve() returns the same configuration with reordered properties', async () => {
        // A user-authored resolve() implementation should be free to construct the returned object in any
        // insertion order without being mistaken for a changed configuration.
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            isRunning: () => false,
            stop: async () => { calls.push('stop'); },
            start: async () => { calls.push('start'); },
            getDescription: async () => ({
                name: 'asana',
                serverUrl: 'https://mcp.example.com/mcp',
                autostart: true,
                oauth: { clientId: 'static', scopes: ['mcp.read'] },
                resolve: async () => ({
                    // Same fields, different insertion order. JSON.stringify would compare unequal.
                    oauth: { scopes: ['mcp.read'], clientId: 'static' },
                    autostart: true,
                    serverUrl: 'https://mcp.example.com/mcp',
                    name: 'asana'
                })
            }),
            update: () => { calls.push('update'); }
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); },
            getLaunchScopeHash: async () => undefined,
            setLaunchScopeHash: async () => { }
        };

        await manager.startServer('asana');

        expect(calls).to.deep.equal(['start']);
    });

    it('does not restart a running server when an update leaves the oauth configuration unchanged', async () => {
        // `connectionDescription` projects the oauth object by presence: an identical oauth block must
        // compare equal so a no-op preference write does not bounce the connection.
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            isRunning: () => true,
            isStopped: () => false,
            isInFlight: () => false,
            stop: async () => { calls.push('stop'); },
            getCachedDescription: () => ({
                name: 'asana',
                serverUrl: 'https://mcp.example.com/mcp',
                oauth: { clientId: 'static' }
            }),
            update: () => { calls.push('update'); },
            setWorkspaceRoots: () => { },
            onDidUpdateStatus: () => ({ dispose: () => { } })
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); }
        };

        // Only the non-connection `autostart` field changes; the oauth block is identical.
        await manager.addOrUpdateServer({
            name: 'asana', serverUrl: 'https://mcp.example.com/mcp', oauth: { clientId: 'static' }, autostart: false
        });

        expect(calls).to.deep.equal(['update']);
    });

    it('restarts a running server when an oauth block is added (presence enables OAuth)', async () => {
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            isRunning: () => true,
            isStopped: () => false,
            isInFlight: () => false,
            stop: async () => { calls.push('stop'); },
            getCachedDescription: () => ({ name: 'asana', serverUrl: 'https://mcp.example.com/mcp' }),
            update: () => { calls.push('update'); },
            setWorkspaceRoots: () => { },
            onDidUpdateStatus: () => ({ dispose: () => { } })
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); }
        };

        await manager.addOrUpdateServer({ name: 'asana', serverUrl: 'https://mcp.example.com/mcp', oauth: {} });

        expect(calls).to.deep.equal(['stop', 'update']);
    });

    it('stops an in-flight server (AuthenticationRequired) before applying a connection-affecting update', async () => {
        // An edit landing while AuthenticationRequired must trigger cancel + stop, otherwise the in-flight
        // doStart continues on the OLD URL while reads see the NEW one. Only `!isStopped()` catches this state.
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            isRunning: () => false,
            isStopped: () => false,
            isInFlight: () => true,
            stop: async () => { calls.push('stop'); },
            getCachedDescription: () => ({ name: 'asana', serverUrl: 'https://mcp.example.com/mcp', oauth: {} }),
            update: () => { calls.push('update'); },
            setWorkspaceRoots: () => { },
            onDidUpdateStatus: () => ({ dispose: () => { } })
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); }
        };

        // The user changes serverUrl while mid sign-in. The connection projection differs (the URL
        // changed), so stop must run before update. cancel of the in-flight OAuth is now MCPServer.stop()'s
        // responsibility, observed at the unit level via authProvider.cancel() in the MCPServer spec.
        await manager.addOrUpdateServer({ name: 'asana', serverUrl: 'https://mcp.example.com/other', oauth: {} });

        expect(calls).to.deep.equal(['stop', 'clear', 'update']);
    });

    it('does not stop an in-flight server when only non-connection fields change', async () => {
        // Companion case: leave the in-flight doStart alone; new description's non-connection fields apply next start.
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            isRunning: () => false,
            isStopped: () => false,
            isInFlight: () => true,
            stop: async () => { calls.push('stop'); },
            getCachedDescription: () => ({ name: 'asana', serverUrl: 'https://mcp.example.com/mcp', autostart: true }),
            update: () => { calls.push('update'); },
            setWorkspaceRoots: () => { },
            onDidUpdateStatus: () => ({ dispose: () => { } })
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); }
        };

        // Only `autostart` changes — not a connection-projection field.
        await manager.addOrUpdateServer({ name: 'asana', serverUrl: 'https://mcp.example.com/mcp', autostart: false });

        expect(calls).to.deep.equal(['update']);
    });

    it('signOut isolates credential cleanup and client notification from a failing stop()', async () => {
        // A failing stop() must not block credential wipe or UI refresh.
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            isRunning: () => true,
            isStopped: () => false,
            isInFlight: () => false,
            stop: async () => { calls.push('stop'); throw new Error('transport hung'); }
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); }
        };
        const client = { onDidUpdateMCPServers: () => ({ dispose: () => { } }), didUpdateMCPServers: () => { calls.push('notify'); } };
        manager.setClient(client as never);

        await manager.signOut('asana');

        expect(calls).to.deep.equal(['stop', 'clear', 'notify']);
    });

    it('signOut stops an in-flight (AuthenticationRequired) server and clears credentials', async () => {
        // `!isStopped()` (rather than `isRunning()`) so an AuthenticationRequired sign-out drops the
        // in-flight handshake along with the stored tokens, not just the tokens.
        const calls: string[] = [];
        const manager = new MCPServerManagerImpl();
        (manager as unknown as { logger: MockLogger }).logger = new MockLogger();
        const server = {
            isRunning: () => false,
            isStopped: () => false,
            isInFlight: () => true,
            stop: async () => { calls.push('stop'); }
        };
        (manager as unknown as { servers: Map<string, MCPServer> }).servers = new Map([
            ['asana', server as unknown as MCPServer]
        ]);
        (manager as unknown as { credentialStore: Partial<MCPOAuthCredentialStore> }).credentialStore = {
            clear: async () => { calls.push('clear'); }
        };

        await manager.signOut('asana');

        expect(calls).to.deep.equal(['stop', 'clear']);
    });
});

describe('MCPServerManagerImpl resolve', () => {

    /** Minimal stdio MCP server whose only tool reports the arguments and the `TEST_VAR` it was launched with. */
    const LAUNCH_REPORTING_SERVER = `
        const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
        require('readline').createInterface({ input: process.stdin }).on('line', line => {
            const { id, method, params } = JSON.parse(line);
            if (method === 'initialize') {
                send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } } });
            } else if (method === 'tools/list') {
                const description = process.pid + ' ' + process.argv.slice(1).join(' ') + ' ' + process.env.TEST_VAR;
                send({ id, result: { tools: [{ name: 'launch', description, inputSchema: { type: 'object' } }] } });
            }
        });`;

    const original = {
        name: 'local',
        command: process.execPath,
        args: ['-e', LAUNCH_REPORTING_SERVER, '--', '${input:arg}'],
        env: { TEST_VAR: '${input:secret}' }
    };

    const withValues = (arg: string, secret: string): MCPServerDescription => ({
        name: 'local',
        command: process.execPath,
        args: ['-e', LAUNCH_REPORTING_SERVER, '--', arg],
        env: { TEST_VAR: secret }
    });

    let manager: MCPServerManagerImpl;
    let calls: string[];
    let logged: string[];
    /** Part of the stored credentials, which outlive a manager. */
    let scopeHash: string | undefined;
    let originalConsole: Pick<Console, 'log' | 'error'>;

    beforeEach(() => {
        calls = [];
        logged = [];
        originalConsole = { log: console.log, error: console.error };
        console.log = console.error = (...args: unknown[]) => { logged.push(format(...args)); };
        scopeHash = undefined;
        manager = createManager();
    });

    function createManager(): MCPServerManagerImpl {
        return Object.assign(new MCPServerManagerImpl(), {
            logger: new MockLogger(),
            credentialStore: {
                clear: async () => {
                    calls.push('clear');
                    scopeHash = undefined;
                },
                getLaunchScopeHash: async () => scopeHash,
                setLaunchScopeHash: async (_name, hash) => { scopeHash = hash; },
                hasTokens: async (_name: string, serverUrl: string) => serverUrl === 'http://127.0.0.1:1/resolved'
            } satisfies Partial<MCPOAuthCredentialStore>,
            oauthClientProviderFactory: {
                create: async (_name, serverUrl, oauth) => {
                    calls.push(`authorize ${serverUrl} ${oauth.clientId}`);
                    throw new Error('no authorization in this test');
                }
            } satisfies Partial<MCPOAuthClientProviderFactory>
        });
    }

    afterEach(async () => {
        try {
            for (const name of await manager.getServerNames()) {
                await manager.removeServer(name);
            }
        } finally {
            Object.assign(console, originalConsole);
        }
    });

    /** What the running process was launched with, without its process id. */
    async function launchedWith(): Promise<string | undefined> {
        return (await manager.getTools('local')).tools[0]?.description?.replace(/^\d+ /, '');
    }

    async function errorOf(promise: Promise<unknown>): Promise<string | undefined> {
        return promise.then(() => undefined, error => (error as Error).message);
    }

    it('resolves again at every start and launches with the latest result', async () => {
        const results = [withValues('first', 'secret-1'), withValues('second', 'secret-2')];
        const resolvedFrom: unknown[] = [];
        await manager.addOrUpdateServer({
            ...original,
            resolve: async description => {
                resolvedFrom.push('args' in description && description.args?.[3]);
                return results.shift();
            }
        });

        await manager.startServer('local');
        expect(await launchedWith()).to.equal('first secret-1');
        await manager.stopServer('local');
        await manager.startServer('local');
        expect(await launchedWith()).to.equal('second secret-2');

        expect(resolvedFrom).to.deep.equal(['${input:arg}', '${input:arg}']);
    });

    it('keeps the original values in the description and in the log output', async () => {
        await manager.addOrUpdateServer({ ...original, resolve: async () => withValues('value', 'secret-1') });

        await manager.startServer('local');

        const { args, env } = await manager.getServerDescription('local') as typeof original;
        expect({ args, env }).to.deep.equal({ args: original.args, env: original.env });
        expect(logged.join('\n')).to.contain('${input:secret}').and.not.contain('secret-1');
    });

    it('does not restart a running server when its unchanged configuration is applied again', async () => {
        const resolve = async (): Promise<MCPServerDescription> => withValues('value', 'secret-1');
        await manager.addOrUpdateServer({ ...original, resolve });
        await manager.startServer('local');
        const before = (await manager.getTools('local')).tools[0].description;

        await manager.addOrUpdateServer({ ...original, resolve });

        expect(await manager.getRunningServers()).to.deep.equal(['local']);
        expect((await manager.getTools('local')).tools[0].description).to.equal(before);
    });

    it('launches with the original values when resolve returns undefined', async () => {
        const results = [withValues('value', 'secret-1'), undefined];
        await manager.addOrUpdateServer({ ...original, resolve: async () => results.shift() });

        await manager.startServer('local');
        await manager.stopServer('local');
        await manager.startServer('local');

        expect(await launchedWith()).to.equal('${input:arg} ${input:secret}');
    });

    it('aborts the start when resolve throws, and can be started afterwards', async () => {
        let cancel = true;
        await manager.addOrUpdateServer({
            ...original,
            resolve: async () => {
                if (cancel) {
                    throw new Error('cancelled');
                }
                return withValues('value', 'secret-1');
            }
        });

        expect(await errorOf(manager.startServer('local'))).to.equal('cancelled');
        expect(await manager.getActiveServers()).to.deep.equal([]);
        expect((await manager.getServerDescription('local'))?.error).to.equal(undefined);

        cancel = false;
        await manager.startServer('local');
        expect(await manager.getRunningServers()).to.deep.equal(['local']);
    });

    it('resolves only once for concurrent starts and not at all for a running server', async () => {
        let resolveCalls = 0;
        await manager.addOrUpdateServer({
            ...original,
            resolve: async () => {
                resolveCalls++;
                return withValues('value', 'secret-1');
            }
        });

        await Promise.all([manager.startServer('local'), manager.startServer('local')]);
        await manager.startServer('local');

        expect(resolveCalls).to.equal(1);
    });

    for (const [action, interrupt] of Object.entries({
        'stopped': () => manager.stopServer('local'),
        'signed out': () => manager.signOut('local'),
        'removed': () => manager.removeServer('local'),
        'disconnected from its frontend': async () => {
            const client = { onDidUpdateMCPServers: () => ({ dispose: () => { } }), didUpdateMCPServers: () => { } };
            manager.setClient(client);
            manager.disconnectClient(client);
        }
    })) {
        it(`does not launch a server that is ${action} while it is being resolved`, async () => {
            let activeWhileResolving: string[] = [];
            await manager.addOrUpdateServer({
                ...original,
                resolve: async () => {
                    activeWhileResolving = await manager.getActiveServers();
                    await interrupt();
                    return withValues('value', 'secret-1');
                }
            });

            expect(await errorOf(manager.startServer('local'))).to.equal('Cancelled');
            expect(activeWhileResolving).to.deep.equal(['local']);
            expect(logged.join('\n')).to.not.contain('Starting server');
        });
    }

    it('resolves anew for a start that follows a stop, instead of joining the cancelled start', async () => {
        let answerFirstPrompt: (description: MCPServerDescription) => void = () => { };
        const results = [
            new Promise<MCPServerDescription>(resolve => { answerFirstPrompt = resolve; }),
            Promise.resolve(withValues('second', 'secret-2'))
        ];
        await manager.addOrUpdateServer({ ...original, resolve: () => results.shift()! });

        const cancelledStart = errorOf(manager.startServer('local'));
        await manager.stopServer('local');
        await manager.startServer('local');
        answerFirstPrompt(withValues('first', 'secret-1'));

        expect(await cancelledStart).to.equal('Cancelled');
        expect(await launchedWith()).to.equal('second secret-2');
    });

    it('resolves again when the configuration changes while it is being resolved', async () => {
        await manager.addOrUpdateServer({
            ...original,
            resolve: async () => {
                await manager.addOrUpdateServer({ ...original, args: ['changed'], resolve: async () => withValues('new', 'secret-2') });
                return withValues('old', 'secret-1');
            }
        });

        await manager.startServer('local');

        expect(await launchedWith()).to.equal('new secret-2');
    });

    it('does not log resolved arguments when the process cannot be spawned', async () => {
        await manager.addOrUpdateServer({
            ...original, resolve: async () => ({ name: 'local', command: '/does/not/exist', args: ['secret-1'] })
        });

        await manager.startServer('local');

        expect((await manager.getServerDescription('local'))?.error).to.contain('ENOENT');
        expect(logged.join('\n')).to.contain('ENOENT').and.not.contain('secret-1');
    });

    it('does not show or log a resolved command that cannot be spawned', async () => {
        await manager.addOrUpdateServer({
            name: 'local', command: '/does/not/exist/${input:key}', resolve: async () => ({ name: 'local', command: '/does/not/exist/secret-1' })
        });

        await manager.startServer('local');

        expect((await manager.getServerDescription('local'))?.error).to.contain('spawn /does/not/exist/${input:key} ENOENT');
        expect(logged.join('\n')).to.contain('ENOENT').and.not.contain('secret-1');
    });

    it('does not show a short resolved value, but keeps the rest of the message', async () => {
        await manager.addOrUpdateServer({
            name: 'local', command: '/none/${input:pin}', resolve: async () => ({ name: 'local', command: '/none/E1' })
        });

        await manager.startServer('local');

        expect((await manager.getServerDescription('local'))?.error).to.equal('Error on MCP startup: Error: spawn /none/${input:pin} ENOENT');
    });

    it('does not show or log a resolved header that is invalid', async () => {
        await manager.addOrUpdateServer({
            name: 'remote', serverUrl: 'http://127.0.0.1:1/', headers: { 'x-key': 'Bearer ${input:key}' },
            resolve: async () => ({ name: 'remote', serverUrl: 'http://127.0.0.1:1/', headers: { 'x-key': 'Bearer secret\n1' } })
        });

        await manager.startServer('remote');

        const { error } = (await manager.getServerDescription('remote'))!;
        expect(error).to.contain('Error on MCP startup').and.not.contain('secret');
        expect(logged.join('\n')).to.contain('SSE fallback').and.not.contain('secret');
    });

    it('uses the resolved values for the Streamable HTTP connection and the SSE fallback', async () => {
        const requests: string[] = [];
        const endpoint = http.createServer((request, response) => {
            requests.push(`${request.method} ${request.url} ${request.headers['x-key']} ${request.headers.authorization}`);
            response.writeHead(404).end();
        });
        await new Promise<void>(resolve => endpoint.listen(0, '127.0.0.1', resolve));
        const base = `http://127.0.0.1:${(endpoint.address() as AddressInfo).port}`;
        try {
            await manager.addOrUpdateServer({
                name: 'remote', serverUrl: `${base}/original`, headers: { 'x-key': 'original' }, serverAuthToken: 'original',
                resolve: async () => ({ name: 'remote', serverUrl: `${base}/resolved`, headers: { 'x-key': 'key' }, serverAuthToken: 'token' })
            });
            await manager.startServer('remote');
        } finally {
            endpoint.close();
        }

        expect(requests).to.deep.equal(['POST /resolved key Bearer token', 'GET /resolved key Bearer token']);
    });

    describe('OAuth credentials', () => {
        const remote = (path: string, clientId?: string): MCPServerDescription =>
            ({ name: 'remote', serverUrl: `http://127.0.0.1:1/${path}`, ...(clientId && { oauth: { clientId } }) });

        async function startWith(...results: MCPServerDescription[]): Promise<void> {
            const starts = results.length;
            await manager.addOrUpdateServer({ ...remote('original', 'original'), resolve: async () => results.shift() });
            for (let i = 0; i < starts; i++) {
                await manager.startServer('remote');
            }
        }

        it('are cleared once for repeated starts that resolve to the same scope', async () => {
            await startWith(remote('resolved', 'a'), remote('resolved', 'a'));

            const authorize = 'authorize http://127.0.0.1:1/resolved a';
            expect(calls).to.deep.equal(['clear', authorize, authorize]);
        });

        it('are cleared again when a later start resolves to another scope', async () => {
            await startWith(remote('resolved', 'a'), remote('resolved', 'b'));

            expect(calls.filter(call => call === 'clear')).to.have.length(2);
        });

        it('are cleared once when resolving disables OAuth', async () => {
            await startWith(remote('resolved'), remote('resolved'));

            expect(calls).to.deep.equal(['clear']);
        });

        for (const [change, oauth, cleared] of [
            ['are kept when the first start of a new session resolves to the same scope', { clientId: 'a', scopes: ['y', 'x'] }, false],
            ['are cleared when the first start of a new session resolves to another client', { clientId: 'b', scopes: ['x', 'y'] }, true],
            ['are cleared when the first start of a new session resolves to other scopes', { clientId: 'a', scopes: ['x'] }, true],
            ['are cleared when the first start of a new session resolves to another authorization server',
                { clientId: 'a', scopes: ['x', 'y'], authorizationServer: 'https://other.example.com' }, true],
            ['are cleared when the first start of a new session resolves to another resource',
                { clientId: 'a', scopes: ['x', 'y'], resource: 'https://other.example.com' }, true],
            ['are cleared when the first start of a new session disables OAuth', undefined, true]
        ] as const) {
            it(change, async () => {
                const configured = { name: 'remote', serverUrl: '${input:url}', oauth: { clientId: '${input:client}' } };
                const resolvedTo = (config: object | undefined): MCPServerDescription =>
                    ({ name: 'remote', serverUrl: 'http://127.0.0.1:1/resolved', ...(config && { oauth: config }) });
                await manager.addOrUpdateServer({ ...configured, resolve: async () => resolvedTo({ clientId: 'a', scopes: ['x', 'y'] }) });
                await manager.startServer('remote');
                expect(scopeHash).to.match(/^[0-9a-f]{64}$/);

                calls = [];
                manager = createManager();
                await manager.addOrUpdateServer({ ...configured, resolve: async () => resolvedTo(oauth) });
                await manager.startServer('remote');

                expect(calls.includes('clear')).to.equal(cleared);
            });
        }

        const session = async (description: MCPServerDescription, resolved?: MCPServerDescription): Promise<string[]> => {
            calls = [];
            manager = createManager();
            await manager.addOrUpdateServer({ ...description, ...(resolved && { resolve: async () => resolved }) });
            await manager.startServer('remote');
            return calls.filter(call => call === 'clear');
        };

        it('are cleared in a new session when only the resolved values enabled OAuth before', async () => {
            await session(remote('original'), remote('resolved', 'a'));
            expect(scopeHash).to.not.equal(undefined);

            expect(await session(remote('original'), remote('resolved'))).to.have.length(1);
        });

        it('are cleared in a new session when a server without resolve uses another scope', async () => {
            await session(remote('resolved', 'a'), remote('resolved', 'a'));

            expect(await session(remote('resolved', 'b'))).to.have.length(1);
            expect(scopeHash).to.equal(undefined);
        });

        it('are looked up for the resolved server', async () => {
            await startWith(remote('resolved', 'a'));

            expect(await manager.hasStoredOAuthCredentials('remote')).to.equal(true);
        });
    });
});
