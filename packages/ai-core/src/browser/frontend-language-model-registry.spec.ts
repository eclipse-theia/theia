// *****************************************************************************
// Copyright (C) 2025 EclipseSource.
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
import {
    createToolCallError,
    hasToolCallError,
    hasToolNotAvailableError,
    isToolCallContent,
    LanguageModel,
    LanguageModelRequest,
    ToolCallContent,
    ToolCallErrorResult,
    ToolRequest
} from '../common/index.js';

disableJSDOM();

function getFirstErrorMessage(result: ToolCallContent): string | undefined {
    const errorItem = result.content.find((item): item is ToolCallErrorResult => item.type === 'error');
    return errorItem?.data;
}

interface MockAliasRegistry {
    ready: Promise<void>;
    resolveAlias(alias: string): string[] | undefined;
}

// This class provides a minimal implementation focused solely on testing the toolCall and getReadyLanguageModel methods.
// We cannot extend FrontendLanguageModelRegistryImpl directly due to issues in the test environment:
//   - FrontendLanguageModelRegistryImpl imports dependencies that transitively depend on 'p-queue'
//   - p-queue is an ESM-only module that cannot be loaded in the current test environment
class TestableLanguageModelRegistry {
    private requests = new Map<string, LanguageModelRequest>();
    private models = new Map<string, LanguageModel>();
    private aliasRegistry: MockAliasRegistry = {
        ready: Promise.resolve(),
        resolveAlias: () => undefined
    };

    configureModels(models: LanguageModel[], aliasRegistry?: MockAliasRegistry): void {
        this.models.clear();
        for (const model of models) {
            this.models.set(model.id, model);
        }
        if (aliasRegistry) {
            this.aliasRegistry = aliasRegistry;
        }
    }

    protected async getLanguageModel(id: string): Promise<LanguageModel | undefined> {
        return this.models.get(id);
    }

    protected async getLanguageModels(): Promise<LanguageModel[]> {
        return Array.from(this.models.values());
    }

    async getReadyLanguageModel(idOrAlias: string): Promise<LanguageModel | undefined> {
        await this.aliasRegistry.ready;
        const modelIds = this.aliasRegistry.resolveAlias(idOrAlias);
        if (modelIds) {
            for (const modelId of modelIds) {
                const model = await this.getLanguageModel(modelId);
                if (model?.status.status === 'ready') {
                    return model;
                }
            }
            const models = await this.getLanguageModels();
            return models.find(model => model.status.status === 'ready');
        }
        const languageModel = await this.getLanguageModel(idOrAlias);
        return languageModel?.status.status === 'ready' ? languageModel : undefined;
    }

    async toolCall(id: string, toolId: string, arg_string: string): Promise<unknown> {
        if (!this.requests.has(id)) {
            return createToolCallError(`No request found for ID '${id}'. The request may have been cancelled or completed.`);
        }
        const request = this.requests.get(id)!;
        const tool = request.tools?.find(t => t.id === toolId);
        if (tool) {
            try {
                return await tool.handler(arg_string);
            } catch (error) {
                const errorMessage = error instanceof Error ? error.message : String(error);
                return createToolCallError(`Error executing tool '${toolId}': ${errorMessage}`);
            }
        }
        return createToolCallError(`Tool '${toolId}' not found in the available tools for this request.`, 'tool-not-available');
    }

    // Test helper method
    setRequest(id: string, request: LanguageModelRequest): void {
        this.requests.set(id, request);
    }
}

function createMockModel(id: string, status: 'ready' | 'unavailable'): LanguageModel {
    return {
        id,
        name: id,
        vendor: 'test',
        version: '1.0',
        family: 'test',
        maxInputTokens: 4096,
        maxOutputTokens: 1024,
        status: status === 'ready' ? { status: 'ready' } : { status: 'unavailable', message: 'Not ready' },
        request: async () => ({ text: '' })
    } as unknown as LanguageModel;
}

