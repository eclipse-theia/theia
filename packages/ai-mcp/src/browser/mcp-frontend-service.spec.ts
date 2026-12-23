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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import { MessageService } from '@theia/core';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { PromptService, ToolInvocationRegistry, ToolRequest } from '@theia/ai-core';
import { MCPServerDescription, MCPServerManager, MCPServerStatus } from '../common/mcp-server-manager.js';
import type { MCPFrontendServiceImpl } from './mcp-frontend-service.js';
// Loaded after the frontend application config has been set above, as imports are evaluated first.
const { MCPFrontendServiceImpl: MCPFrontendServiceImplConstructor, mapCallContent } = await import('./mcp-frontend-service.js');

disableJSDOM();

class TestToolInvocationRegistry implements Partial<ToolInvocationRegistry> {
    readonly registered: ToolRequest[] = [];
    readonly unregisteredProviders: string[] = [];

    registerTool(tool: ToolRequest): void {
        this.registered.push(tool);
    }

    unregisterAllTools(providerName: string): void {
        this.unregisteredProviders.push(providerName);
    }
}

class TestPromptService implements Partial<PromptService> {
    readonly added: string[] = [];
    readonly removed: string[] = [];

    addBuiltInPromptFragment(fragment: { id: string }): void {
        this.added.push(fragment.id);
    }

    removePromptFragment(id: string): void {
        this.removed.push(id);
    }
}

