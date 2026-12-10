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

import {
    AIVariable, AIVariableContext, AIVariableContribution, AIVariableResolutionRequest, AIVariableResolver, AIVariableService, ResolvedAIVariable
} from '@theia/ai-core';
import { ILogger, MaybePromise, nls, QuickInputService } from '@theia/core';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { TerminalService } from '@theia/terminal/lib/browser/base/terminal-service';
import { TerminalBlock } from '@theia/terminal/lib/browser/base/terminal-widget';

export const TERMINAL_COMMAND_BLOCK: AIVariable = {
    id: 'ai-terminal:terminal-command-block',
    description: nls.localize('theia/ai/terminal/terminalCommandBlockAIVariable/description', 'Stores an executed terminal command and its corresponding output.'),
    name: 'terminalCommand',
    args: [{
        name: 'reference',
        description: nls.localize('theia/ai/terminal/terminalCommandBlockAIVariable/reference/description',
            'A terminal and command block reference (<terminalId>/<blockId>), or a legacy command history index. Defaults to the last command if not specified.'
        )
    }]
};

export interface TerminalBlockReference {
    terminalId: string;
    blockId: string;
}

export namespace TerminalBlockReference {
    export const SEPARATOR = '/';

    export function createArgString(reference: TerminalBlockReference): string {
        return `${reference.terminalId}${SEPARATOR}${reference.blockId}`;
    }

    export function parseArg(arg: string): TerminalBlockReference | undefined {
        const separatorIndex = arg.lastIndexOf(SEPARATOR);
        if (separatorIndex <= 0 || separatorIndex === arg.length - 1) {
            return undefined;
        }
        const terminalId = arg.slice(0, separatorIndex).trim();
        const blockId = arg.slice(separatorIndex + 1).trim();
        if (!terminalId || !blockId) {
            return undefined;
        }
        return { terminalId, blockId };
    }
}

@injectable()
export class AiTerminalCommandBlockVariableContribution implements AIVariableContribution, AIVariableResolver {

    @inject(TerminalService)
    protected readonly terminalService: TerminalService;

    @inject(QuickInputService)
    protected readonly quickInputService: QuickInputService;

    @inject(ILogger) @named('ai-terminal:AiTerminalCommandBlockVariableContribution')
    protected readonly logger: ILogger;

    /** Fallback line count when command history is unavailable. 50 is a heuristic. */
    protected static readonly FALLBACK_TERMINAL_LINE_COUNT = 50;

    registerVariables(service: AIVariableService): void {
        service.registerResolver(TERMINAL_COMMAND_BLOCK, this);
        service.registerArgumentPicker(TERMINAL_COMMAND_BLOCK, () => this.pickCommandBlock());
    }

    canResolve(request: AIVariableResolutionRequest, context: AIVariableContext): MaybePromise<number> {
        return request.variable.name === TERMINAL_COMMAND_BLOCK.name ? 50 : 0;
    }

    async resolve(request: AIVariableResolutionRequest, context: AIVariableContext): Promise<ResolvedAIVariable | undefined> {
        const arg = request.arg?.trim();
        if (arg && !Number.isFinite(Number(arg))) {
            const reference = TerminalBlockReference.parseArg(arg);
            if (!reference) {
                this.logger.warn(`Invalid terminal command block reference: ${request.arg}`);
                return undefined;
            }
            const selectedTerminal = this.terminalService.getById(reference.terminalId);
            const selectedBlock = selectedTerminal?.commandHistoryState?.commandHistory.find(candidate => candidate.id === reference.blockId);
            return selectedBlock ? {
                variable: TERMINAL_COMMAND_BLOCK,
                value: this.formatBlock(selectedBlock)
            } : undefined;
        }

        // Preserve index-only references and the no-argument buffer fallback for existing prompts.
        const terminal = this.terminalService.lastUsedTerminal;
        if (!terminal) {
            return undefined;
        }
        if (!terminal.commandHistoryState) {
            const bufferContent = terminal.buffer.getLines(
                Math.max(terminal.buffer.length
                    - AiTerminalCommandBlockVariableContribution.FALLBACK_TERMINAL_LINE_COUNT, 0),
                AiTerminalCommandBlockVariableContribution.FALLBACK_TERMINAL_LINE_COUNT
            ).join('\n');
            return bufferContent ? {
                variable: TERMINAL_COMMAND_BLOCK,
                value: bufferContent
            } : undefined;
        }
        const commandHistory = terminal.commandHistoryState.commandHistory;
        if (commandHistory.length === 0) {
            return undefined;
        }
        const commandIndex = arg ? Number(arg) : commandHistory.length - 1;
        if (!Number.isInteger(commandIndex) || commandIndex < 0 || commandIndex >= commandHistory.length) {
            this.logger.warn(`Invalid terminal command index (must be an integer and between 0 and ${commandHistory.length - 1}): ${request.arg}`);
            return undefined;
        }
        const block = commandHistory[commandIndex];
        if (!block) {
            return undefined;
        }
        return {
            variable: TERMINAL_COMMAND_BLOCK,
            value: this.formatBlock(block)
        };
    }

    protected formatBlock(block: TerminalBlock): string {
        return `### Terminal Command:\n${block.command}\n\n### Terminal Output:\n${block.output}`;
    }

    protected async pickCommandBlock(): Promise<string | undefined> {
        const terminals = this.terminalService.all.filter(candidate => candidate.commandHistoryState?.commandHistory.length);
        if (!terminals.length) {
            return undefined;
        }
        const terminalSelection = await this.quickInputService.showQuickPick(
            terminals.map(candidate => ({ label: candidate.title.label, description: candidate.id, terminal: candidate })),
            { title: nls.localize('theia/ai/terminal/terminalCommandBlockAIVariable/quickPick/terminalTitle', 'Select a terminal') }
        );
        if (!terminalSelection) {
            return undefined;
        }
        const terminal = terminalSelection.terminal;
        const commandHistory = terminal.commandHistoryState?.commandHistory ?? [];
        const blockSelection = await this.quickInputService.showQuickPick(
            commandHistory.map(block => ({
                label: block.command,
                description: block.output.replace(/\s+/g, ' ').trim().slice(0, 60),
                block
            })).toReversed(),
            {
                title: nls.localize('theia/ai/terminal/terminalCommandBlockAIVariable/quickPick/title', 'Select a command and its output from the terminal history'),
                placeholder: nls.localize('theia/ai/terminal/terminalCommandBlockAIVariable/quickPick/placeholder', 'Type to filter commands')
            }
        );
        return blockSelection ? TerminalBlockReference.createArgString({ terminalId: terminal.id, blockId: blockSelection.block.id }) : undefined;
    }
}
