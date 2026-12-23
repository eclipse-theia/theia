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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
// Another spec in this package may have already set the configuration; mocha loads all
// specs into one process and `set` throws if called twice, so guard it.
try {
    FrontendApplicationConfigProvider.get();
} catch {
    FrontendApplicationConfigProvider.set({});
}

import 'reflect-metadata';

import { expect } from 'chai';
import * as sinon from 'sinon';
import { Container } from '@theia/core/shared/inversify';
import { Emitter, MessageService, PreferenceChange, PreferenceService, PreferenceScope, ProgressMessage, ILogger, URI } from '@theia/core';
import { McpFrontendApplicationContribution } from './mcp-frontend-application-contribution.js';
import { MCPServerConfigurationProvider, MCPServerConfigurationProviderImpl } from './mcp-server-configuration-provider.js';
import { mcpJsonPreferencesSchema, MCP_JSON_SECTION } from '../common/mcp-json-preferences.js';
import { MCP_SERVERS_PREF } from '../common/mcp-preferences.js';
import {
    MCPFrontendNotificationService, MCPFrontendService, MCPOAuthFrontendDelegate, MCPServerDescription, MCPServerManager, MCPServersPreference, MCPServerStatus
} from '../common/index.js';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { AiConfigurationService } from '@theia/ai-core/lib/common/ai-configuration-service';
import { ResourceContextKey } from '@theia/core/lib/browser/resource-context-key';
import { ApplicationServer } from '@theia/core/lib/common/application-protocol';
import { isCancelled } from '@theia/core/lib/common/cancellation';
import { CommandService } from '@theia/core/lib/common/command';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { InputOptions, QuickInputService } from '@theia/core/lib/common/quick-pick-service';
import { VariableRegistry, VariableResolverService } from '@theia/variable-resolver/lib/browser';
import { CommonVariableContribution } from '@theia/variable-resolver/lib/browser/common-variable-contribution';

disableJSDOM();

type TestableContribution = McpFrontendApplicationContribution & {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    handleServerChanges(newServers: any): Promise<void>;
    prevServers: Map<string, MCPServerDescription>;
    blockedUntrustedServers: Set<string>;
};

interface MockFrontendMCPService {
    startServer: sinon.SinonStub;
    stopServer: sinon.SinonStub;
    hasServer: sinon.SinonStub;
    isServerStarted: sinon.SinonStub;
    registerToolsForAllStartedServers: sinon.SinonStub;
    addOrUpdateServer: sinon.SinonStub;
    getStartedServers: sinon.SinonStub;
    getServerNames: sinon.SinonStub;
    getServerDescription: sinon.SinonStub;
    getTools: sinon.SinonStub;
    getPromptTemplateId: sinon.SinonStub;
}

interface MockMCPServerManager {
    callTool: sinon.SinonStub;
    removeServer: sinon.SinonStub;
    addOrUpdateServer: sinon.SinonStub;
    getTools: sinon.SinonStub;
    getServerNames: sinon.SinonStub;
    getServerDescription: sinon.SinonStub;
    startServer: sinon.SinonStub;
    stopServer: sinon.SinonStub;
    getRunningServers: sinon.SinonStub;
    setClient: sinon.SinonStub;
    disconnectClient: sinon.SinonStub;
    readResource: sinon.SinonStub;
    getResources: sinon.SinonStub;
    setWorkspaceRoots: sinon.SinonStub;
}