describe('MCPFrontendServiceImpl', () => {
    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    let service: MCPFrontendServiceImpl;
    let toolRegistry: TestToolInvocationRegistry;
    let promptService: TestPromptService;

    beforeEach(() => {
        service = new MCPFrontendServiceImplConstructor();
        toolRegistry = new TestToolInvocationRegistry();
        promptService = new TestPromptService();
        (service as unknown as { toolInvocationRegistry: ToolInvocationRegistry }).toolInvocationRegistry = toolRegistry as unknown as ToolInvocationRegistry;
        (service as unknown as { promptService: PromptService }).promptService = promptService as unknown as PromptService;
        (service as unknown as { mcpServerManager: Partial<MCPServerManager> }).mcpServerManager = {
            startServer: async () => { },
            getServerDescription: async () => ({ name: 'asana', serverUrl: 'https://mcp.example.com/mcp', oauth: {} }),
            hasStoredOAuthCredentials: async () => false,
            getTools: async () => ({
                tools: [{
                    name: 'create_project_confirm',
                    description: 'Create project',
                    inputSchema: { type: 'object', properties: {} }
                }]
            })
        };
    });

    describe('sanitizeMCPName', () => {
        it('keeps valid names', () => {
            expect(service['sanitizeMCPName']('my_server-123')).to.equal('my_server-123');
        });

        it('trims the name and replaces invalid characters with underscores', () => {
            expect(service['sanitizeMCPName'](' My Server! ')).to.equal('My_Server_');
        });
    });

    it('uses the sanitized server name for tool IDs, provider and prompt fragment', async () => {
        const toolCalls: string[] = [];
        const serverManager = (service as unknown as { mcpServerManager: Partial<MCPServerManager> }).mcpServerManager;
        serverManager.callTool = async (serverName: string, toolName: string) => {
            toolCalls.push(`${serverName}:${toolName}`);
            return { content: [] };
        };

        await service.registerTools('My Server');

        expect(toolRegistry.unregisteredProviders).to.deep.equal(['mcp_My_Server']);
        expect(promptService.removed).to.deep.equal(['mcp_My_Server_tools']);
        expect(toolRegistry.registered.map(tool => ({ id: tool.id, name: tool.name, providerName: tool.providerName }))).to.deep.equal([{
            id: 'mcp_My_Server_create_project_confirm',
            name: 'mcp_My_Server_create_project_confirm',
            providerName: 'mcp_My_Server'
        }]);
        expect(promptService.added).to.deep.equal(['mcp_My_Server_tools']);

        await toolRegistry.registered[0].handler('{}');
        expect(toolCalls).to.deep.equal(['My Server:create_project_confirm']);
    });

    it('starts the server and registers tools', async () => {
        await service.startServer('asana');

        expect(toolRegistry.registered.map(tool => tool.id)).to.deep.equal(['mcp_asana_create_project_confirm']);
    });

    it('unregisters existing server tools before registering current tools', async () => {
        await service.registerTools('asana');
        await service.registerTools('asana');

        expect(toolRegistry.unregisteredProviders).to.deep.equal(['mcp_asana', 'mcp_asana']);
        expect(promptService.removed).to.deep.equal(['mcp_asana_tools', 'mcp_asana_tools']);
        expect(toolRegistry.registered.map(tool => tool.id)).to.deep.equal([
            'mcp_asana_create_project_confirm',
            'mcp_asana_create_project_confirm'
        ]);
    });

    it('treats a cancelled start as not attempted instead of as a failure', async () => {
        const manager = (service as unknown as { mcpServerManager: Partial<MCPServerManager> }).mcpServerManager;
        let error = new Error('Cancelled');
        Object.assign(manager, {
            startServer: async () => { throw error; },
            stopServer: async () => { },
            getServerDescription: async () => ({ name: 'asana', serverUrl: 'https://mcp.example.com/mcp', oauth: {} })
        });
        (service as unknown as { workspaceTrustService: Partial<WorkspaceTrustService> }).workspaceTrustService = { getWorkspaceTrust: async () => true };

        await service.startServer('asana');
        expect(await service.startServerInteractive('asana')).to.be.false;
        expect(await service.signIn('asana')).to.be.false;
        expect(toolRegistry.registered).to.deep.equal([]);

        error = new Error('Other');
        expect(await service.startServer('asana').then(() => undefined, e => e)).to.equal(error);
    });

    describe('startServerInteractive', () => {
        // Pinning test for the widget Connect button → service → manager chain: the previous design
        // routed an explicit `preparedAuthorizationWindow=true` argument through `startServerInteractive`
        // and silently no-op'd for OAuth servers when the argument defaulted to false (the widget could
        // forget to thread it). The current design replaces that argument with the manager option
        // `{ interactive: true }` that the service ALWAYS passes — there is no way for a caller of
        // `startServerInteractive(name)` to accidentally invoke the non-interactive path. This test pins
        // that invariant so a future refactor can't reintroduce the silent-no-op regression.
        function buildServiceWithCapturingManager(
            captures: { startServerCalls: Array<{ name: string, options?: { interactive?: boolean } }> },
            options: { workspaceTrusted?: boolean, errorMessages?: string[] } = {}
        ): MCPFrontendServiceImpl {
            const target = new MCPFrontendServiceImplConstructor();
            (target as unknown as { toolInvocationRegistry: ToolInvocationRegistry }).toolInvocationRegistry = toolRegistry as unknown as ToolInvocationRegistry;
            (target as unknown as { promptService: PromptService }).promptService = promptService as unknown as PromptService;
            (target as unknown as { mcpServerManager: Partial<MCPServerManager> }).mcpServerManager = {
                startServer: async (name: string, opts?: { interactive?: boolean }) => {
                    captures.startServerCalls.push({ name, options: opts });
                },
                getServerDescription: async () => ({
                    name: 'asana', serverUrl: 'https://mcp.example.com/mcp', oauth: {}
                }),
                getTools: async () => ({ tools: [] })
            };
            (target as unknown as { workspaceTrustService: Partial<WorkspaceTrustService> }).workspaceTrustService = {
                getWorkspaceTrust: async () => options.workspaceTrusted ?? true
            };
            (target as unknown as { messageService: MessageService }).messageService = {
                error: ((message: string) => { options.errorMessages?.push(String(message)); return Promise.resolve(); })
            } as unknown as MessageService;
            return target;
        }

        it('passes { interactive: true } to the manager for an OAuth-enabled server in a trusted workspace', async () => {
            // The widget's Connect button and the command-palette Start command both call
            // `startServerInteractive(name)` with no second argument. The service MUST always pass
            // `interactive: true` to the manager so the OAuth provider permits `redirectToAuthorization`
            // to launch the browser. The previous design relied on a `preparedAuthorizationWindow` boolean
            // argument from the caller; if the widget forgot to thread it (or it defaulted to false), the
            // service silently no-op'd for OAuth servers — a real bug fixed by anchoring the flag in the
            // service instead.
            const captures = { startServerCalls: [] as Array<{ name: string, options?: { interactive?: boolean } }> };
            const target = buildServiceWithCapturingManager(captures);

            const result = await target.startServerInteractive('asana');

            expect(result).to.be.true;
            expect(captures.startServerCalls).to.deep.equal([{ name: 'asana', options: { interactive: true } }]);
        });

        it('returns false and surfaces an error toast when OAuth is required but workspace is untrusted', async () => {
            // The single early-return in `startServerInteractive` is the trust check; verify it produces
            // a user-visible diagnostic so the widget Connect click does not silently no-op.
            const captures = { startServerCalls: [] as Array<{ name: string, options?: { interactive?: boolean } }> };
            const errorMessages: string[] = [];
            const target = buildServiceWithCapturingManager(captures, { workspaceTrusted: false, errorMessages });

            const result = await target.startServerInteractive('asana');

            expect(result).to.be.false;
            expect(captures.startServerCalls).to.deep.equal([]);
            expect(errorMessages).to.have.length(1);
            expect(errorMessages[0]).to.contain('trusted workspace');
        });
    });

    describe('signIn', () => {
        const OAUTH_DESCRIPTION: MCPServerDescription = { name: 'asana', serverUrl: 'https://mcp.example.com/mcp', oauth: {} };

        function buildSignInService(options: {
            description?: MCPServerDescription,
            afterStartStatus?: MCPServerStatus,
            workspaceTrusted?: boolean,
            errorMessages?: string[]
        }): { target: MCPFrontendServiceImpl, calls: string[] } {
            const calls: string[] = [];
            const target = new MCPFrontendServiceImplConstructor();
            (target as unknown as { toolInvocationRegistry: ToolInvocationRegistry }).toolInvocationRegistry = toolRegistry as unknown as ToolInvocationRegistry;
            (target as unknown as { promptService: PromptService }).promptService = promptService as unknown as PromptService;
            let started = false;
            (target as unknown as { mcpServerManager: Partial<MCPServerManager> }).mcpServerManager = {
                stopServer: async (name: string) => { calls.push(`stop:${name}`); },
                startServer: async (name: string, opts?: { interactive?: boolean }) => {
                    started = true;
                    calls.push(`start:${name}:${String(!!opts?.interactive)}`);
                },
                getServerDescription: async () => started && options.description
                    ? { ...options.description, status: options.afterStartStatus }
                    : options.description
            };
            (target as unknown as { workspaceTrustService: Partial<WorkspaceTrustService> }).workspaceTrustService = {
                getWorkspaceTrust: async () => options.workspaceTrusted ?? true
            };
            (target as unknown as { messageService: MessageService }).messageService = {
                error: ((message: string) => { options.errorMessages?.push(String(message)); return Promise.resolve(); })
            } as unknown as MessageService;
            return { target, calls };
        }

        it('returns false without touching the server when the server is not OAuth-enabled', async () => {
            const { target, calls } = buildSignInService({
                description: { name: 'asana', serverUrl: 'https://mcp.example.com/mcp' }
            });

            expect(await target.signIn('asana')).to.be.false;
            expect(calls).to.deep.equal([]);
        });

        it('returns false and surfaces an error toast when the workspace is untrusted', async () => {
            const errorMessages: string[] = [];
            const { target, calls } = buildSignInService({
                description: OAUTH_DESCRIPTION, workspaceTrusted: false, errorMessages
            });

            expect(await target.signIn('asana')).to.be.false;
            expect(calls).to.deep.equal([]);
            expect(errorMessages).to.have.length(1);
            expect(errorMessages[0]).to.contain('trusted workspace');
        });

        it('stops, starts interactively, and stops again when the sign-in connects', async () => {
            // The leading stop cancels a stale in-flight authorization; the trailing stop leaves the
            // server offline (sign-in only stores tokens, it must not leave the server running).
            const { target, calls } = buildSignInService({
                description: OAUTH_DESCRIPTION, afterStartStatus: MCPServerStatus.Connected
            });

            expect(await target.signIn('asana')).to.be.true;
            expect(calls).to.deep.equal(['stop:asana', 'start:asana:true', 'stop:asana']);
        });

        it('returns false without a trailing stop when the sign-in does not connect', async () => {
            const { target, calls } = buildSignInService({
                description: OAUTH_DESCRIPTION, afterStartStatus: MCPServerStatus.AuthenticationRequired
            });

            expect(await target.signIn('asana')).to.be.false;
            expect(calls).to.deep.equal(['stop:asana', 'start:asana:true']);
        });
    });
});

