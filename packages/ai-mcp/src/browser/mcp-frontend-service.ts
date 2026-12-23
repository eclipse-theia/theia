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
import { injectable, inject, named } from '@theia/core/shared/inversify';
import { MessageService, nls, ILogger } from '@theia/core';
import { isCancelled } from '@theia/core/lib/common/cancellation';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { isRemoteMCPServerDescription, MCPFrontendService, MCPServerDescription, MCPServerManager, MCPServerStatus } from '../common/mcp-server-manager.js';
import { ToolInvocationRegistry, ToolRequest, PromptService, ToolCallContent, ToolCallContentResult, isToolCallHtmlAppResult } from '@theia/ai-core';
import { ListToolsResult, TextContent } from '@modelcontextprotocol/sdk/types';

/**
 * Maps a single MCP call content item to a {@link ToolCallContentResult}.
 * Exported for testability.
 */
export function mapCallContent(callContent: Record<string, unknown>): ToolCallContentResult {
    const type = callContent.type as string | undefined;
    switch (type) {
        case 'image':
            return { type: 'image', base64data: callContent.data as string, mimeType: callContent.mimeType as string };
        case 'text': {
            const text = callContent.text as string;
            if (text.startsWith('{')) {
                try {
                    const parsed = JSON.parse(text);
                    if (isToolCallHtmlAppResult(parsed)) {
                        return { type: 'html', html: parsed.html, title: parsed.title };
                    }
                } catch { /* not JSON, fall through */ }
            }
            return { type: 'text', text };
        }
        case 'resource': {
            return { type: 'text', text: JSON.stringify((callContent as { resource: unknown }).resource) };
        }
        default: {
            if ('html' in callContent && typeof callContent.html === 'string') {
                return { type: 'html', html: callContent.html, title: callContent.title as string | undefined };
            }
            return { type: 'text', text: JSON.stringify(callContent) };
        }
    }
}

@injectable()
export class MCPFrontendServiceImpl implements MCPFrontendService {

    @inject(MCPServerManager)
    protected readonly mcpServerManager: MCPServerManager;

    @inject(ToolInvocationRegistry)
    protected readonly toolInvocationRegistry: ToolInvocationRegistry;

    @inject(PromptService)
    protected readonly promptService: PromptService;

    @inject(ILogger) @named('ai-mcp:MCPFrontendServiceImpl')
    protected readonly logger: ILogger;

    @inject(WorkspaceTrustService)
    protected readonly workspaceTrustService: WorkspaceTrustService;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    /**
     * Non-interactive start. The backend OAuth provider rejects `redirectToAuthorization`, so this
     * path cannot launch a browser tab. Use {@link startServerInteractive} for direct user actions.
     */
    async startServer(serverName: string): Promise<void> {
        if (await this.doStartServer(serverName)) {
            await this.registerTools(serverName);
        }
    }

    /** @returns `false` if the start was cancelled, for example because the user dismissed a prompt for an input. That is not a failure. */
    protected async doStartServer(serverName: string, options?: { interactive?: boolean }): Promise<boolean> {
        try {
            await this.mcpServerManager.startServer(serverName, options);
            return true;
        } catch (error) {
            if (isCancelled(error)) {
                return false;
            }
            throw error;
        }
    }

    async startServerInteractive(serverName: string): Promise<boolean> {
        const description = await this.mcpServerManager.getServerDescription(serverName);
        const usesOAuth = description && isRemoteMCPServerDescription(description) && !!description.oauth;
        if (usesOAuth && !await this.workspaceTrustService.getWorkspaceTrust()) {
            this.messageService.error(nls.localize('theia/ai/mcp/error/oauthRequiresTrustedWorkspace',
                'Starting OAuth-enabled MCP servers requires a trusted workspace.'));
            return false;
        }
        // Pass `interactive: true` so the OAuth provider permits `redirectToAuthorization` to launch
        // the browser. The non-interactive default rejects authorization, keeping autostart silent.
        if (!await this.doStartServer(serverName, { interactive: true })) {
            return false;
        }
        await this.registerTools(serverName);
        return true;
    }

    async signIn(serverName: string): Promise<boolean> {
        const description = await this.mcpServerManager.getServerDescription(serverName);
        if (!description || !isRemoteMCPServerDescription(description) || !description.oauth) {
            return false;
        }
        if (!await this.workspaceTrustService.getWorkspaceTrust()) {
            this.messageService.error(nls.localize('theia/ai/mcp/error/oauthRequiresTrustedWorkspace',
                'Starting OAuth-enabled MCP servers requires a trusted workspace.'));
            return false;
        }
        // Stop first so a stale in-flight authorization wait is cancelled and a fresh flow starts.
        await this.mcpServerManager.stopServer(serverName);
        if (!await this.doStartServer(serverName, { interactive: true })) {
            return false;
        }
        const afterStart = await this.mcpServerManager.getServerDescription(serverName);
        const connected = afterStart?.status === MCPServerStatus.Connected || afterStart?.status === MCPServerStatus.Running;
        if (connected) {
            // Sign-in only: leave the server stopped. The tokens remain in the credential store.
            await this.mcpServerManager.stopServer(serverName);
        }
        return connected;
    }