describe('McpFrontendApplicationContribution', () => {
    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    let contribution: TestableContribution;
    let mockFrontendMCPService: MockFrontendMCPService;
    let mockManager: MockMCPServerManager;
    let aiConfigurationReady: Deferred<void>;

    beforeEach(() => {
        const container = new Container();
        aiConfigurationReady = new Deferred();

        mockFrontendMCPService = {
            startServer: sinon.stub().resolves(),
            stopServer: sinon.stub().resolves(),
            hasServer: sinon.stub().resolves(false),
            isServerStarted: sinon.stub().resolves(false),
            registerToolsForAllStartedServers: sinon.stub().resolves(),
            addOrUpdateServer: sinon.stub().resolves(),
            getStartedServers: sinon.stub().resolves([]),
            getServerNames: sinon.stub().resolves([]),
            getServerDescription: sinon.stub().resolves(undefined),
            getTools: sinon.stub().resolves(undefined),
            getPromptTemplateId: sinon.stub().returns(''),
        };

        mockManager = {
            callTool: sinon.stub().resolves({ content: [] }),
            removeServer: sinon.stub().resolves(),
            addOrUpdateServer: sinon.stub().resolves(),
            getTools: sinon.stub().resolves({ tools: [] }),
            getServerNames: sinon.stub().resolves([]),
            getServerDescription: sinon.stub().resolves(undefined),
            startServer: sinon.stub().resolves(),
            stopServer: sinon.stub().resolves(),
            getRunningServers: sinon.stub().resolves([]),
            setClient: sinon.stub(),
            disconnectClient: sinon.stub(),
            readResource: sinon.stub().resolves({ contents: [] }),
            getResources: sinon.stub().resolves({ resources: [] }),
            setWorkspaceRoots: sinon.stub(),
        };

        const mockPreferenceService = {
            ready: Promise.resolve(),
            get: sinon.stub().returns({ 'test-server': { command: 'node', args: ['server.js'], autostart: false } }),
            inspectInScope: sinon.stub().returns(undefined),
            getConfigUri: sinon.stub().returns(undefined),
            onPreferenceChanged: sinon.stub().returns({ dispose: () => { } }),
        };

        const mockWorkspaceTrustService = {
            getWorkspaceTrust: sinon.stub().resolves(true),
            onDidChangeWorkspaceTrust: sinon.stub().returns({ dispose: () => { } }),
            refreshRestrictedModeIndicator: sinon.stub(),
        };

        const mockWorkspaceService = {
            tryGetRoots: sinon.stub().returns([]),
            onWorkspaceChanged: sinon.stub().returns({ dispose: () => { } }),
        };

        const mockMessageService = {
            warn: sinon.stub().resolves(undefined),
            error: sinon.stub().resolves(undefined),
            info: sinon.stub().resolves(undefined),
        };

        container.bind(McpFrontendApplicationContribution).toSelf().inSingletonScope();
        container.bind(MCPServerConfigurationProvider).to(MCPServerConfigurationProviderImpl).inSingletonScope();
        container.bind(VariableResolverService).toConstantValue({} as VariableResolverService);
        container.bind(PreferenceService).toConstantValue(mockPreferenceService as unknown as PreferenceService);
        container.bind(MCPServerManager).toConstantValue(mockManager as unknown as MCPServerManager);
        container.bind(MCPFrontendService).toConstantValue(mockFrontendMCPService as unknown as MCPFrontendService);
        container.bind(WorkspaceTrustService).toConstantValue(mockWorkspaceTrustService as unknown as WorkspaceTrustService);
        container.bind(WorkspaceService).toConstantValue(mockWorkspaceService as unknown as WorkspaceService);
        container.bind<Pick<AiConfigurationService, 'ready'>>(AiConfigurationService).toConstantValue({ ready: aiConfigurationReady.promise });
        container.bind(ILogger).to(MockLogger).inSingletonScope();
        container.bind(MessageService).toConstantValue(mockMessageService as unknown as MessageService);
        container.bind(MCPOAuthFrontendDelegate).toConstantValue({
            getCallbackUrl: () => Promise.resolve('')
        } as unknown as MCPOAuthFrontendDelegate);
        container.bind(MCPFrontendNotificationService).toConstantValue({
            onDidUpdateMCPServers: () => ({ dispose: () => { } }),
            didUpdateMCPServers: () => { /* not used */ }
        } as unknown as MCPFrontendNotificationService);

        contribution = container.get<McpFrontendApplicationContribution>(McpFrontendApplicationContribution) as TestableContribution;
    });

    afterEach(() => {
        sinon.restore();
    });

    describe('onStart', () => {

        it('reads the configured servers only once the AI configuration is ready, which includes the workspace trust state', async () => {
            contribution.onStart();
            await new Promise(resolve => setTimeout(resolve));
            expect(mockManager.addOrUpdateServer.called).to.be.false;

            aiConfigurationReady.resolve();
            await new Promise(resolve => setTimeout(resolve));
            expect(mockManager.addOrUpdateServer.calledOnce).to.be.true;
            expect(mockManager.addOrUpdateServer.firstCall.args[0].name).to.equal('test-server');
        });
    });

    describe('handleServerChanges', () => {

        it('removes a server via the manager when it is no longer configured', async () => {
            // The OAuth work made `MCPServerManager.removeServer` perform the full lifecycle teardown
            // (stop + credential cleanup), so the contribution no longer calls `stopServer` separately.
            contribution.prevServers = new Map([
                ['test-server', { name: 'test-server', command: 'node', args: ['server.js'], autostart: true }]
            ]);

            await contribution.handleServerChanges({});

            expect(mockManager.removeServer.calledOnce).to.be.true;
            expect(mockManager.removeServer.calledWith('test-server')).to.be.true;
        });

        it('removes each server that is no longer configured via the manager', async () => {
            contribution.prevServers = new Map([
                ['server-a', { name: 'server-a', command: 'node', args: ['a.js'], autostart: false }],
                ['server-b', { name: 'server-b', serverUrl: 'http://example.com', autostart: false }],
                ['server-c', { name: 'server-c', command: 'node', args: ['c.js'], autostart: false }]
            ]);

            // Only server-b remains
            await contribution.handleServerChanges({
                'server-b': { serverUrl: 'http://example.com' }
            });

            expect(mockManager.removeServer.calledWith('server-a')).to.be.true;
            expect(mockManager.removeServer.calledWith('server-c')).to.be.true;
            expect(mockManager.removeServer.calledWith('server-b')).to.be.false;
        });

        it('does not call stopServer or removeServer when no servers are removed', async () => {
            contribution.prevServers = new Map([
                ['existing-server', { name: 'existing-server', command: 'node', autostart: true }]
            ]);

            await contribution.handleServerChanges({
                'existing-server': { command: 'node' }
            });

            expect(mockFrontendMCPService.stopServer.called).to.be.false;
            expect(mockManager.removeServer.called).to.be.false;
        });

        it('calls addOrUpdateServer for new servers', async () => {
            contribution.prevServers = new Map();

            await contribution.handleServerChanges({
                'new-server': { command: 'node', args: ['server.js'] }
            });

            expect(mockManager.addOrUpdateServer.calledOnce).to.be.true;
            const addedServer = mockManager.addOrUpdateServer.firstCall.args[0];
            expect(addedServer.name).to.equal('new-server');
        });

        it('calls addOrUpdateServer for updated servers', async () => {
            contribution.prevServers = new Map([
                ['my-server', { name: 'my-server', command: 'node', args: ['old.js'], autostart: true }]
            ]);

            await contribution.handleServerChanges({
                'my-server': { command: 'node', args: ['new.js'] }
            });

            expect(mockFrontendMCPService.stopServer.called).to.be.false;
            expect(mockManager.removeServer.called).to.be.false;
            expect(mockManager.addOrUpdateServer.calledOnce).to.be.true;
        });

        it('clears blockedUntrustedServers entry when a server is removed', async () => {
            contribution.prevServers = new Map([
                ['blocked-server', { name: 'blocked-server', command: 'node', autostart: true }]
            ]);
            // Simulate the server having been blocked
            contribution.blockedUntrustedServers.add('blocked-server');

            await contribution.handleServerChanges({});

            expect(contribution.blockedUntrustedServers.has('blocked-server')).to.be.false;
        });

        it('updates prevServers after handling changes', async () => {
            contribution.prevServers = new Map([
                ['old-server', { name: 'old-server', command: 'node', autostart: true }]
            ]);

            await contribution.handleServerChanges({
                'new-server': { command: 'python', args: ['serve.py'] }
            });

            expect(contribution.prevServers.has('old-server')).to.be.false;
            expect(contribution.prevServers.has('new-server')).to.be.true;
        });
    });
});

