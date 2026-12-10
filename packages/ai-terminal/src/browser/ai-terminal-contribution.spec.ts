// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH and others.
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
import { ILogger, QuickInputService, QuickPickItem } from '@theia/core';
import { AIVariableContext, AIVariableResolutionRequest } from '@theia/ai-core';
import { Container } from '@theia/core/shared/inversify';
import { TerminalService } from '@theia/terminal/lib/browser/base/terminal-service';
import { TerminalBlock, TerminalWidget } from '@theia/terminal/lib/browser/base/terminal-widget';
import { AiTerminalCommandBlockVariableContribution, TerminalBlockReference } from './ai-terminal-command-block-variable.js';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';

function createMockTerminal(overrides: Partial<{
    id: string;
    bufferLines: string[];
    commandHistory: TerminalBlock[];
}>): TerminalWidget {
    const { id = 'terminal-0', bufferLines = [], commandHistory } = overrides;
    return {
        id,
        title: { label: id },
        buffer: {
            length: bufferLines.length,
            getLines: (start: number, length: number) => bufferLines.slice(start, start + length),
        },
        commandHistoryState: commandHistory !== undefined
            ? { commandHistory }
            : undefined,
    } as unknown as TerminalWidget;
}

function createRequest(arg?: string): AIVariableResolutionRequest {
    return {
        variable: { id: 'ai-terminal:terminal-command-block', name: 'terminalCommand', description: '' },
        arg,
    };
}

const mockContext: AIVariableContext = {};