    async hasServer(serverName: string): Promise<boolean> {
        const serverNames = await this.getServerNames();
        return serverNames.includes(serverName);
    }

    async isServerStarted(serverName: string): Promise<boolean> {
        const startedServers = await this.getStartedServers();
        return startedServers.includes(serverName);
    }

    async registerToolsForAllStartedServers(): Promise<void> {
        const startedServers = await this.getStartedServers();
        for (const serverName of startedServers) {
            await this.registerTools(serverName);
        }
    }

    async registerTools(serverName: string): Promise<void> {
        const returnedTools = await this.getTools(serverName);
        this.unregisterTools(serverName);
        if (returnedTools) {
            const toolRequests: ToolRequest[] = returnedTools.tools.map(tool => this.convertToToolRequest(tool, serverName));
            toolRequests.forEach(toolRequest =>
                this.toolInvocationRegistry.registerTool(toolRequest)
            );

            const description = await this.mcpServerManager.getServerDescription(serverName);
            this.createPromptTemplate(serverName, toolRequests, description?.deferLoading === true);
        }
    }

    getPromptTemplateId(serverName: string): string {
        return `${this.getToolIdPrefix(serverName)}_tools`;
    }

    protected unregisterTools(serverName: string): void {
        this.toolInvocationRegistry.unregisterAllTools(this.getToolIdPrefix(serverName));
        this.promptService.removePromptFragment(this.getPromptTemplateId(serverName));
    }

    protected createPromptTemplate(serverName: string, toolRequests: ToolRequest[], deferLoading: boolean = false): void {
        const templateId = this.getPromptTemplateId(serverName);
        const marker = deferLoading ? '?' : '';
        const functionIds = toolRequests.map(tool => `~{${marker}${tool.id}}`);
        const template = functionIds.join('\n');

        this.promptService.addBuiltInPromptFragment({
            id: templateId,
            template
        });
    }

    async stopServer(serverName: string): Promise<void> {
        this.unregisterTools(serverName);
        await this.mcpServerManager.stopServer(serverName);
    }

    async signOut(serverName: string): Promise<void> {
        this.unregisterTools(serverName);
        await this.mcpServerManager.signOut(serverName);
    }

    hasStoredOAuthCredentials(serverName: string): Promise<boolean> {
        return this.mcpServerManager.hasStoredOAuthCredentials(serverName);
    }

    getStartedServers(): Promise<string[]> {
        return this.mcpServerManager.getRunningServers();
    }

    getActiveServers(): Promise<string[]> {
        return this.mcpServerManager.getActiveServers();
    }

    getServerNames(): Promise<string[]> {
        return this.mcpServerManager.getServerNames();
    }

    async getServerDescription(name: string): Promise<MCPServerDescription | undefined> {
        return this.mcpServerManager.getServerDescription(name);
    }

    async getTools(serverName: string): Promise<ListToolsResult | undefined> {
        try {
            return await this.mcpServerManager.getTools(serverName);
        } catch (error) {
            this.logger.error('Error while trying to get tools: ' + error);
            return undefined;
        }
    }

    async addOrUpdateServer(description: MCPServerDescription): Promise<void> {
        return this.mcpServerManager.addOrUpdateServer(description);
    }

    protected sanitizeMCPName(name: string): string {
        return name.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
    }

    getToolIdPrefix(serverName: string): string {
        return `mcp_${this.sanitizeMCPName(serverName)}`;
    }

    getToolId(serverName: string, toolName: string): string {
        return `${this.getToolIdPrefix(serverName)}_${toolName}`;
    }

    private convertToToolRequest(tool: Awaited<ReturnType<MCPServerManager['getTools']>>['tools'][number], serverName: string): ToolRequest {
        const id = this.getToolId(serverName, tool.name);
        return {
            id: id,
            name: id,
            providerName: this.getToolIdPrefix(serverName),
            parameters: ToolRequest.isToolRequestParameters(tool.inputSchema) ? {
                type: tool.inputSchema.type,
                properties: tool.inputSchema.properties,
                required: tool.inputSchema.required
            } : {
                type: 'object',
                properties: {}
            },
            description: tool.description,
            handler: async (arg_string: string): Promise<ToolCallContent> => {
                try {
                    const result = await this.mcpServerManager.callTool(serverName, tool.name, arg_string);
                    if (result.isError) {
                        const textContent = result.content.find(callContent => callContent.type === 'text') as TextContent | undefined;
                        return { content: [{ type: 'error', data: textContent?.text ?? 'Unknown Error' }] };
                    }
                    const content = result.content.map<ToolCallContentResult>(callContent => mapCallContent(callContent as Record<string, unknown>));
                    return { content };
                } catch (error) {
                    this.logger.error(`Error in tool handler for ${tool.name} on MCP server ${serverName}:`, error);
                    throw error;
                }
            },
        };
    }
}