describe('McpFrontendApplicationContribution workspace-trust handlers', () => {
    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    function createContribution(options: {
        runningServers?: string[];
        activeServers?: string[];
        hasStoredOAuthCredentials?: (name: string) => boolean;
        // Post-start status keyed by name; defaults to undefined which the post-start check treats as
        // 'no description' and skips the OAuth-required notification.
        postStartStatus?: Record<string, MCPServerStatus | undefined>;
        prevServers?: MCPServerDescription[];
        blockedServers?: string[];
        onStop?: (name: string) => void;
        onStart?: (name: string) => void;
        // Captures the OAuth sign-in prompts shown via `messageService.showProgress`; the returned value
        // simulates the user's action choice (undefined keeps the toast open, mirroring the real UI).
        onSignInPrompt?: (message: ProgressMessage) => string | undefined;
        // Invoked when a sign-in prompt is dismissed programmatically through its progress handle.
        onSignInPromptCancel?: (message: ProgressMessage) => void;
    }): TestMcpFrontendApplicationContribution {
        const contribution = new TestMcpFrontendApplicationContribution();

        (contribution as unknown as { logger: MockLogger }).logger = new MockLogger();

        const runningServers = [...(options.runningServers ?? [])];
        // Default active set = running set. Tests that exercise in-flight (Starting/Connecting/
        // AuthenticationRequired) behavior pass `activeServers` explicitly.
        const activeServers = [...(options.activeServers ?? options.runningServers ?? [])];
        const prev = new Map<string, MCPServerDescription>();
        for (const desc of options.prevServers ?? []) {
            prev.set(desc.name, desc);
        }
        (contribution as unknown as { frontendMCPService: Partial<MCPFrontendService> }).frontendMCPService = {
            getStartedServers: async () => [...runningServers],
            getActiveServers: async () => [...activeServers],
            stopServer: async (name: string) => {
                options.onStop?.(name);
                const runningIndex = runningServers.indexOf(name);
                if (runningIndex >= 0) {
                    runningServers.splice(runningIndex, 1);
                }
                const activeIndex = activeServers.indexOf(name);
                if (activeIndex >= 0) {
                    activeServers.splice(activeIndex, 1);
                }
            },
            startServer: async (name: string) => {
                options.onStart?.(name);
                runningServers.push(name);
                if (!activeServers.includes(name)) {
                    activeServers.push(name);
                }
            },
            startServerInteractive: async () => true,
            hasStoredOAuthCredentials: async name => options.hasStoredOAuthCredentials?.(name) ?? false,
            // Returns the prev description merged with the test-configured post-start status so the
            // contribution's AuthenticationRequired check can fire when configured.
            getServerDescription: async name => {
                const baseDescription = prev.get(name);
                if (!baseDescription) {
                    return undefined;
                }
                return { ...baseDescription, status: options.postStartStatus?.[name] };
            }
        };
        (contribution as unknown as { serverConfigurationProvider: Partial<MCPServerConfigurationProvider> }).serverConfigurationProvider = { getServers: () => new Map() };
        (contribution as unknown as { workspaceTrustService: Partial<WorkspaceTrustService> }).workspaceTrustService = {
            refreshRestrictedModeIndicator: () => { /* tracked via override */ }
        };
        (contribution as unknown as { messageService: MessageService }).messageService = {
            warn: () => Promise.resolve(undefined),
            // Sign-in prompts are shown via `showProgress` so the contribution can dismiss them once the
            // start attempt concludes. The fake result only settles when the simulated user picks an
            // action, mirroring the real toast which stays open until clicked or cancelled.
            showProgress: async (message: ProgressMessage) => {
                const action = options.onSignInPrompt?.(message);
                return {
                    id: 'test-progress',
                    report: () => { /* not used */ },
                    cancel: () => options.onSignInPromptCancel?.(message),
                    result: action !== undefined ? Promise.resolve(action) : new Promise<string | undefined>(() => { /* stays pending */ })
                };
            }
        } as unknown as MessageService;
        contribution.setPrevServers(prev);
        contribution.setBlockedServers(options.blockedServers ?? []);
        return contribution;
    }

    describe('stopAllServers', () => {
        it('stops only currently running servers and tracks autostart servers as blocked', async () => {
            const stopped: string[] = [];
            const contribution = createContribution({
                runningServers: ['running-autostart', 'running-manual'],
                prevServers: [
                    { name: 'running-autostart', command: 'node', autostart: true },
                    { name: 'running-manual', command: 'node', autostart: false },
                    // A manually-started, non-running, non-autostart server stays stopped on re-trust by design.
                    { name: 'idle', command: 'node', autostart: false }
                ],
                onStop: name => stopped.push(name)
            });

            await contribution.testStopAllServers();

            expect(stopped).to.have.members(['running-autostart', 'running-manual']);
            // Only the running autostart server is queued for restart on re-trust.
            expect(contribution.getBlockedServers()).to.deep.equal(['running-autostart']);
            expect(contribution.refreshCalls).to.equal(1);
        });

        it('does nothing when no servers are running', async () => {
            const stopped: string[] = [];
            const contribution = createContribution({
                runningServers: [],
                prevServers: [
                    { name: 'idle-autostart', command: 'node', autostart: true }
                ],
                onStop: name => stopped.push(name)
            });

            await contribution.testStopAllServers();

            expect(stopped).to.deep.equal([]);
            expect(contribution.getBlockedServers()).to.deep.equal([]);
        });

        it('interrupts in-flight (Starting / Connecting / AuthenticationRequired) servers when trust is lost', async () => {
            // A server whose lifecycle is between Starting and Connected at the moment trust is lost must
            // be stopped: otherwise the SDK can finish authorization in the now-untrusted workspace and
            // transition the server into Connected, contradicting the upfront trust gate in
            // `startServerInteractive`. `MCPServerManagerImpl.stopServer` cancels OAuth state before
            // awaiting `server.stop()`, so this also rejects a pending `waitForCallback`.
            const stopped: string[] = [];
            const contribution = createContribution({
                runningServers: ['running-autostart'],
                activeServers: ['running-autostart', 'oauth-in-flight', 'local-starting'],
                prevServers: [
                    { name: 'running-autostart', command: 'node', autostart: true },
                    { name: 'oauth-in-flight', serverUrl: 'https://mcp.example.com/mcp', autostart: true, oauth: {} },
                    { name: 'local-starting', command: 'node', autostart: false }
                ],
                onStop: name => stopped.push(name)
            });

            await contribution.testStopAllServers();

            // All three active servers are stopped, regardless of whether they had reached Running.
            expect(stopped).to.have.members(['running-autostart', 'oauth-in-flight', 'local-starting']);
            // Only autostart servers are queued for restart on re-trust; the in-flight OAuth server is included
            // because its description has autostart=true. local-starting is a manual start and stays stopped.
            expect(contribution.getBlockedServers()).to.have.members(['running-autostart', 'oauth-in-flight']);
        });
    });

    describe('enqueueServerChanges', () => {
        it('surfaces preference-change failures via the message service and keeps the queue healthy', async () => {
            // Without messageService.warn, a failed preference apply only writes to the log and the
            // user has no UI signal that their edit did not land. The queue must also stay healthy so a
            // subsequent successful edit applies; pinning both invariants here.
            const contribution = new TestMcpFrontendApplicationContribution();

            (contribution as unknown as { logger: MockLogger }).logger = new MockLogger();

            (contribution as unknown as { serverConfigurationProvider: Partial<MCPServerConfigurationProvider> }).serverConfigurationProvider = {
                getServers: () => new Map()
            };
            const warnings: string[] = [];
            (contribution as unknown as { messageService: Partial<MessageService> }).messageService = {
                warn: async (message: string) => { warnings.push(message); return undefined; }
            };
            let addCallCount = 0;
            (contribution as unknown as { manager: Partial<MCPServerManager> }).manager = {
                addOrUpdateServer: async () => {
                    addCallCount++;
                    if (addCallCount === 1) {
                        throw new Error('first apply fails');
                    }
                },
                removeServer: async () => { /* not used */ }
            };
            (contribution as unknown as { frontendMCPService: Partial<MCPFrontendService> }).frontendMCPService = {
                getStartedServers: async () => []
            };
            (contribution as unknown as { workspaceTrustService: Partial<WorkspaceTrustService> }).workspaceTrustService = {
                getWorkspaceTrust: async () => true,
                refreshRestrictedModeIndicator: () => { /* tracked elsewhere */ }
            };

            await contribution.testEnqueueServerChanges({ asana: { command: 'node' } });

            expect(warnings).to.have.length(1);
            expect(warnings[0]).to.contain('first apply fails');

            // Queue still healthy: a second enqueue applies (addCallCount increments to 2 without throwing).
            await contribution.testEnqueueServerChanges({ asana: { command: 'node' } });
            expect(addCallCount).to.equal(2);
        });
    });

    describe('startPreviouslyBlockedServers', () => {
        it('is a no-op when nothing is blocked', async () => {
            const started: string[] = [];
            const contribution = createContribution({ onStart: name => started.push(name) });

            await contribution.testStartPreviouslyBlockedServers();

            expect(started).to.deep.equal([]);
            // Status bar refresh is skipped on the early-return path because nothing changed.
            expect(contribution.refreshCalls).to.equal(0);
        });

        it('restarts blocked autostart servers and clears the blocked set', async () => {
            const started: string[] = [];
            const contribution = createContribution({
                prevServers: [
                    { name: 'autostart-server', command: 'node', autostart: true }
                ],
                blockedServers: ['autostart-server'],
                onStart: name => started.push(name)
            });

            await contribution.testStartPreviouslyBlockedServers();

            expect(started).to.deep.equal(['autostart-server']);
            expect(contribution.getBlockedServers()).to.deep.equal([]);
            expect(contribution.refreshCalls).to.equal(1);
        });

        it('does not restart blocked servers whose autostart was disabled in the meantime', async () => {
            const started: string[] = [];
            const contribution = createContribution({
                prevServers: [
                    { name: 'changed-autostart', command: 'node', autostart: false }
                ],
                blockedServers: ['changed-autostart'],
                onStart: name => started.push(name)
            });

            await contribution.testStartPreviouslyBlockedServers();

            expect(started).to.deep.equal([]);
            // The blocked set is still cleared so the indicator refreshes correctly.
            expect(contribution.getBlockedServers()).to.deep.equal([]);
        });

        it('skips the silent start AND prompts the user to sign in when an OAuth-enabled server has no stored credentials', async () => {
            // Without stored credentials the silent start would just hit `redirectToAuthorization` and be
            // rejected by the non-interactive provider. The contribution skips the round-trip and prompts
            // the user directly via a dismissable notification with a Sign In action.
            const started: string[] = [];
            const prompts: ProgressMessage[] = [];
            const contribution = createContribution({
                prevServers: [
                    { name: 'oauth-server', serverUrl: 'https://mcp.example.com/mcp', autostart: true, oauth: {} }
                ],
                blockedServers: ['oauth-server'],
                hasStoredOAuthCredentials: () => false,
                onStart: name => started.push(name),
                onSignInPrompt: message => {
                    prompts.push(message);
                    return undefined;
                }
            });

            await contribution.testStartPreviouslyBlockedServers();

            expect(started).to.deep.equal([]);
            expect(contribution.getBlockedServers()).to.deep.equal([]);
            expect(prompts).to.have.length(1);
            expect(prompts[0].text).to.contain('oauth-server');
            expect(prompts[0].actions).to.have.length(1);
            expect(prompts[0].actions?.[0]?.toLowerCase()).to.contain('sign in');
            // The user must be able to dismiss the prompt manually; progress notifications have no close button.
            expect(prompts[0].options?.cancelable).to.be.true;
        });

        it('dismisses the sign-in prompt once the server start attempt has concluded', async () => {
            // The prompt is moot once the user signed in through another affordance (e.g. the Connect
            // button in the MCP configuration view) or the start failed; a server update must clear it.
            const prompts: ProgressMessage[] = [];
            const cancelled: ProgressMessage[] = [];
            const contribution = createContribution({
                prevServers: [
                    { name: 'oauth-server', serverUrl: 'https://mcp.example.com/mcp', autostart: true, oauth: {} }
                ],
                blockedServers: ['oauth-server'],
                hasStoredOAuthCredentials: () => false,
                postStartStatus: { 'oauth-server': MCPServerStatus.Connected },
                onSignInPrompt: message => {
                    prompts.push(message);
                    return undefined;
                },
                onSignInPromptCancel: message => cancelled.push(message)
            });

            await contribution.testStartPreviouslyBlockedServers();
            // Let the fire-and-forget prompt chain register the progress handle.
            await Promise.resolve();
            await Promise.resolve();
            expect(prompts).to.have.length(1);
            expect(cancelled).to.deep.equal([]);

            // Simulates the server-update notification arriving once the server reached Connected.
            await contribution.testDismissSettledSignInPrompts();

            expect(cancelled).to.have.length(1);
            expect(cancelled[0].text).to.contain('oauth-server');
        });

        it('keeps the sign-in prompt while the server still requires authentication', async () => {
            const cancelled: ProgressMessage[] = [];
            const contribution = createContribution({
                prevServers: [
                    { name: 'oauth-server', serverUrl: 'https://mcp.example.com/mcp', autostart: true, oauth: {} }
                ],
                blockedServers: ['oauth-server'],
                hasStoredOAuthCredentials: () => false,
                postStartStatus: { 'oauth-server': MCPServerStatus.AuthenticationRequired },
                onSignInPrompt: () => undefined,
                onSignInPromptCancel: message => cancelled.push(message)
            });

            await contribution.testStartPreviouslyBlockedServers();
            await Promise.resolve();
            await Promise.resolve();

            await contribution.testDismissSettledSignInPrompts();

            expect(cancelled).to.deep.equal([]);
        });

        it('attempts the silent start when an OAuth-enabled server has stored credentials', async () => {
            const started: string[] = [];
            const contribution = createContribution({
                prevServers: [
                    { name: 'oauth-server', serverUrl: 'https://mcp.example.com/mcp', autostart: true, oauth: {} }
                ],
                blockedServers: ['oauth-server'],
                hasStoredOAuthCredentials: name => name === 'oauth-server',
                // Post-start status reaches Connected (refresh succeeded). No notification.
                postStartStatus: { 'oauth-server': MCPServerStatus.Connected },
                onStart: name => started.push(name)
            });

            await contribution.testStartPreviouslyBlockedServers();

            expect(started).to.deep.equal(['oauth-server']);
        });

        it('prompts the user to sign in when the silent start lands in AuthenticationRequired (refresh failed)', async () => {
            // Stored credentials existed but refresh failed; the silent attempt routes through the
            // non-interactive provider which rejects authorization, leaving the server in
            // AuthenticationRequired. The contribution detects this and prompts the user.
            const started: string[] = [];
            const prompts: ProgressMessage[] = [];
            const contribution = createContribution({
                prevServers: [
                    { name: 'oauth-server', serverUrl: 'https://mcp.example.com/mcp', autostart: true, oauth: {} }
                ],
                blockedServers: ['oauth-server'],
                hasStoredOAuthCredentials: name => name === 'oauth-server',
                postStartStatus: { 'oauth-server': MCPServerStatus.AuthenticationRequired },
                onStart: name => started.push(name),
                onSignInPrompt: message => { prompts.push(message); return undefined; }
            });

            await contribution.testStartPreviouslyBlockedServers();

            // Silent start was attempted (credentials present), then prompted because it failed.
            expect(started).to.deep.equal(['oauth-server']);
            expect(prompts).to.have.length(1);
            expect(prompts[0].text).to.contain('oauth-server');
        });
    });
});

