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

import 'reflect-metadata';

import { expect } from 'chai';
import { Container } from 'inversify';
import { CustomAgentDescription, PromptService, PromptServiceImpl } from './prompt-service.js';
import { DefaultAIVariableService, AIVariableService } from './variable-service.js';
import { ToolInvocationRegistry } from './tool-invocation-registry.js';
import { ToolRequest } from './language-model.js';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { Emitter, ILogger, Logger } from '@theia/core';
import { AISettingsService } from './settings-service.js';
import * as sinon from 'sinon';

describe('PromptService', () => {
    let promptService: PromptService;

    beforeEach(() => {
        const container = new Container();
        container.bind<PromptService>(PromptService).to(PromptServiceImpl).inSingletonScope();
        const logger = sinon.createStubInstance(Logger);

        const variableService = new DefaultAIVariableService({ getContributions: () => [] });
        (variableService as unknown as Record<string, unknown>)['logger'] = logger;
        const nameVariable = { id: 'test', name: 'name', description: 'Test name ' };
        variableService.registerResolver(nameVariable, {
            canResolve: () => 100,
            resolve: async () => ({ variable: nameVariable, value: 'Jane' })
        });
        container.bind<AIVariableService>(AIVariableService).toConstantValue(variableService);
        container.bind<ILogger>(ILogger).toConstantValue(new MockLogger);

        promptService = container.get<PromptService>(PromptService);
        promptService.addBuiltInPromptFragment({ id: '1', template: 'Hello, {{name}}!' });
        promptService.addBuiltInPromptFragment({ id: '2', template: 'Goodbye, {{name}}!' });
        promptService.addBuiltInPromptFragment({ id: '3', template: 'Ciao, {{invalid}}!' });
        promptService.addBuiltInPromptFragment({ id: '8', template: 'Hello, {{{name}}}' });
    });

    it('should successfully initialize and retrieve built-in prompt fragments', () => {
        const allPrompts = promptService.getActivePromptFragments();
        expect(allPrompts.find(prompt => prompt.id === '1')!.template).to.equal('Hello, {{name}}!');
        expect(allPrompts.find(prompt => prompt.id === '2')!.template).to.equal('Goodbye, {{name}}!');
        expect(allPrompts.find(prompt => prompt.id === '3')!.template).to.equal('Ciao, {{invalid}}!');
        expect(allPrompts.find(prompt => prompt.id === '8')!.template).to.equal('Hello, {{{name}}}');
    });

    it('should retrieve raw prompt fragment by id', () => {
        const rawPrompt = promptService.getRawPromptFragment('1');
        expect(rawPrompt?.template).to.equal('Hello, {{name}}!');
    });

    it('should format prompt fragment with provided arguments', async () => {
        const formattedPrompt = await promptService.getResolvedPromptFragment('1', { name: 'John' });
        expect(formattedPrompt?.text).to.equal('Hello, John!');
    });

    it('should store a new prompt fragment', () => {
        promptService.addBuiltInPromptFragment({ id: '3', template: 'Welcome, {{name}}!' });
        const newPrompt = promptService.getRawPromptFragment('3');
        expect(newPrompt?.template).to.equal('Welcome, {{name}}!');
    });

    it('should replace variable placeholders with provided arguments', async () => {
        const prompt = await promptService.getResolvedPromptFragment('1', { name: 'John' });
        expect(prompt?.text).to.equal('Hello, John!');
    });

    it('should use variable service to resolve placeholders when argument values are not provided', async () => {
        const prompt = await promptService.getResolvedPromptFragment('1');
        expect(prompt?.text).to.equal('Hello, Jane!');
    });

    it('should return the prompt fragment even if there are no valid replacements', async () => {
        const prompt = await promptService.getResolvedPromptFragment('3');
        expect(prompt?.text).to.equal('Ciao, {{invalid}}!');
    });

    it('should insert argument values literally without expanding replacement patterns', async () => {
        const value = "echo $$ $' $& $`";
        const prompt = await promptService.getResolvedPromptFragment('1', { name: value });
        expect(prompt?.text).to.equal(`Hello, ${value}!`);
    });

    it('should return undefined if the prompt fragment id is not found', async () => {
        const prompt = await promptService.getResolvedPromptFragment('4');
        expect(prompt).to.be.undefined;
    });

    it('should ignore whitespace in variables', async () => {
        promptService.addBuiltInPromptFragment({ id: '4', template: 'Hello, {{name }}!' });
        promptService.addBuiltInPromptFragment({ id: '5', template: 'Hello, {{ name}}!' });
        promptService.addBuiltInPromptFragment({ id: '6', template: 'Hello, {{ name }}!' });
        promptService.addBuiltInPromptFragment({ id: '7', template: 'Hello, {{       name           }}!' });
        for (let i = 4; i <= 7; i++) {
            const prompt = await promptService.getResolvedPromptFragment(`${i}`, { name: 'John' });
            expect(prompt?.text).to.equal('Hello, John!');
        }
    });

    it('should retrieve raw prompt fragment by id (three bracket)', () => {
        const rawPrompt = promptService.getRawPromptFragment('8');
        expect(rawPrompt?.template).to.equal('Hello, {{{name}}}');
    });

    it('should correctly replace variables (three brackets)', async () => {
        const formattedPrompt = await promptService.getResolvedPromptFragment('8');
        expect(formattedPrompt?.text).to.equal('Hello, Jane');
    });

    it('should ignore whitespace in variables (three bracket)', async () => {
        promptService.addBuiltInPromptFragment({ id: '9', template: 'Hello, {{{name }}}' });
        promptService.addBuiltInPromptFragment({ id: '10', template: 'Hello, {{{ name}}}' });
        promptService.addBuiltInPromptFragment({ id: '11', template: 'Hello, {{{ name }}}' });
        promptService.addBuiltInPromptFragment({ id: '12', template: 'Hello, {{{       name           }}}' });
        for (let i = 9; i <= 12; i++) {
            const prompt = await promptService.getResolvedPromptFragment(`${i}`, { name: 'John' });
            expect(prompt?.text).to.equal('Hello, John');
        }
    });

    it('should ignore invalid prompts with unmatched brackets', async () => {
        promptService.addBuiltInPromptFragment({ id: '9', template: 'Hello, {{name' });
        promptService.addBuiltInPromptFragment({ id: '10', template: 'Hello, {{{name' });
        promptService.addBuiltInPromptFragment({ id: '11', template: 'Hello, name}}}}' });
        const prompt1 = await promptService.getResolvedPromptFragment('9', { name: 'John' });
        expect(prompt1?.text).to.equal('Hello, {{name'); // Not matching due to missing closing brackets
        const prompt2 = await promptService.getResolvedPromptFragment('10', { name: 'John' });
        expect(prompt2?.text).to.equal('Hello, {{{name'); // Matches pattern due to valid three-start-two-end brackets
        const prompt3 = await promptService.getResolvedPromptFragment('11', { name: 'John' });
        expect(prompt3?.text).to.equal('Hello, name}}}}'); // Extra closing bracket, does not match cleanly
    });

    it('should handle a mixture of two and three brackets correctly', async () => {
        promptService.addBuiltInPromptFragment({ id: '12', template: 'Hi, {{name}}}' });            // (invalid)
        promptService.addBuiltInPromptFragment({ id: '13', template: 'Hello, {{{name}}' });         // (invalid)
        promptService.addBuiltInPromptFragment({ id: '14', template: 'Greetings, {{{name}}}}' });   // (invalid)
        promptService.addBuiltInPromptFragment({ id: '15', template: 'Bye, {{{{name}}}' });         // (invalid)
        promptService.addBuiltInPromptFragment({ id: '16', template: 'Ciao, {{{{name}}}}' });       // (invalid)
        promptService.addBuiltInPromptFragment({ id: '17', template: 'Hi, {{name}}! {{{name}}}' }); // Mixed valid patterns

        const prompt12 = await promptService.getResolvedPromptFragment('12', { name: 'John' });
        expect(prompt12?.text).to.equal('Hi, {{name}}}');

        const prompt13 = await promptService.getResolvedPromptFragment('13', { name: 'John' });
        expect(prompt13?.text).to.equal('Hello, {{{name}}');

        const prompt14 = await promptService.getResolvedPromptFragment('14', { name: 'John' });
        expect(prompt14?.text).to.equal('Greetings, {{{name}}}}');

        const prompt15 = await promptService.getResolvedPromptFragment('15', { name: 'John' });
        expect(prompt15?.text).to.equal('Bye, {{{{name}}}');

        const prompt16 = await promptService.getResolvedPromptFragment('16', { name: 'John' });
        expect(prompt16?.text).to.equal('Ciao, {{{{name}}}}');

        const prompt17 = await promptService.getResolvedPromptFragment('17', { name: 'John' });
        expect(prompt17?.text).to.equal('Hi, John! John');
    });

    it('should strip single-line comments at the start of the template', () => {
        promptService.addBuiltInPromptFragment({ id: 'comment-basic', template: '{{!-- Comment --}}Hello, {{name}}!' });
        const prompt = promptService.getPromptFragment('comment-basic');
        expect(prompt?.template).to.equal('Hello, {{name}}!');
    });

    it('should remove line break after first-line comment', () => {
        promptService.addBuiltInPromptFragment({ id: 'comment-line-break', template: '{{!-- Comment --}}\nHello, {{name}}!' });
        const prompt = promptService.getPromptFragment('comment-line-break');
        expect(prompt?.template).to.equal('Hello, {{name}}!');
    });

    it('should strip multiline comments at the start of the template', () => {
        promptService.addBuiltInPromptFragment({ id: 'comment-multiline', template: '{{!--\nMultiline comment\n--}}\nGoodbye, {{name}}!' });
        const prompt = promptService.getPromptFragment('comment-multiline');
        expect(prompt?.template).to.equal('Goodbye, {{name}}!');
    });

    it('should not strip comments not in the first line', () => {
        promptService.addBuiltInPromptFragment({ id: 'comment-second-line', template: 'Hello, {{name}}!\n{{!-- Comment --}}' });
        const prompt = promptService.getPromptFragment('comment-second-line');
        expect(prompt?.template).to.equal('Hello, {{name}}!\n{{!-- Comment --}}');
    });

    it('should treat unclosed comments as regular text', () => {
        promptService.addBuiltInPromptFragment({ id: 'comment-unclosed', template: '{{!-- Unclosed comment' });
        const prompt = promptService.getPromptFragment('comment-unclosed');
        expect(prompt?.template).to.equal('{{!-- Unclosed comment');
    });

    it('should treat standalone closing delimiters as regular text', () => {
        promptService.addBuiltInPromptFragment({ id: 'comment-standalone', template: '--}} Hello, {{name}}!' });
        const prompt = promptService.getPromptFragment('comment-standalone');
        expect(prompt?.template).to.equal('--}} Hello, {{name}}!');
    });

    it('should handle nested comments and stop at the first closing tag', () => {
        promptService.addBuiltInPromptFragment({ id: 'nested-comment', template: '{{!-- {{!-- Nested comment --}} --}}text' });
        const prompt = promptService.getPromptFragment('nested-comment');
        expect(prompt?.template).to.equal('--}}text');
    });

    it('should handle templates with only comments', () => {
        promptService.addBuiltInPromptFragment({ id: 'comment-only', template: '{{!-- Only comments --}}' });
        const prompt = promptService.getPromptFragment('comment-only');
        expect(prompt?.template).to.equal('');
    });

    it('should handle mixed delimiters on the same line', () => {
        promptService.addBuiltInPromptFragment({ id: 'comment-mixed', template: '{{!-- Unclosed comment --}}' });
        const prompt = promptService.getPromptFragment('comment-mixed');
        expect(prompt?.template).to.equal('');
    });

    it('should resolve variables after stripping single-line comments', async () => {
        promptService.addBuiltInPromptFragment({ id: 'comment-resolve', template: '{{!-- Comment --}}Hello, {{name}}!' });
        const prompt = await promptService.getResolvedPromptFragment('comment-resolve', { name: 'John' });
        expect(prompt?.text).to.equal('Hello, John!');
    });

    it('should resolve variables in multiline templates with comments', async () => {
        promptService.addBuiltInPromptFragment({ id: 'comment-multiline-vars', template: '{{!--\nMultiline comment\n--}}\nHello, {{name}}!' });
        const prompt = await promptService.getResolvedPromptFragment('comment-multiline-vars', { name: 'John' });
        expect(prompt?.text).to.equal('Hello, John!');
    });

    it('should resolve variables with standalone closing delimiters', async () => {
        promptService.addBuiltInPromptFragment({ id: 'comment-standalone-vars', template: '--}} Hello, {{name}}!' });
        const prompt = await promptService.getResolvedPromptFragment('comment-standalone-vars', { name: 'John' });
        expect(prompt?.text).to.equal('--}} Hello, John!');
    });

    it('should treat unclosed comments as text and resolve variables', async () => {
        promptService.addBuiltInPromptFragment({ id: 'comment-unclosed-vars', template: '{{!-- Unclosed comment\nHello, {{name}}!' });
        const prompt = await promptService.getResolvedPromptFragment('comment-unclosed-vars', { name: 'John' });
        expect(prompt?.text).to.equal('{{!-- Unclosed comment\nHello, John!');
    });

    it('should handle templates with mixed comments and variables', async () => {
        promptService.addBuiltInPromptFragment(
            { id: 'comment-mixed-vars', template: '{{!-- Comment --}}Hi, {{name}}! {{!-- Another comment --}}' });
        const prompt = await promptService.getResolvedPromptFragment('comment-mixed-vars', { name: 'John' });
        expect(prompt?.text).to.equal('Hi, John! {{!-- Another comment --}}');
    });

    it('should return all variant IDs of a given prompt', () => {
        promptService.addBuiltInPromptFragment({
            id: 'variant1',
            template: 'Variant 1',
        }, 'systemPrompt'
        );
        promptService.addBuiltInPromptFragment({
            id: 'variant2',
            template: 'Variant 2',
        }, 'systemPrompt'
        );
        promptService.addBuiltInPromptFragment({
            id: 'variant3',
            template: 'Variant 3',
        }, 'systemPrompt'
        );

        const variantIds = promptService.getVariantIds('systemPrompt');
        expect(variantIds).to.deep.equal(['variant1', 'variant2', 'variant3']);
    });

    it('should return an empty array if no variants exist for a given prompt', () => {
        promptService.addBuiltInPromptFragment({ id: 'main', template: 'Main template' });

        const variantIds = promptService.getVariantIds('main');
        expect(variantIds).to.deep.equal([]);
    });

    it('should return an empty array if the main prompt ID does not exist', () => {
        const variantIds = promptService.getVariantIds('nonExistent');
        expect(variantIds).to.deep.equal([]);
    });

    it('should not influence prompts without variants when other prompts have variants', () => {
        promptService.addBuiltInPromptFragment({ id: 'variant1', template: 'Variant 1' }, 'systemPromptWithVariants', true);
        promptService.addBuiltInPromptFragment({ id: 'promptFragmentWithoutVariants', template: 'template without variants' });

        promptService.addBuiltInPromptFragment({
            id: 'variant2',
            template: 'Variant 2',
        }, 'systemPromptWithVariants'
        );

        const systemPromptWithVariants = promptService.getVariantIds('systemPromptWithVariants');
        const promptFragmentWithoutVariants = promptService.getVariantIds('promptFragmentWithoutVariants');

        expect(systemPromptWithVariants).to.deep.equal(['variant1', 'variant2']);
        expect(promptFragmentWithoutVariants).to.deep.equal([]);
    });

    it('should resolve function references within resolved variable replacements', async () => {
        // Mock the tool invocation registry
        const toolInvocationRegistry = {
            getFunction: sinon.stub()
        };

        // Create a test tool request that will be returned by the registry
        const testFunction: ToolRequest = {
            id: 'testFunction',
            name: 'Test Function',
            description: 'A test function',
            parameters: {
                type: 'object',
                properties: {
                    param1: {
                        type: 'string',
                        description: 'Test parameter'
                    }
                }
            },
            providerName: 'test-provider',
            handler: sinon.stub()
        };
        toolInvocationRegistry.getFunction.withArgs('testFunction').returns(testFunction);

        // Create a container with our mocked registry
        const container = new Container();
        container.bind<PromptService>(PromptService).to(PromptServiceImpl).inSingletonScope();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        container.bind<ToolInvocationRegistry>(ToolInvocationRegistry).toConstantValue(toolInvocationRegistry as any);

        // Set up a variable service that returns a fragment with a function reference
        const variableService = new DefaultAIVariableService({ getContributions: () => [] });
        (variableService as unknown as Record<string, unknown>)['logger'] = sinon.createStubInstance(Logger);
        const fragmentVariable = { id: 'test', name: 'fragment', description: 'Test fragment with function' };
        variableService.registerResolver(fragmentVariable, {
            canResolve: () => 100,
            resolve: async () => ({
                variable: fragmentVariable,
                value: 'This fragment contains a function reference: ~{testFunction}'
            })
        });
        container.bind<AIVariableService>(AIVariableService).toConstantValue(variableService);
        container.bind<ILogger>(ILogger).toConstantValue(new MockLogger);

        const testPromptService = container.get<PromptService>(PromptService);
        testPromptService.addBuiltInPromptFragment({ id: 'testPrompt', template: 'Template with fragment: {{fragment}}' });

        // Get the resolved prompt
        const resolvedPrompt = await testPromptService.getResolvedPromptFragment('testPrompt');

        // Verify that the function was resolved
        expect(resolvedPrompt).to.not.be.undefined;
        expect(resolvedPrompt?.text).to.include('This fragment contains a function reference:');
        expect(resolvedPrompt?.text).to.not.include('~{testFunction}');

        // Verify that the function description was added to functionDescriptions
        expect(resolvedPrompt?.functionDescriptions?.size).to.equal(1);
        expect(resolvedPrompt?.functionDescriptions?.get('testFunction')).to.deep.equal(testFunction);

        // Verify that the tool invocation registry was called
        expect(toolInvocationRegistry.getFunction.calledWith('testFunction')).to.be.true;

        // The reference was not deferred, so deferredFunctionIds should be undefined
        expect(resolvedPrompt?.deferredFunctionIds).to.be.undefined;
    });

    it('should mark functions referenced with the `?` prefix as deferred', async () => {
        const toolInvocationRegistry = {
            getFunction: sinon.stub()
        };

        const eagerTool: ToolRequest = {
            id: 'eagerTool',
            name: 'Eager Tool',
            parameters: { type: 'object', properties: {} },
            handler: sinon.stub()
        };
        const deferredTool: ToolRequest = {
            id: 'deferredTool',
            name: 'Deferred Tool',
            parameters: { type: 'object', properties: {} },
            handler: sinon.stub()
        };
        toolInvocationRegistry.getFunction.withArgs('eagerTool').returns(eagerTool);
        toolInvocationRegistry.getFunction.withArgs('deferredTool').returns(deferredTool);

        const container = new Container();
        container.bind<PromptService>(PromptService).to(PromptServiceImpl).inSingletonScope();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        container.bind<ToolInvocationRegistry>(ToolInvocationRegistry).toConstantValue(toolInvocationRegistry as any);

        const variableService = new DefaultAIVariableService({ getContributions: () => [] });
        container.bind<AIVariableService>(AIVariableService).toConstantValue(variableService);
        container.bind<ILogger>(ILogger).toConstantValue(new MockLogger);

        const testPromptService = container.get<PromptService>(PromptService);
        testPromptService.addBuiltInPromptFragment({
            id: 'mixed',
            template: 'Use ~{eagerTool} eagerly and ~{?deferredTool} on demand.'
        });

        const resolvedPrompt = await testPromptService.getResolvedPromptFragment('mixed');

        expect(resolvedPrompt).to.not.be.undefined;
        expect(resolvedPrompt?.functionDescriptions?.size).to.equal(2);
        expect(resolvedPrompt?.functionDescriptions?.get('eagerTool')).to.deep.equal(eagerTool);
        expect(resolvedPrompt?.functionDescriptions?.get('deferredTool')).to.deep.equal(deferredTool);

        expect(resolvedPrompt?.deferredFunctionIds).to.not.be.undefined;
        expect(resolvedPrompt?.deferredFunctionIds?.size).to.equal(1);
        expect(resolvedPrompt?.deferredFunctionIds?.has('deferredTool')).to.be.true;
        expect(resolvedPrompt?.deferredFunctionIds?.has('eagerTool')).to.be.false;

        // The deferred marker should be stripped from the resolved text
        expect(resolvedPrompt?.text).to.not.include('~{eagerTool}');
        expect(resolvedPrompt?.text).to.not.include('~{?deferredTool}');
    });

    // ===== Command Tests =====

    describe('Command Management', () => {
        it('getCommands() returns only fragments with isCommand=true', () => {
            promptService.addBuiltInPromptFragment({
                id: 'cmd1',
                template: 'Command 1',
                isCommand: true,
                commandName: 'cmd1'
            });
            promptService.addBuiltInPromptFragment({
                id: 'normal',
                template: 'Normal prompt'
            });
            promptService.addBuiltInPromptFragment({
                id: 'cmd2',
                template: 'Command 2',
                isCommand: true,
                commandName: 'cmd2'
            });

            const commands = promptService.getCommands();
            expect(commands.length).to.equal(2);
            expect(commands.map(c => c.id)).to.include('cmd1');
            expect(commands.map(c => c.id)).to.include('cmd2');
            expect(commands.map(c => c.id)).to.not.include('normal');
        });

        it('getCommands(agentId) filters by commandAgents array', () => {
            promptService.addBuiltInPromptFragment({
                id: 'cmd-universal',
                template: 'Universal command',
                isCommand: true,
                commandName: 'universal',
                commandAgents: ['Universal']
            });
            promptService.addBuiltInPromptFragment({
                id: 'cmd-specific',
                template: 'Specific command',
                isCommand: true,
                commandName: 'specific',
                commandAgents: ['SpecificAgent']
            });

            const universalCommands = promptService.getCommands('Universal');
            expect(universalCommands.length).to.equal(1);
            expect(universalCommands[0].id).to.equal('cmd-universal');

            const specificCommands = promptService.getCommands('SpecificAgent');
            expect(specificCommands.length).to.equal(1);
            expect(specificCommands[0].id).to.equal('cmd-specific');
        });

        it('getCommands(agentId) includes commands without commandAgents', () => {
            promptService.addBuiltInPromptFragment({
                id: 'cmd-all',
                template: 'Available for all',
                isCommand: true,
                commandName: 'all'
                // No commandAgents means available for all
            });
            promptService.addBuiltInPromptFragment({
                id: 'cmd-specific',
                template: 'Specific command',
                isCommand: true,
                commandName: 'specific',
                commandAgents: ['Universal']
            });

            const commands = promptService.getCommands('SomeOtherAgent');
            expect(commands.length).to.equal(1);
            expect(commands[0].id).to.equal('cmd-all');
        });

        it('getCommands(agentId) prefers a command for the agent over a command with the same name for all agents', () => {
            promptService.addBuiltInPromptFragment({
                id: 'cmd-all',
                template: 'For all',
                isCommand: true,
                commandName: 'same'
            });
            promptService.addBuiltInPromptFragment({
                id: 'cmd-specific',
                template: 'For one',
                isCommand: true,
                commandName: 'same',
                commandAgents: ['SpecificAgent']
            });

            expect(promptService.getCommands('SpecificAgent').map(command => command.id)).to.deep.equal(['cmd-specific']);
            expect(promptService.getCommands('OtherAgent').map(command => command.id)).to.deep.equal(['cmd-all']);
            expect(promptService.getCommands().map(command => command.id)).to.have.members(['cmd-all', 'cmd-specific']);
        });

        it('getPromptFragmentByCommandName(name, agentId) uses the same rule as getCommands(agentId)', () => {
            promptService.addBuiltInPromptFragment({ id: 'cmd-all', template: 'For all', isCommand: true, commandName: 'same' });
            promptService.addBuiltInPromptFragment({ id: 'cmd-specific', template: 'For one', isCommand: true, commandName: 'same', commandAgents: ['SpecificAgent'] });
            promptService.addBuiltInPromptFragment({ id: 'cmd-other', template: 'For other', isCommand: true, commandName: 'only-other', commandAgents: ['OtherAgent'] });

            expect(promptService.getPromptFragmentByCommandName('same', 'SpecificAgent')?.id).to.equal('cmd-specific');
            expect(promptService.getPromptFragmentByCommandName('same', 'OtherAgent')?.id).to.equal('cmd-all');
            expect(promptService.getPromptFragmentByCommandName('only-other', 'SpecificAgent')).to.equal(undefined);
            // Without an agent, the lookup does not change: the first match
            expect(promptService.getPromptFragmentByCommandName('same')?.id).to.equal('cmd-all');
        });

        it('getCommands() returns empty array when no commands registered', () => {
            promptService.addBuiltInPromptFragment({
                id: 'normal1',
                template: 'Normal prompt 1'
            });
            promptService.addBuiltInPromptFragment({
                id: 'normal2',
                template: 'Normal prompt 2'
            });

            const commands = promptService.getCommands();
            expect(commands.length).to.equal(0);
        });

        it('command metadata preserved through registration', () => {
            promptService.addBuiltInPromptFragment({
                id: 'test-cmd',
                template: 'Test command',
                isCommand: true,
                commandName: 'test',
                commandDescription: 'A test command',
                commandArgumentHint: '<arg>',
                commandAgents: ['Agent1', 'Agent2']
            });

            const commands = promptService.getCommands();
            expect(commands.length).to.equal(1);
            const cmd = commands[0];
            expect(cmd.isCommand).to.be.true;
            expect(cmd.commandName).to.equal('test');
            expect(cmd.commandDescription).to.equal('A test command');
            expect(cmd.commandArgumentHint).to.equal('<arg>');
            expect(cmd.commandAgents).to.deep.equal(['Agent1', 'Agent2']);
        });

        it('getFragmentByCommandName finds fragment by command name', () => {
            promptService.addBuiltInPromptFragment({
                id: 'sample-debug',
                template: 'Help debug: $ARGUMENTS',
                isCommand: true,
                commandName: 'debug',
                commandDescription: 'Debug an issue',
                commandArgumentHint: '<problem>'
            });

            // Should find by command name
            const fragment = promptService.getPromptFragmentByCommandName('debug');
            expect(fragment).to.not.be.undefined;
            expect(fragment?.id).to.equal('sample-debug');
            expect(fragment?.commandName).to.equal('debug');
            expect(fragment?.template).to.equal('Help debug: $ARGUMENTS');
        });

        it('getFragmentByCommandName returns undefined for non-command fragments', () => {
            promptService.addBuiltInPromptFragment({
                id: 'normal-fragment',
                template: 'Not a command'
            });

            const fragment = promptService.getPromptFragmentByCommandName('normal-fragment');
            expect(fragment).to.be.undefined;
        });

        it('getFragmentByCommandName returns undefined for non-existent command', () => {
            const fragment = promptService.getPromptFragmentByCommandName('non-existent');
            expect(fragment).to.be.undefined;
        });
    });

    describe('isKnownCommand', () => {
        it('accepts a registered command name', () => {
            promptService.addBuiltInPromptFragment({
                id: 'sample-debug',
                template: 'Help debug: $ARGUMENTS',
                isCommand: true,
                commandName: 'debug'
            });

            expect(promptService.isKnownCommand('debug')).to.be.true;
        });

        it('accepts a command fragment referenced by its id', () => {
            promptService.addBuiltInPromptFragment({
                id: 'sample-debug',
                template: 'Help debug: $ARGUMENTS',
                isCommand: true,
                commandName: 'debug'
            });

            expect(promptService.isKnownCommand('sample-debug')).to.be.true;
        });

        it('accepts the id of a fragment that is not marked as a command', () => {
            // The `prompt` variable falls back to a plain fragment lookup, so `/normal-fragment`
            // resolves and must therefore be recognized here as well.
            promptService.addBuiltInPromptFragment({
                id: 'normal-fragment',
                template: 'Not a command'
            });

            expect(promptService.isKnownCommand('normal-fragment')).to.be.true;
        });

        it('rejects unknown names', () => {
            promptService.addBuiltInPromptFragment({
                id: 'sample-debug',
                template: 'Help debug: $ARGUMENTS',
                isCommand: true,
                commandName: 'debug'
            });

            expect(promptService.isKnownCommand('home')).to.be.false;
            expect(promptService.isKnownCommand('usr')).to.be.false;
            expect(promptService.isKnownCommand('debugger')).to.be.false;
        });

        it('rejects the empty name', () => {
            expect(promptService.isKnownCommand('')).to.be.false;
        });

        it('rejects names when nothing is registered', () => {
            expect(promptService.isKnownCommand('anything')).to.be.false;
        });
    });
});