describe('FrontendLanguageModelRegistryImpl functionality', () => {
    let registry: TestableLanguageModelRegistry;

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    beforeEach(() => {
        registry = new TestableLanguageModelRegistry();
    });

    describe('getReadyLanguageModel', () => {
        it('should return the first ready model matching the alias', async () => {
            const preferredReady = createMockModel('anthropic/claude-sonnet', 'ready');
            const fallbackReady = createMockModel('openai/gpt-4o', 'ready');
            registry.configureModels([preferredReady, fallbackReady], {
                ready: Promise.resolve(),
                resolveAlias: alias => alias === 'default' ? ['anthropic/claude-sonnet', 'openai/gpt-4o'] : undefined
            });

            const result = await registry.getReadyLanguageModel('default');
            expect(result).to.equal(preferredReady);
        });

        it('should fall back to any ready model when no aliased model is ready', async () => {
            const unavailableAliasModel = createMockModel('anthropic/claude-sonnet', 'unavailable');
            const fallbackReadyModel = createMockModel('ollama/llama3', 'ready');
            registry.configureModels([unavailableAliasModel, fallbackReadyModel], {
                ready: Promise.resolve(),
                resolveAlias: alias => alias === 'default' ? ['anthropic/claude-sonnet'] : undefined
            });

            const result = await registry.getReadyLanguageModel('default');
            expect(result).to.equal(fallbackReadyModel);
        });

        it('should return undefined when alias resolves but no model is ready', async () => {
            const unavailableModel = createMockModel('anthropic/claude-sonnet', 'unavailable');
            registry.configureModels([unavailableModel], {
                ready: Promise.resolve(),
                resolveAlias: alias => alias === 'default' ? ['anthropic/claude-sonnet'] : undefined
            });

            const result = await registry.getReadyLanguageModel('default');
            expect(result).to.be.undefined;
        });

        it('should return a direct model only when it is ready', async () => {
            const readyDirect = createMockModel('direct-ready', 'ready');
            const unavailableDirect = createMockModel('direct-unavailable', 'unavailable');
            registry.configureModels([readyDirect, unavailableDirect]);

            expect(await registry.getReadyLanguageModel('direct-ready')).to.equal(readyDirect);
            expect(await registry.getReadyLanguageModel('direct-unavailable')).to.be.undefined;
        });
    });

    describe('toolCall', () => {
        it('should return error when request ID does not exist', async () => {
            const result = await registry.toolCall('nonexistent-id', 'test-tool', '{}');

            expect(result).to.be.an('object');
            expect(isToolCallContent(result)).to.be.true;
            expect(hasToolCallError(result as ToolCallContent)).to.be.true;
            if (isToolCallContent(result)) {
                const errorMessage = getFirstErrorMessage(result);
                expect(errorMessage).to.include('No request found for ID \'nonexistent-id\'');
                expect(errorMessage).to.include('The request may have been cancelled or completed');
            }
        });

        it('should return error when tool is not found', async () => {
            // Set up a request without the requested tool
            const requestId = 'test-request-id';
            const mockRequest: LanguageModelRequest = {
                messages: [],
                tools: [
                    {
                        id: 'different-tool',
                        name: 'Different Tool',
                        description: 'A different tool',
                        parameters: {
                            type: 'object',
                            properties: {}
                        },
                        handler: () => Promise.resolve('success')
                    }
                ]
            };

            registry.setRequest(requestId, mockRequest);

            const result = await registry.toolCall(requestId, 'nonexistent-tool', '{}');

            expect(result).to.be.an('object');
            expect(isToolCallContent(result)).to.be.true;
            expect(hasToolNotAvailableError(result as ToolCallContent)).to.be.true;
            if (isToolCallContent(result)) {
                const errorMessage = getFirstErrorMessage(result);
                expect(errorMessage).to.include('Tool \'nonexistent-tool\' not found in the available tools for this request');
            }
        });

        it('should call tool handler successfully when tool exists', async () => {
            const requestId = 'test-request-id';
            const toolId = 'test-tool';
            const expectedResult = 'tool execution result';

            const mockTool: ToolRequest = {
                id: toolId,
                name: 'Test Tool',
                description: 'A test tool',
                parameters: {
                    type: 'object',
                    properties: {}
                },
                handler: (args: string) => Promise.resolve(expectedResult)
            };

            const mockRequest: LanguageModelRequest = {
                messages: [],
                tools: [mockTool]
            };

            registry.setRequest(requestId, mockRequest);

            const result = await registry.toolCall(requestId, toolId, '{}');

            expect(result).to.equal(expectedResult);
        });

        it('should handle synchronous tool handler errors gracefully', async () => {
            const requestId = 'test-request-id';
            const toolId = 'error-tool';
            const errorMessage = 'Tool execution failed';

            const mockTool: ToolRequest = {
                id: toolId,
                name: 'Error Tool',
                description: 'A tool that throws an error',
                parameters: {
                    type: 'object',
                    properties: {}
                },
                handler: () => {
                    throw new Error(errorMessage);
                }
            };

            const mockRequest: LanguageModelRequest = {
                messages: [],
                tools: [mockTool]
            };

            registry.setRequest(requestId, mockRequest);

            const result = await registry.toolCall(requestId, toolId, '{}');

            expect(result).to.be.an('object');
            expect(isToolCallContent(result)).to.be.true;
            expect(hasToolCallError(result as ToolCallContent)).to.be.true;
            if (isToolCallContent(result)) {
                const resultErrorMessage = getFirstErrorMessage(result);
                expect(resultErrorMessage).to.include(`Error executing tool '${toolId}': ${errorMessage}`);
            }
        });

        it('should handle non-Error exceptions gracefully', async () => {
            const requestId = 'test-request-id';
            const toolId = 'string-error-tool';
            const errorMessage = 'String error';

            const mockTool: ToolRequest = {
                id: toolId,
                name: 'String Error Tool',
                description: 'A tool that throws a string',
                parameters: {
                    type: 'object',
                    properties: {}
                },
                handler: () => {
                    // eslint-disable-next-line no-throw-literal
                    throw errorMessage;
                }
            };

            const mockRequest: LanguageModelRequest = {
                messages: [],
                tools: [mockTool]
            };

            registry.setRequest(requestId, mockRequest);

            const result = await registry.toolCall(requestId, toolId, '{}');

            expect(result).to.be.an('object');
            expect(isToolCallContent(result)).to.be.true;
            expect(hasToolCallError(result as ToolCallContent)).to.be.true;
            if (isToolCallContent(result)) {
                const resultErrorMessage = getFirstErrorMessage(result);
                expect(resultErrorMessage).to.include(`Error executing tool '${toolId}': ${errorMessage}`);
            }
        });

        it('should handle asynchronous tool handler errors gracefully', async () => {
            const requestId = 'test-request-id';
            const toolId = 'async-error-tool';
            const errorMessage = 'Async tool execution failed';

            const mockTool: ToolRequest = {
                id: toolId,
                name: 'Async Error Tool',
                description: 'A tool that returns a rejected promise',
                parameters: {
                    type: 'object',
                    properties: {}
                },
                handler: () => Promise.reject(new Error(errorMessage))
            };

            const mockRequest: LanguageModelRequest = {
                messages: [],
                tools: [mockTool]
            };

            registry.setRequest(requestId, mockRequest);

            const result = await registry.toolCall(requestId, toolId, '{}');

            expect(result).to.be.an('object');
            expect(isToolCallContent(result)).to.be.true;
            expect(hasToolCallError(result as ToolCallContent)).to.be.true;
            if (isToolCallContent(result)) {
                const resultErrorMessage = getFirstErrorMessage(result);
                expect(resultErrorMessage).to.include(`Error executing tool '${toolId}': ${errorMessage}`);
            }
        });

        it('should handle tool handler with no tools array', async () => {
            const requestId = 'test-request-id';
            const mockRequest: LanguageModelRequest = {
                messages: []
                // No tools property
            };

            registry.setRequest(requestId, mockRequest);

            const result = await registry.toolCall(requestId, 'any-tool', '{}');

            expect(result).to.be.an('object');
            expect(isToolCallContent(result)).to.be.true;
            expect(hasToolNotAvailableError(result as ToolCallContent)).to.be.true;
            if (isToolCallContent(result)) {
                const resultErrorMessage = getFirstErrorMessage(result);
                expect(resultErrorMessage).to.include('Tool \'any-tool\' not found in the available tools for this request');
            }
        });

        it('should handle tool handler with empty tools array', async () => {
            const requestId = 'test-request-id';
            const mockRequest: LanguageModelRequest = {
                messages: [],
                tools: []
            };

            registry.setRequest(requestId, mockRequest);

            const result = await registry.toolCall(requestId, 'any-tool', '{}');

            expect(result).to.be.an('object');
            expect(isToolCallContent(result)).to.be.true;
            expect(hasToolNotAvailableError(result as ToolCallContent)).to.be.true;
            if (isToolCallContent(result)) {
                const resultErrorMessage = getFirstErrorMessage(result);
                expect(resultErrorMessage).to.include('Tool \'any-tool\' not found in the available tools for this request');
            }
        });
    });
});