describe('McpFrontendApplicationContribution convertToMap', () => {

    // `convertToMap` is a pure projection of the preference value, so no injected collaborators are needed.
    let contribution: TestMcpFrontendApplicationContribution;

    beforeEach(() => {
        contribution = new TestMcpFrontendApplicationContribution();
    });

    it('carries cwd, pluginRoot and pluginData through to the local server description', () => {
        const result = contribution.testConvertToMap({
            validator: {
                command: './bin/validator',
                args: ['--data', '/home/alex/.agents/plugins/data/devtools/validator'],
                cwd: '/home/alex/.agents/plugins/devtools',
                pluginRoot: '/home/alex/.agents/plugins/devtools',
                pluginData: '/home/alex/.agents/plugins/data/devtools'
            }
        });

        expect(result.get('validator')).to.deep.equal({
            name: 'validator',
            command: './bin/validator',
            args: ['--data', '/home/alex/.agents/plugins/data/devtools/validator'],
            cwd: '/home/alex/.agents/plugins/devtools',
            pluginRoot: '/home/alex/.agents/plugins/devtools',
            pluginData: '/home/alex/.agents/plugins/data/devtools',
            autostart: true
        });
    });

    it('omits cwd, pluginRoot and pluginData when the preference entry does not set them', () => {
        const result = contribution.testConvertToMap({ plain: { command: 'npx' } });

        expect(result.get('plain')).to.deep.equal({ name: 'plain', command: 'npx', autostart: true });
    });

    it('carries a registryMetadata block that identifies an Agent Plugin instead of a registry server', () => {
        const result = contribution.testConvertToMap({
            'plugin-server': {
                command: 'npx',
                registryMetadata: { pluginId: 'io.github.acme/devtools', version: '1.0.0' }
            }
        });

        expect(result.get('plugin-server')?.registryMetadata).to.deep.equal({ pluginId: 'io.github.acme/devtools', version: '1.0.0' });
    });
});