describe('CustomAgentDescription', () => {
    describe('is() type guard', () => {
        const validDescription = {
            id: 'test-agent',
            name: 'Test Agent',
            description: 'A test agent',
            prompt: 'You are a test agent',
            defaultLLM: 'gpt-4'
        };

        it('should return true for valid description with showInChat: true', () => {
            const description = { ...validDescription, showInChat: true };
            expect(CustomAgentDescription.is(description)).to.be.true;
        });

        it('should return true for valid description with showInChat: false', () => {
            const description = { ...validDescription, showInChat: false };
            expect(CustomAgentDescription.is(description)).to.be.true;
        });

        it('should return true for valid description without showInChat (backward compatibility)', () => {
            expect(CustomAgentDescription.is(validDescription)).to.be.true;
        });

        it('should return false for description with invalid showInChat type (string)', () => {
            const description = { ...validDescription, showInChat: 'true' };
            expect(CustomAgentDescription.is(description)).to.be.false;
        });

        it('should return false for description with invalid showInChat type (number)', () => {
            const description = { ...validDescription, showInChat: 1 };
            expect(CustomAgentDescription.is(description)).to.be.false;
        });

        it('should return false for null', () => {
            // eslint-disable-next-line no-null/no-null
            expect(CustomAgentDescription.is(null)).to.be.false;
        });

        it('should return false for undefined', () => {
            expect(CustomAgentDescription.is(undefined)).to.be.false;
        });

        it('should return false for missing required properties', () => {
            expect(CustomAgentDescription.is({ id: 'test' })).to.be.false;
            expect(CustomAgentDescription.is({ id: 'test', name: 'Test' })).to.be.false;
        });
    });
});