describe('MCPFrontendServiceImpl html content mapping', () => {

    it('maps html content with title', () => {
        const result = mapCallContent({ type: 'html', html: '<div>App</div>', title: 'My App' });
        expect(result).to.deep.equal({ type: 'html', html: '<div>App</div>', title: 'My App' });
    });

    it('maps html content without title', () => {
        const result = mapCallContent({ type: 'html', html: '<p>Hello</p>' });
        expect(result).to.deep.equal({ type: 'html', html: '<p>Hello</p>', title: undefined });
    });

    it('falls back to text for unknown type without html field', () => {
        const result = mapCallContent({ type: 'unknown', data: 'foo' });
        expect(result.type).to.equal('text');
        expect((result as { text: string }).text).to.equal(JSON.stringify({ type: 'unknown', data: 'foo' }));
    });

    it('still maps text content normally', () => {
        const result = mapCallContent({ type: 'text', text: 'hello world' });
        expect(result).to.deep.equal({ type: 'text', text: 'hello world' });
    });

    it('still maps image content normally', () => {
        const result = mapCallContent({ type: 'image', data: 'base64data', mimeType: 'image/png' });
        expect(result).to.deep.equal({ type: 'image', base64data: 'base64data', mimeType: 'image/png' });
    });

    it('parses JSON text with type=html into an html result', () => {
        const jsonText = JSON.stringify({ type: 'html', html: '<div>Chart</div>', title: 'My Chart' });
        const result = mapCallContent({ type: 'text', text: jsonText });
        expect(result).to.deep.equal({ type: 'html', html: '<div>Chart</div>', title: 'My Chart' });
    });

    it('does not misclassify plain JSON text without type=html', () => {
        const jsonText = JSON.stringify({ type: 'data', values: [1, 2, 3] });
        const result = mapCallContent({ type: 'text', text: jsonText });
        expect(result).to.deep.equal({ type: 'text', text: jsonText });
    });

    it('does not misclassify text that starts with { but is not valid JSON', () => {
        const result = mapCallContent({ type: 'text', text: '{not valid json' });
        expect(result).to.deep.equal({ type: 'text', text: '{not valid json' });
    });

    it('maps resource type to stringified text', () => {
        const result = mapCallContent({ type: 'resource', resource: { uri: 'file:///test', text: 'hello' } });
        expect(result.type).to.equal('text');
        expect((result as { text: string }).text).to.equal(JSON.stringify({ uri: 'file:///test', text: 'hello' }));
    });
});