describe('McpFrontendApplicationContribution with mcp.json', () => {
    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    const FOLDER = 'file:///workspace';
    const FILE = `${FOLDER}/.vscode/mcp.json`;
    const OTHER_FOLDER = 'file:///other';
    const USER_FILE = 'user-storage:/user/mcp.json';

    /** Holds the preference and the content of the files as the preference providers report them: without the folder files while the workspace is untrusted. */
    class TestPreferences {
        protected readonly onPreferenceChangedEmitter = new Emitter<PreferenceChange>();
        readonly onPreferenceChanged = this.onPreferenceChangedEmitter.event;
        readonly set = sinon.stub().rejects(new Error('must not write'));
        readonly updateValue = this.set;

        /** @param folderFiles the content of the file by workspace folder */
        constructor(protected preferenceServers: object, protected readonly folderFiles: Map<string, unknown>, protected userFile: unknown) { }

        get(name: string, options: unknown): unknown {
            return name === MCP_SERVERS_PREF ? this.preferenceServers : options;
        }
        inspectInScope(name: string, scope: PreferenceScope, resource?: string): unknown {
            if (name !== MCP_JSON_SECTION) {
                return undefined;
            }
            if (scope === PreferenceScope.User) {
                return this.userFile;
            }
            return scope === PreferenceScope.Folder && resource ? this.folderFiles.get(this.findFolder(resource) ?? '') : undefined;
        }
        getConfigUri(scope: PreferenceScope, resource?: string): URI | undefined {
            if (scope === PreferenceScope.User) {
                return new URI(USER_FILE);
            }
            const folder = resource && this.findFolder(resource);
            return folder ? new URI(`${folder}/.vscode/mcp.json`) : undefined;
        }
        /** Like the preference providers, falls back to the innermost enclosing folder. */
        protected findFolder(resource: string): string | undefined {
            return Array.from(this.folderFiles.keys())
                .filter(folder => new URI(folder).isEqualOrParent(new URI(resource)))
                .sort((left, right) => right.length - left.length)[0];
        }
        changePreference(servers: object): void {
            this.preferenceServers = servers;
            this.fire(MCP_SERVERS_PREF);
        }
        changeFile(content: unknown, folder: string = FOLDER): void {
            this.folderFiles.set(folder, content);
            this.fire(MCP_JSON_SECTION);
        }
        changeUserFile(content: unknown): void {
            this.userFile = content;
            this.fire(MCP_JSON_SECTION);
        }
        protected fire(preferenceName: string): void {
            this.onPreferenceChangedEmitter.fire({ preferenceName } as PreferenceChange);
        }
    }

    interface Setup {
        preferences: TestPreferences;
        provider: MCPServerConfigurationProvider;
        /** The servers that the manager knows, by name and without their `resolve` hook. */
        servers: Map<string, MCPServerDescription>;
        /** The names of the servers that were added or updated. */
        updated: string[];
        /** Calls the `resolve` hook of a server, as the manager does at every start. */
        resolve(name: string): Promise<MCPServerDescription | undefined>;
        started: string[];
        /** The names of the servers that were removed from the manager, which stops them. */
        removed: string[];
        warnings: string[];
        changeFolders(folders: string[]): void;
    }

    const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve));

    interface SetupOptions {
        preference?: object;
        userFile?: unknown;
        /** The content of the file in {@link FOLDER}. */
        file?: unknown;
        /** The content of the files by workspace folder, instead of `file`. */
        files?: Record<string, unknown>;
        /** The workspace folders, by default those of `files`. */
        folders?: string[];
        /** Whether the workspace is trusted, by default `true`. */
        trusted?: boolean;
        onStart?: (name: string) => Promise<void>;
        /** Answers a prompt, `undefined` cancels it. */
        answer?: (prompt: InputOptions) => string | undefined;
    }

    /** Provides the variables of the running application, except that `workspaceFolder` only knows the context it is resolved for. */
    function createVariableResolver(preferences: TestPreferences, answer: SetupOptions['answer']): VariableResolverService {
        const container = new Container();
        container.bind(ILogger).toConstantValue(new MockLogger());
        container.bind(PreferenceService).toConstantValue(preferences as unknown as PreferenceService);
        container.bind<Partial<EnvVariablesServer>>(EnvVariablesServer).toConstantValue({
            getValue: async name => name === 'TOKEN' ? { name, value: 'token-from-env' } : undefined
        });
        container.bind(CommandService).toConstantValue({} as CommandService);
        container.bind<Partial<ResourceContextKey>>(ResourceContextKey).toConstantValue({ get: () => undefined });
        container.bind<Partial<QuickInputService>>(QuickInputService).toConstantValue({ input: async options => answer?.(options ?? {}) });
        container.bind(ApplicationServer).toConstantValue({} as ApplicationServer);
        container.bind(VariableRegistry).toSelf().inSingletonScope();
        container.bind(CommonVariableContribution).toSelf();
        container.bind(VariableResolverService).toSelf();
        const variables = container.get(VariableRegistry);
        container.get(CommonVariableContribution).registerVariables(variables);
        variables.registerVariable({ name: 'workspaceFolder', resolve: context => context?.path.toString() });
        return container.get(VariableResolverService);
    }

    async function start(options: SetupOptions): Promise<Setup> {
        const files = options.files ?? { [FOLDER]: options.file };
        let folders = options.folders ?? Object.keys(files);
        const onWorkspaceChangedEmitter = new Emitter<void>();
        const preferences = new TestPreferences(options.preference ?? {}, new Map(Object.entries(files)), options.userFile);
        const servers = new Map<string, MCPServerDescription>();
        const resolveHooks = new Map<string, MCPServerDescription['resolve']>();
        const updated: string[] = [];
        const started: string[] = [];
        const removed: string[] = [];
        const warnings: string[] = [];
        const logger = new MockLogger();
        logger.warn = async message => { warnings.push(String(message)); };

        const container = new Container();
        container.bind(McpFrontendApplicationContribution).toSelf().inSingletonScope();
        container.bind(MCPServerConfigurationProvider).to(MCPServerConfigurationProviderImpl).inSingletonScope();
        container.bind(PreferenceService).toConstantValue(preferences as unknown as PreferenceService);
        container.bind(ILogger).toConstantValue(logger);
        container.bind(VariableResolverService).toConstantValue(createVariableResolver(preferences, options.answer));
        container.bind<Partial<MCPServerManager>>(MCPServerManager).toConstantValue({
            addOrUpdateServer: async ({ resolve, ...description }) => {
                servers.set(description.name, description as MCPServerDescription);
                resolveHooks.set(description.name, resolve);
                updated.push(description.name);
            },
            removeServer: async name => { servers.delete(name); removed.push(name); },
            setWorkspaceRoots: () => { }
        });
        container.bind<Partial<MCPFrontendService>>(MCPFrontendService).toConstantValue({
            getStartedServers: async () => [...started],
            startServer: async name => {
                started.push(name);
                await options.onStart?.(name);
            }
        });
        container.bind(WorkspaceTrustService).toConstantValue({
            getWorkspaceTrust: async () => options.trusted ?? true,
            onDidChangeWorkspaceTrust: () => ({ dispose: () => { } }),
            refreshRestrictedModeIndicator: () => { }
        } as unknown as WorkspaceTrustService);
        container.bind(WorkspaceService).toConstantValue({
            tryGetRoots: () => folders.map(folder => ({ resource: new URI(folder) })),
            onWorkspaceChanged: onWorkspaceChangedEmitter.event
        } as unknown as WorkspaceService);
        container.bind<Pick<AiConfigurationService, 'ready'>>(AiConfigurationService).toConstantValue({ ready: Promise.resolve() });
        container.bind(MessageService).toConstantValue({ warn: async () => undefined } as unknown as MessageService);
        container.bind(MCPOAuthFrontendDelegate).toConstantValue({ getCallbackUrl: async () => '' } as unknown as MCPOAuthFrontendDelegate);
        container.bind(MCPFrontendNotificationService).toConstantValue({
            onDidUpdateMCPServers: () => ({ dispose: () => { } }),
            didUpdateMCPServers: () => { }
        });

        container.get(McpFrontendApplicationContribution).onStart();
        await settle();
        return {
            preferences, provider: container.get(MCPServerConfigurationProvider), servers, started, removed, warnings, updated,
            resolve: async name => resolveHooks.get(name)?.(servers.get(name)!),
            changeFolders: newFolders => {
                folders = newFolders;
                onWorkspaceChangedEmitter.fire();
            }
        };
    }

    it('maps local and remote servers', async () => {
        const { servers, warnings } = await start({
            file: {
                servers: {
                    local: { type: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: 'abc', PORT: 3000 }, cwd: '/tmp' },
                    http: { type: 'http', url: 'https://example.com/mcp', headers: { 'X-Key': 'abc' } },
                    sse: { type: 'sse', url: 'https://example.com/sse' },
                    'local-without-type': { command: 'npx' },
                    'remote-without-type': { url: 'https://example.com/mcp' }
                }
            }
        });

        expect(Array.from(servers.values())).to.deep.equal([
            { name: 'local', command: 'node', args: ['server.js'], env: { TOKEN: 'abc', PORT: '3000' }, cwd: '/tmp', autostart: false },
            { name: 'http', serverUrl: 'https://example.com/mcp', headers: { 'X-Key': 'abc' }, autostart: false },
            { name: 'sse', serverUrl: 'https://example.com/sse', autostart: false },
            { name: 'local-without-type', command: 'npx', autostart: false },
            { name: 'remote-without-type', serverUrl: 'https://example.com/mcp', autostart: false }
        ]);
        expect(warnings).to.deep.equal([]);
    });

    it('replaces a preference server of the same name as a whole', async () => {
        const { servers } = await start({
            preference: {
                shared: { command: 'old', args: ['--old'], env: { OLD: '1' }, deferLoading: true },
                other: { command: 'other' }
            },
            file: { servers: { shared: { command: 'new' } } }
        });

        expect(servers.get('shared')).to.deep.equal({ name: 'shared', command: 'new', autostart: false });
        expect(servers.get('other')).to.deep.equal({ name: 'other', command: 'other', autostart: true });
    });

    it('reports the origin of each server', async () => {
        const { provider } = await start({
            preference: { fromPreference: { command: 'node' } },
            file: { servers: { fromFile: { command: 'node' } } }
        });

        expect(provider.getServers().get('fromPreference')?.origin).to.deep.equal({ kind: 'preference' });
        const origin = provider.getServers().get('fromFile')?.origin;
        expect(origin?.kind === 'file' && [origin.uri.toString(), origin.workspaceFolder?.toString()]).to.deep.equal([FILE, FOLDER]);
    });

    it('autostarts a server from the file only if it sets autostart', async () => {
        const { started } = await start({
            preference: { preference: { command: 'node' } },
            file: { servers: { manual: { command: 'node' }, automatic: { command: 'node', autostart: true } } }
        });

        expect(started).to.deep.equal(['preference', 'automatic']);
    });

    const invalidEntries: Record<string, unknown> = {
        'is not an object': 'node',
        'has neither a command nor a url': { args: ['server.js'] },
        'has an unknown type': { type: 'pipe', command: 'node' },
        'has a type that needs a command': { type: 'stdio', url: 'https://example.com' },
        'has a type that needs a url': { type: 'http', command: 'node' },
        'has a command that is not a string': { command: 1 },
        'has args that are not strings': { command: 'node', args: [1] },
        'has env that is not an object': { command: 'node', env: ['A=B'] },
        'has a cwd that is not a string': { command: 'node', cwd: 1 },
        'has headers that are not strings': { url: 'https://example.com', headers: { 'X-Key': 1 } },
        'has an autostart that is not a boolean': { command: 'node', autostart: 'yes' }
    };
    for (const [problem, entry] of Object.entries(invalidEntries)) {
        it(`skips an entry that ${problem} with a warning and keeps the others`, async () => {
            const { servers, warnings } = await start({ file: { servers: { broken: entry, valid: { command: 'node' } } } });

            expect(Array.from(servers.keys())).to.deep.equal(['valid']);
            expect(warnings).to.have.length(1);
            expect(warnings[0]).to.contain('"broken"').and.to.contain(FILE);
        });
    }

    it('keeps the preference server when the entry of the same name is invalid', async () => {
        const { servers } = await start({ preference: { shared: { command: 'old' } }, file: { servers: { shared: {} } } });

        expect(servers.get('shared')).to.deep.include({ command: 'old' });
    });

    it('ignores a file without a servers object', async () => {
        for (const file of [{}, { servers: ['node'] }, { mcpServers: { a: { command: 'node' } } }]) {
            const { servers } = await start({ file });
            expect(servers.size).to.equal(0);
        }
    });

    it('ignores unsupported fields with a warning that does not contain their values', async () => {
        const { servers, warnings } = await start({
            file: {
                servers: {
                    local: { command: 'node', envFile: 'secret.env', headers: { 'X-Key': 'secret' } },
                    remote: { url: 'https://example.com', oauth: { clientId: 'secret' } }
                }
            }
        });

        expect(servers.get('local')).to.deep.equal({ name: 'local', command: 'node', autostart: false });
        expect(servers.get('remote')).to.deep.equal({ name: 'remote', serverUrl: 'https://example.com', autostart: false });
        expect(warnings).to.have.length(2);
        expect(warnings[0]).to.contain('"envFile", "headers"');
        expect(warnings[1]).to.contain('"oauth"');
        expect(warnings.join()).to.not.contain('secret');
    });

    it('adds, updates and removes servers when the file changes', async () => {
        const { preferences, servers } = await start({ file: { servers: { first: { command: 'a' } } } });

        preferences.changeFile({ servers: { first: { command: 'b' }, second: { command: 'c' } } });
        await settle();
        expect(servers.get('first')).to.deep.include({ command: 'b' });
        expect(servers.get('second')).to.deep.include({ command: 'c' });

        preferences.changeFile({ servers: { second: { command: 'c' } } });
        await settle();
        expect(Array.from(servers.keys())).to.deep.equal(['second']);

        preferences.changeFile(undefined);
        await settle();
        expect(servers.size).to.equal(0);
        expect(preferences.set.called).to.be.false;
    });

    it('brings back the preference server when the entry of the same name is removed', async () => {
        const { preferences, servers } = await start({
            preference: { shared: { command: 'old', args: ['--old'] } },
            file: { servers: { shared: { command: 'new' } } }
        });

        preferences.changeFile({ servers: {} });
        await settle();

        expect(servers.get('shared')).to.deep.equal({ name: 'shared', command: 'old', args: ['--old'], autostart: true });
    });

    it('keeps the server from the file when the preference changes', async () => {
        const { preferences, servers } = await start({ file: { servers: { shared: { command: 'new' } } } });

        preferences.changePreference({ shared: { command: 'old' }, added: { command: 'added' } });
        await settle();

        expect(servers.get('shared')).to.deep.include({ command: 'new' });
        expect(servers.get('added')).to.deep.include({ command: 'added' });
    });

    it('applies the file once its content becomes available, as when the workspace is trusted', async () => {
        const { preferences, servers, started } = await start({ file: undefined });
        expect(servers.size).to.equal(0);

        preferences.changeFile({ servers: { manual: { command: 'node' }, automatic: { command: 'node', autostart: true } } });
        await settle();

        expect(Array.from(servers.keys())).to.deep.equal(['manual', 'automatic']);
        expect(started).to.deep.equal(['automatic']);
    });

    it('applies a change that arrives while servers are still autostarting', async () => {
        const starting = new Deferred<void>();
        const { preferences, servers } = await start({
            preference: { slow: { command: 'node' } },
            onStart: () => starting.promise
        });

        preferences.changeFile({ servers: { late: { command: 'node' } } });
        starting.resolve();
        await settle();

        expect(servers.has('late')).to.be.true;
    });

    function describeOrigin(provider: MCPServerConfigurationProvider, name: string): (string | undefined)[] | undefined {
        const origin = provider.getServers().get(name)?.origin;
        return origin?.kind === 'file' ? [origin.uri.toString(), origin.workspaceFolder?.toString()] : undefined;
    }

    it('provides the servers of the user-level file with and without a workspace', async () => {
        const userFile = { servers: { user: { command: 'node' }, automatic: { command: 'node', autostart: true } } };
        for (const files of [{}, { [FOLDER]: undefined }]) {
            const { provider, servers, started } = await start({ userFile, files });

            expect(servers.get('user')).to.deep.equal({ name: 'user', command: 'node', autostart: false });
            expect(describeOrigin(provider, 'user')).to.deep.equal([USER_FILE, undefined]);
            expect(started).to.deep.equal(['automatic']);
        }
    });

    it('provides the servers of the user-level file in an untrusted workspace, but does not autostart them', async () => {
        const { servers, started } = await start({
            userFile: { servers: { manual: { command: 'node' }, automatic: { command: 'node', autostart: true } } },
            trusted: false
        });

        expect(Array.from(servers.keys())).to.deep.equal(['manual', 'automatic']);
        expect(started).to.deep.equal([]);
    });

    it('provides the servers of all workspace folders with their folder as origin', async () => {
        const { provider, warnings } = await start({
            files: { [FOLDER]: { servers: { first: { command: 'a' } } }, [OTHER_FOLDER]: { servers: { second: { command: 'b' } } } }
        });

        expect(describeOrigin(provider, 'first')).to.deep.equal([FILE, FOLDER]);
        expect(describeOrigin(provider, 'second')).to.deep.equal([`${OTHER_FOLDER}/.vscode/mcp.json`, OTHER_FOLDER]);
        expect(warnings).to.deep.equal([]);
    });

    it('prefers the folder file over the user-level file over the preference, without mixing fields', async () => {
        const { servers, warnings } = await start({
            preference: { all: { command: 'preference', deferLoading: true }, both: { command: 'preference', deferLoading: true } },
            userFile: { servers: { all: { command: 'user', args: ['--user'], env: { USER: '1' } }, both: { command: 'user', args: ['--user'] } } },
            file: { servers: { all: { command: 'folder', cwd: '/folder' } } }
        });

        expect(servers.get('all')).to.deep.equal({ name: 'all', command: 'folder', cwd: '/folder', autostart: false });
        expect(servers.get('both')).to.deep.equal({ name: 'both', command: 'user', args: ['--user'], autostart: false });
        expect(warnings).to.deep.equal([]);
    });

    it('uses the first folder that defines a name and logs one warning', async () => {
        const { provider, servers, warnings } = await start({
            files: {
                [FOLDER]: { servers: { shared: { command: 'first' } } },
                [OTHER_FOLDER]: { servers: { shared: { command: 'second', args: ['--second'] } } }
            }
        });
        provider.getServers();

        expect(servers.get('shared')).to.deep.equal({ name: 'shared', command: 'first', autostart: false });
        expect(warnings).to.have.length(1);
        expect(warnings[0]).to.contain('"shared"').and.to.contain(`Using the definition of ${FOLDER}, ignoring the one of ${OTHER_FOLDER}`);
    });

    it('activates the next definition when the winning one is removed', async () => {
        const { preferences, servers, removed } = await start({
            preference: { shared: { command: 'preference' } },
            userFile: { servers: { shared: { command: 'user' } } },
            files: { [FOLDER]: { servers: { shared: { command: 'first' } } }, [OTHER_FOLDER]: { servers: { shared: { command: 'second' } } } }
        });
        const commands: unknown[] = [];
        for (const remove of [
            () => preferences.changeFile({ servers: {} }),
            () => preferences.changeFile(undefined, OTHER_FOLDER),
            () => preferences.changeUserFile(undefined)
        ]) {
            remove();
            await settle();
            const shared = servers.get('shared');
            commands.push(shared && 'command' in shared && shared.command);
        }

        expect(commands).to.deep.equal(['second', 'user', 'preference']);
        expect(removed).to.deep.equal([]);
    });

    it('updates the servers when workspace folders are added and removed', async () => {
        const { servers, changeFolders } = await start({
            files: { [FOLDER]: { servers: { first: { command: 'a' } } }, [OTHER_FOLDER]: { servers: { second: { command: 'b' } } } },
            folders: [FOLDER]
        });
        expect(Array.from(servers.keys())).to.deep.equal(['first']);

        changeFolders([FOLDER, OTHER_FOLDER]);
        await settle();
        expect(Array.from(servers.keys())).to.have.members(['first', 'second']);

        changeFolders([OTHER_FOLDER]);
        await settle();
        expect(Array.from(servers.keys())).to.deep.equal(['second']);
    });

    it('does not attribute the file of an enclosing folder to a nested folder whose own files are not read yet', async () => {
        const { provider, warnings } = await start({
            files: { [FOLDER]: { servers: { outer: { command: 'node' } } } },
            folders: [`${FOLDER}/nested`, FOLDER]
        });

        expect(describeOrigin(provider, 'outer')).to.deep.equal([FILE, FOLDER]);
        expect(warnings).to.deep.equal([]);
    });

    it('keeps a server whose definition is only reported as removed temporarily, as when a second folder is added', async () => {
        const file = { servers: { first: { command: 'node' } } };
        const { preferences, servers, removed } = await start({ file });

        preferences.changeFile(undefined);
        preferences.changeFile(file);
        await settle();

        expect(servers.has('first')).to.be.true;
        expect(removed).to.deep.equal([]);
    });

    describe('variables', () => {
        const input = (id: string, description: string = id): object => ({ id, type: 'promptString', description });

        /** Answers every prompt with its description and records it. */
        function recordPrompts(): { prompts: string[], answer: (prompt: InputOptions) => string } {
            const prompts: string[] = [];
            return { prompts, answer: ({ prompt = '' }) => `answer ${prompts.push(prompt)} to ${prompt}` };
        }

        async function errorOf(promise: Promise<unknown>): Promise<Error | undefined> {
            return promise.then(() => undefined, error => error);
        }

        it('are resolved in all values of local and remote servers, but not in the description that is stored', async () => {
            const local = {
                command: '${workspaceFolder}/run', args: ['--root', '${workspaceFolder}'], env: { TOKEN: '${env:TOKEN}' }, cwd: '${workspaceFolder}/sub'
            };
            const { servers, resolve } = await start({
                file: {
                    servers: { local, remote: { url: 'https://example.com/${env:TOKEN}', headers: { Authorization: 'Bearer ${input:key}' } } },
                    inputs: [input('key')]
                },
                answer: () => 'secret'
            });

            expect(await resolve('local')).to.deep.equal({
                name: 'local', command: '/workspace/run', args: ['--root', '/workspace'], env: { TOKEN: 'token-from-env' }, cwd: '/workspace/sub', autostart: false
            });
            expect(await resolve('remote')).to.deep.equal({
                name: 'remote', serverUrl: 'https://example.com/token-from-env', headers: { Authorization: 'Bearer secret' }, autostart: false
            });
            expect(servers.get('local')).to.deep.equal({ name: 'local', ...local, autostart: false });
        });

        it('use the folder that contains the file', async () => {
            const { resolve } = await start({
                files: {
                    [FOLDER]: { servers: { first: { command: '${workspaceFolder}' } } },
                    [OTHER_FOLDER]: { servers: { second: { command: '${workspaceFolder}' } } }
                }
            });

            expect(await resolve('first')).to.deep.include({ command: '/workspace' });
            expect(await resolve('second')).to.deep.include({ command: '/other' });
        });

        it('use the inputs of the file that defines the server', async () => {
            const { answer } = recordPrompts();
            const server = (name: string): object => ({ [name]: { command: 'node', args: ['${input:shared}'] } });
            const { resolve } = await start({
                userFile: { servers: server('user'), inputs: [input('shared', 'user')] },
                files: {
                    [FOLDER]: { servers: server('first'), inputs: [input('shared', 'first')] },
                    [OTHER_FOLDER]: { servers: server('second'), inputs: [input('shared', 'second')] }
                },
                answer
            });

            expect(await resolve('user')).to.deep.include({ args: ['answer 1 to user'] });
            expect(await resolve('first')).to.deep.include({ args: ['answer 2 to first'] });
            expect(await resolve('second')).to.deep.include({ args: ['answer 3 to second'] });
        });

        it('warn about an input that only another file declares', async () => {
            const { resolve, warnings } = await start({
                userFile: { inputs: [input('key')] },
                file: { servers: { local: { command: 'node', args: ['${input:key}'] } } },
                answer: () => 'secret'
            });

            expect(await resolve('local')).to.deep.include({ args: ['${input:key}'] });
            expect(warnings).to.have.length(1);
            expect(warnings[0]).to.contain('"key"').and.to.contain(FILE);
        });

        it('prompt once per start for an input that is used several times, and again at the next start', async () => {
            const { prompts, answer } = recordPrompts();
            const { resolve } = await start({
                file: { servers: { local: { command: 'node', args: ['${input:key}', '${input:key}'], env: { KEY: '${input:key}' } } }, inputs: [input('key')] },
                answer
            });
            expect(prompts).to.deep.equal([]);

            expect(await resolve('local')).to.deep.include({ args: ['answer 1 to key', 'answer 1 to key'], env: { KEY: 'answer 1 to key' } });
            expect(await resolve('local')).to.deep.include({ args: ['answer 2 to key', 'answer 2 to key'], env: { KEY: 'answer 2 to key' } });
        });

        it('abort the start when a prompt is cancelled', async () => {
            const { resolve } = await start({
                file: { servers: { local: { command: 'node', args: ['${input:key}'] } }, inputs: [input('key')] },
                answer: () => undefined
            });

            expect(isCancelled(await errorOf(resolve('local')))).to.be.true;
        });

        it('are not resolved for servers from the preference', async () => {
            const { resolve } = await start({ preference: { local: { command: '${workspaceFolder}' } } });

            expect(await resolve('local')).to.equal(undefined);
        });

        it('do not make an unchanged server look changed, but use inputs that changed', async () => {
            const { prompts, answer } = recordPrompts();
            const servers = { local: { command: '${input:key}' }, remote: { url: 'https://example.com' } };
            const { preferences, resolve, updated } = await start({ file: { servers, inputs: [input('key', 'old')] }, answer });

            preferences.changeFile({ servers, inputs: [input('key', 'new')] });
            await settle();
            await resolve('local');

            expect(updated).to.deep.equal(['local', 'remote']);
            expect(prompts).to.deep.equal(['new']);
        });

        it('are resolved once an identical definition moves from the preference to the file', async () => {
            const server = { command: '${workspaceFolder}', autostart: false };
            const { preferences, resolve } = await start({ preference: { local: server } });

            preferences.changeFile({ servers: { local: server } });
            await settle();

            expect(await resolve('local')).to.deep.include({ command: '/workspace' });
        });

        it('abort the start when the server is removed or the workspace loses its trust while the user is prompted', async () => {
            let answer = (): string => 'secret';
            const { preferences, resolve } = await start({
                file: { servers: { local: { command: '${input:key}' } }, inputs: [input('key')] },
                answer: () => answer()
            });
            answer = () => {
                preferences.changeFile(undefined);
                return 'secret';
            };

            expect(isCancelled(await errorOf(resolve('local')))).to.be.true;
        });

        it('stop a server when an identical definition of another folder takes over, unless it uses no variables', async () => {
            const file = { servers: { scoped: { command: '${workspaceFolder}' }, plain: { command: 'node' } } };
            const { preferences, resolve, removed, servers } = await start({ files: { [FOLDER]: file, [OTHER_FOLDER]: file } });

            preferences.changeFile(undefined);
            await settle();

            expect(removed).to.deep.equal(['scoped']);
            expect(Array.from(servers.keys())).to.have.members(['scoped', 'plain']);
            expect(await resolve('scoped')).to.deep.include({ command: '/other' });
        });

        it('keep autostarting the other servers when one fails to resolve', async () => {
            const { started } = await start({
                file: { servers: { broken: { command: 'node', autostart: true }, other: { command: 'node', autostart: true } } },
                onStart: async name => {
                    if (name === 'broken') {
                        throw new Error('cannot resolve');
                    }
                }
            });

            expect(started).to.deep.equal(['broken', 'other']);
        });
    });

    it('declares the section as restricted and folder-scoped, so that an untrusted workspace cannot provide servers', () => {
        expect(mcpJsonPreferencesSchema.scope).to.equal(PreferenceScope.Folder);
        expect(mcpJsonPreferencesSchema.properties[MCP_JSON_SECTION].restricted).to.be.true;
    });
});

class TestMcpFrontendApplicationContribution extends McpFrontendApplicationContribution {
    refreshCalls = 0;

    setPrevServers(servers: Map<string, MCPServerDescription>): void {
        this.prevServers = servers;
    }

    setBlockedServers(names: string[]): void {
        this.blockedUntrustedServers = new Set(names);
    }

    getBlockedServers(): string[] {
        return Array.from(this.blockedUntrustedServers);
    }

    testStopAllServers(): Promise<void> {
        return this.stopAllServers();
    }

    testStartPreviouslyBlockedServers(): Promise<void> {
        return this.startPreviouslyBlockedServers();
    }

    testDismissSettledSignInPrompts(): Promise<void> {
        return this.dismissSettledSignInPrompts();
    }

    testEnqueueServerChanges(newServers: MCPServersPreference): Promise<void> {
        this.enqueueServerChanges(newServers);
        return this.serverChangeQueue;
    }

    testConvertToMap(servers: MCPServersPreference): Map<string, MCPServerDescription> {
        return this.convertToMap(servers);
    }

    protected override updateBlockedServersStatusBar(): void {
        this.refreshCalls++;
    }
}