describe('PromptService variable arguments', () => {
    let promptService: PromptService;

    beforeEach(() => {
        const container = new Container();
        container.bind<PromptService>(PromptService).to(PromptServiceImpl).inSingletonScope();

        const variableService = new DefaultAIVariableService({ getContributions: () => [] });
        (variableService as unknown as Record<string, unknown>)['logger'] = sinon.createStubInstance(Logger);
        // A resolver that echoes what it was given, so that the test asserts on the split of the
        // reference into variable name and argument rather than on any resolver behaviour.
        const fileVariable = { id: 'file', name: 'file', description: 'Echoes its argument' };
        variableService.registerResolver(fileVariable, {
            canResolve: () => 100,
            resolve: async request => ({ variable: fileVariable, value: `arg=${request.arg}` })
        });
        container.bind<AIVariableService>(AIVariableService).toConstantValue(variableService);
        container.bind<ILogger>(ILogger).toConstantValue(new MockLogger);

        promptService = container.get<PromptService>(PromptService);
    });

    it('keeps the whole argument of a variable reference whose argument contains further colons', async () => {
        // Regression test: the reference used to be split with `split(':', 2)`, which truncates, so a
        // Windows path lost everything from its drive-letter colon onwards.
        promptService.addBuiltInPromptFragment({ id: 'windows-path', template: 'Read {{file:C:\\some\\path}}' });
        const prompt = await promptService.getResolvedPromptFragment('windows-path');
        expect(prompt?.text).to.equal('Read arg=C:\\some\\path');
    });

    it('keeps a single-colon argument intact', async () => {
        promptService.addBuiltInPromptFragment({ id: 'simple-arg', template: 'Read {{file:workspace/path/name.ext}}' });
        const prompt = await promptService.getResolvedPromptFragment('simple-arg');
        expect(prompt?.text).to.equal('Read arg=workspace/path/name.ext');
    });

    it('resolves a reference without an argument with an undefined argument', async () => {
        promptService.addBuiltInPromptFragment({ id: 'no-arg', template: 'Read {{file}}' });
        const prompt = await promptService.getResolvedPromptFragment('no-arg');
        expect(prompt?.text).to.equal('Read arg=undefined');
    });
});

