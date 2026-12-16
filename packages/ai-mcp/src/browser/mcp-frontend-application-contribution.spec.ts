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
import { Emitter, MessageService, PreferenceService, ProgressMessage, ILogger } from '@theia/core';
import { McpFrontendApplicationContribution } from './mcp-frontend-application-contribution.js';
import {
    MCPFrontendNotificationService, MCPFrontendService, MCPOAuthFrontendDelegate, MCPServerDescription, MCPServerManager, MCPServersPreference, MCPServerStatus
} from '../common/index.js';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { AiConfigurationService } from '@theia/ai-core/lib/common/ai-configuration-service';

disableJSDOM();

type TestableContribution = McpFrontendApplicationContribution & {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    handleServerChanges(newServers: any): Promise<void>;
    prevServers: Map<string, MCPServerDescription>;
    blockedUntrustedServers: Set<string>;
    startPreviouslyBlockedServers(): Promise<void>;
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
    let mcpServersUpdated: Emitter<void>;
    let workspaceTrusted: boolean;

    beforeEach(() => {
        const container = new Container();
        aiConfigurationReady = new Deferred();
        mcpServersUpdated = new Emitter<void>();
        workspaceTrusted = true;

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
            onPreferenceChanged: sinon.stub().returns({ dispose: () => { } }),
        };

        const mockWorkspaceTrustService = {
            getWorkspaceTrust: sinon.stub().callsFake(async () => workspaceTrusted),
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
            onDidUpdateMCPServers: mcpServersUpdated.event,
            didUpdateMCPServers: () => mcpServersUpdated.fire()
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

    describe('autostart of servers registered in code', () => {

        const flush = () => new Promise(resolve => setTimeout(resolve));

        /** Makes the manager know the configured `test-server` and the given servers registered in code. */
        function registerInCode(...descriptions: MCPServerDescription[]): void {
            const configured: MCPServerDescription = { name: 'test-server', command: 'node', args: ['server.js'], autostart: false };
            const all = [configured, ...descriptions];
            mockFrontendMCPService.getServerNames.resolves(all.map(description => description.name));
            mockFrontendMCPService.getServerDescription.callsFake(async (name: string) => all.find(description => description.name === name));
        }

        function startedServerNames(): string[] {
            return mockFrontendMCPService.startServer.getCalls().map(call => call.args[0]);
        }

        it('starts servers registered in code unless they set autostart to false', async () => {
            registerInCode(
                { name: 'no-autostart-flag', command: 'node' },
                { name: 'autostart-true', serverUrl: 'https://mcp.example.com/mcp', autostart: true },
                { name: 'autostart-false', command: 'node', autostart: false }
            );

            contribution.onStart();
            aiConfigurationReady.resolve();
            await flush();

            expect(startedServerNames()).to.have.members(['no-autostart-flag', 'autostart-true']);
        });

        it('starts a server that is registered in code after the start-up', async () => {
            registerInCode();
            contribution.onStart();
            aiConfigurationReady.resolve();
            await flush();
            expect(startedServerNames()).to.deep.equal([]);

            registerInCode({ name: 'late-server', command: 'node' });
            mcpServersUpdated.fire();
            await flush();

            expect(startedServerNames()).to.deep.equal(['late-server']);
        });

        it('starts a server registered in code only once, so a server that the user stops stays stopped', async () => {
            registerInCode({ name: 'code-server', command: 'node' });
            contribution.onStart();
            aiConfigurationReady.resolve();
            await flush();

            // The server reports status changes, and the user stops it. It is not in the started list.
            mcpServersUpdated.fire();
            mcpServersUpdated.fire();
            await flush();

            expect(startedServerNames()).to.deep.equal(['code-server']);
        });

        it('blocks the autostart of a server registered in code in an untrusted workspace until trust is given', async () => {
            workspaceTrusted = false;
            registerInCode({ name: 'code-server', command: 'node' });
            contribution.onStart();
            aiConfigurationReady.resolve();
            await flush();

            expect(startedServerNames()).to.deep.equal([]);
            expect(Array.from(contribution.blockedUntrustedServers)).to.deep.equal(['code-server']);

            workspaceTrusted = true;
            await contribution.startPreviouslyBlockedServers();

            expect(startedServerNames()).to.deep.equal(['code-server']);
        });

        it('starts the other servers registered in code when the start of one server fails', async () => {
            registerInCode(
                { name: 'failing-server', command: 'node' },
                { name: 'working-server', command: 'node' }
            );
            mockFrontendMCPService.startServer.withArgs('failing-server').rejects(new Error('start failed'));

            contribution.onStart();
            aiConfigurationReady.resolve();
            await flush();

            expect(startedServerNames()).to.have.members(['failing-server', 'working-server']);
        });

        it('removes a server registered in code from the blocked servers when the server is removed', async () => {
            workspaceTrusted = false;
            registerInCode({ name: 'code-server', command: 'node' });
            contribution.onStart();
            aiConfigurationReady.resolve();
            await flush();
            expect(Array.from(contribution.blockedUntrustedServers)).to.deep.equal(['code-server']);

            registerInCode();
            mcpServersUpdated.fire();
            await flush();

            expect(Array.from(contribution.blockedUntrustedServers)).to.deep.equal([]);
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
        // Servers registered in code: known to the manager, but not in the preferences.
        codeServers?: MCPServerDescription[];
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
                const baseDescription = prev.get(name) ?? options.codeServers?.find(description => description.name === name);
                if (!baseDescription) {
                    return undefined;
                }
                return { ...baseDescription, status: options.postStartStatus?.[name] };
            }
        };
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

        it('tracks a running server registered in code as blocked when it does not disable autostart', async () => {
            const contribution = createContribution({
                runningServers: ['code-autostart', 'code-manual'],
                codeServers: [
                    { name: 'code-autostart', command: 'node' },
                    { name: 'code-manual', command: 'node', autostart: false }
                ]
            });

            await contribution.testStopAllServers();

            expect(contribution.getBlockedServers()).to.deep.equal(['code-autostart']);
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

        it('continues after a blocked server fails and clears the blocked status', async () => {
            const started: string[] = [];
            const contribution = createContribution({
                prevServers: [
                    { name: 'failing', command: 'node', autostart: true },
                    { name: 'working', command: 'node', autostart: true }
                ],
                blockedServers: ['failing', 'working'],
                onStart: name => {
                    if (name === 'failing') {
                        throw new Error('start failed');
                    }
                    started.push(name);
                }
            });

            await contribution.testStartPreviouslyBlockedServers();

            expect(started).to.deep.equal(['working']);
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