describe('AiTerminalCommandBlockVariableContribution.resolve()', () => {
    let mockTerminalService: {
        lastUsedTerminal: TerminalWidget | undefined;
        all: TerminalWidget[];
        getById: (id: string) => TerminalWidget | undefined;
    };
    let pick: (items: QuickPickItem[]) => Promise<QuickPickItem | undefined>;
    let contribution: AiTerminalCommandBlockVariableContribution;

    beforeEach(() => {
        const container = new Container();

        mockTerminalService = {
            lastUsedTerminal: createMockTerminal({
                commandHistory: [
                    { id: 'block-ls', command: 'ls', output: 'file1\nfile2' },
                    { id: 'block-pwd', command: 'pwd', output: '/home/user' },
                    { id: 'block-echo', command: 'echo hello world', output: 'hello world' },
                ]
            }),
            all: [],
            getById: id => mockTerminalService.all.find(terminal => terminal.id === id)
        };
        mockTerminalService.all = [mockTerminalService.lastUsedTerminal!];
        pick = async items => items[0];

        container.bind(TerminalService).toConstantValue(mockTerminalService as unknown as TerminalService);
        container.bind(QuickInputService).toConstantValue({
            showQuickPick: (items: QuickPickItem[]) => pick(items)
        } as unknown as QuickInputService);
        container.bind(ILogger).to(MockLogger).inSingletonScope();
        container.bind(AiTerminalCommandBlockVariableContribution).toSelf();
        contribution = container.get(AiTerminalCommandBlockVariableContribution);
    });

    it('returns undefined when there is no last used terminal', async () => {
        mockTerminalService.lastUsedTerminal = undefined;
        const result = await contribution.resolve(createRequest(), mockContext);
        expect(result).to.be.undefined;
    });

    it('returns the last command when no parameter is passed', async () => {
        const result = await contribution.resolve(createRequest(), mockContext);
        expect(result?.value).to.equal('### Terminal Command:\necho hello world\n\n### Terminal Output:\nhello world');
    });

    it('returns the last command when the input is an empty or white space only string', async () => {
        const emptyStringResult = await contribution.resolve(createRequest(''), mockContext);
        const whiteSpaceResult = await contribution.resolve(createRequest('   '), mockContext);
        expect(emptyStringResult?.value).to.equal('### Terminal Command:\necho hello world\n\n### Terminal Output:\nhello world');
        expect(whiteSpaceResult?.value).to.equal('### Terminal Command:\necho hello world\n\n### Terminal Output:\nhello world');
    });

    it('returns the correct command according to the argument', async () => {
        const result = await contribution.resolve(createRequest('1'), mockContext);
        expect(result?.value).to.equal('### Terminal Command:\npwd\n\n### Terminal Output:\n/home/user');
    });

    it('returns the last 50 lines of the terminal when terminal history is not enabled', async () => {
        mockTerminalService.lastUsedTerminal = createMockTerminal({
            bufferLines: ['ls', 'file1\nfile2', 'pwd', '/home/user']
        });
        const result = await contribution.resolve(createRequest(), mockContext);
        expect(result?.value).to.equal('ls\nfile1\nfile2\npwd\n/home/user');
    });

    it('returns undefined when the terminal history is empty', async () => {
        mockTerminalService.lastUsedTerminal = createMockTerminal({
            commandHistory: []
        });
        const result = await contribution.resolve(createRequest(), mockContext);
        expect(result).to.be.undefined;
    });

    it('returns undefined when the input is not a number', async () => {
        const result = await contribution.resolve(createRequest('one'), mockContext);
        expect(result).to.be.undefined;
    });

    it('returns undefined when the input is not an integer', async () => {
        const result = await contribution.resolve(createRequest('1.5'), mockContext);
        expect(result).to.be.undefined;
    });

    it('returns undefined when terminal history is not enabled and the buffer is empty', async () => {
        mockTerminalService.lastUsedTerminal = createMockTerminal({});
        const result = await contribution.resolve(createRequest(), mockContext);
        expect(result).to.be.undefined;
    });

    it('returns undefined when the input is a negative integer', async () => {
        const result = await contribution.resolve(createRequest('-1'), mockContext);
        expect(result).to.be.undefined;
    });

    it('returns undefined when the input index is out of bounds', async () => {
        const result = await contribution.resolve(createRequest('10'), mockContext);
        expect(result).to.be.undefined;
    });

    it('resolves the selected terminal even when another terminal is last used', async () => {
        const request = createRequest(TerminalBlockReference.createArgString({ terminalId: 'terminal-0', blockId: 'block-pwd' }));
        mockTerminalService.lastUsedTerminal = createMockTerminal({
            id: 'terminal-1', commandHistory: [{ id: 'other', command: 'wrong', output: 'wrong' }]
        });
        const result = await contribution.resolve(request, mockContext);
        expect(result?.value).to.equal('### Terminal Command:\npwd\n\n### Terminal Output:\n/home/user');
    });

    it('can resolve an explicit reference without a last-used terminal', async () => {
        mockTerminalService.lastUsedTerminal = undefined;
        const result = await contribution.resolve(createRequest('terminal-0/block-pwd'), mockContext);
        expect(result?.value).to.equal('### Terminal Command:\npwd\n\n### Terminal Output:\n/home/user');
    });

    it('keeps targeting the same block after history shifts', async () => {
        const request = createRequest('terminal-0/block-pwd');
        mockTerminalService.all[0].commandHistoryState!.commandHistory.shift();
        const result = await contribution.resolve(request, mockContext);
        expect(result?.value).to.equal('### Terminal Command:\npwd\n\n### Terminal Output:\n/home/user');
    });

    it('does not fall back when the terminal has closed', async () => {
        mockTerminalService.all = [];
        const result = await contribution.resolve(createRequest('terminal-0/block-pwd'), mockContext);
        expect(result).to.be.undefined;
    });

    it('does not fall back when the selected block has been trimmed', async () => {
        mockTerminalService.all[0].commandHistoryState!.commandHistory.splice(1, 1);
        const result = await contribution.resolve(createRequest('terminal-0/block-pwd'), mockContext);
        expect(result).to.be.undefined;
    });

    it('does not fall back to buffer text for an explicit block reference', async () => {
        mockTerminalService.all = [createMockTerminal({ bufferLines: ['unrelated output'] })];
        const result = await contribution.resolve(createRequest('terminal-0/block-pwd'), mockContext);
        expect(result).to.be.undefined;
    });

    it('logs malformed references and returns undefined', async () => {
        const logger = new MockLogger();
        const warnings: unknown[] = [];
        logger.warn = (...args) => { warnings.push(args); return Promise.resolve(); };
        Object.assign(contribution, { logger });
        for (const arg of ['invalid', '/block-pwd', 'terminal-0/', ' /block-pwd', 'terminal-0/ ']) {
            expect(await contribution.resolve(createRequest(arg), mockContext)).to.be.undefined;
        }
        expect(warnings).to.have.length(5);
    });

    it('picks a terminal and block and returns a stable reference', async () => {
        const other = createMockTerminal({ id: 'terminal-1', commandHistory: [{ id: 'other', command: 'echo other', output: 'other' }] });
        mockTerminalService.all.push(other);
        let step = 0;
        pick = async items => {
            if (step++ === 0) {
                expect(items.map(item => item.label)).to.deep.equal(['terminal-0', 'terminal-1']);
                return items[1];
            }
            expect(items[0].label).to.equal('echo other');
            expect(items[0].description).to.equal('other');
            return items[0];
        };
        const arg = await contribution['pickCommandBlock']();
        expect(arg).to.equal('terminal-1/other');
        expect(TerminalBlockReference.parseArg(arg!)).to.deep.equal({ terminalId: 'terminal-1', blockId: 'other' });
    });

    it('attaches nothing when terminal selection is cancelled', async () => {
        pick = async () => undefined;
        expect(await contribution['pickCommandBlock']()).to.be.undefined;
    });

    it('attaches nothing when block selection is cancelled', async () => {
        let step = 0;
        pick = async items => step++ === 0 ? items[0] : undefined;
        expect(await contribution['pickCommandBlock']()).to.be.undefined;
    });

    it('does not open a picker when there are no available blocks', async () => {
        mockTerminalService.all = [createMockTerminal({ commandHistory: [] }), createMockTerminal({})];
        pick = async () => { throw new Error('No picker should open'); };
        expect(await contribution['pickCommandBlock']()).to.be.undefined;
    });

});

describe('TerminalBlockReference', () => {
    it('round-trips terminal and block IDs', () => {
        const reference = { terminalId: 'terminal-0', blockId: '42' };
        const arg = TerminalBlockReference.createArgString(reference);
        expect(arg).to.equal('terminal-0/42');
        expect(TerminalBlockReference.parseArg(arg)).to.deep.equal(reference);
    });

    it('handles terminal IDs containing slashes using the last separator', () => {
        const reference = { terminalId: 'group/terminal-0', blockId: '42' };
        expect(TerminalBlockReference.parseArg(TerminalBlockReference.createArgString(reference))).to.deep.equal(reference);
    });

    for (const arg of ['', 'invalid', '/', '/42', 'terminal-0/', ' /42', 'terminal-0/ ']) {
        it(`returns undefined for an invalid reference: ${arg}`, () => {
            expect(TerminalBlockReference.parseArg(arg)).to.be.undefined;
        });
    }
});