describe('PromptService variant selection of a renamed prompt set', () => {
    it('falls back to the default variant when the selection is stored under a prompt id that no longer exists', async () => {
        const container = new Container();
        container.bind<PromptService>(PromptService).to(PromptServiceImpl).inSingletonScope();
        container.bind<AIVariableService>(AIVariableService).toConstantValue(new DefaultAIVariableService({ getContributions: () => [] }));
        container.bind<ILogger>(ILogger).toConstantValue(new MockLogger);
        // A custom agent `foo` named `Foo`, whose variant selection was stored under the old name-derived prompt id.
        const settingsService: Partial<AISettingsService> = {
            getSettings: async () => ({ foo: { selectedVariants: { 'Foo_prompt': 'concise' } } }),
            onDidChange: new Emitter<void>().event
        };
        container.bind<AISettingsService>(AISettingsService).toConstantValue(settingsService as AISettingsService);
        const promptService = container.get<PromptService>(PromptService);
        promptService.addBuiltInPromptFragment({ id: 'foo_prompt', template: 'Foo prompt' }, 'foo_prompt', true);
        promptService.addBuiltInPromptFragment({ id: 'concise', template: 'concise prompt' }, 'foo_prompt');
        // Let the settings be read in the background.
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(promptService.getSelectedVariantId('Foo_prompt')).to.equal('concise');
        expect(promptService.getEffectiveVariantId('foo_prompt')).to.equal('foo_prompt');
        expect((await promptService.getResolvedPromptFragment('foo_prompt'))?.text).to.equal('Foo prompt');
    });
});
