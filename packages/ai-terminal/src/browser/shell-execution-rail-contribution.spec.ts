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
import { MarkdownChatResponseContentImpl, ToolCallChatResponseContentImpl } from '@theia/ai-chat';
import { ToolCallResult } from '@theia/ai-core';
import { ShellExecutionCanceledResult, ShellExecutionToolResult } from '../common/shell-execution-server.js';
import { ShellExecutionRailContribution } from './shell-execution-rail-contribution.js';

describe('ShellExecutionRailContribution', () => {

    const contribution = new ShellExecutionRailContribution();

    const failed: ShellExecutionToolResult = { success: false, exitCode: 1, output: 'command not found', duration: 12 };
    const succeeded: ShellExecutionToolResult = { success: true, exitCode: 0, output: 'hello', duration: 12 };
    const canceled: ShellExecutionCanceledResult = { canceled: true, duration: 12 };

    const createToolCall = (result: ToolCallResult, finished = true): ToolCallChatResponseContentImpl =>
        new ToolCallChatResponseContentImpl('tool-call', 'shellExecute', '{}', finished, result);

    it('marks a shell command that failed as error', () => {
        expect(contribution.getContentKind(createToolCall(failed))).to.equal('error');
    });

    it('reads a result that is given as JSON string', () => {
        expect(contribution.getContentKind(createToolCall(JSON.stringify(failed)))).to.equal('error');
    });

    it('does not mark a shell command that succeeded', () => {
        expect(contribution.getContentKind(createToolCall(succeeded))).to.equal(undefined);
    });

    it('does not mark a shell command that was canceled', () => {
        expect(contribution.getContentKind(createToolCall(canceled))).to.equal(undefined);
    });

    it('does not mark a shell command that is still running', () => {
        expect(contribution.getContentKind(createToolCall(failed, false))).to.equal(undefined);
    });

    it('leaves the result of other tools to the rail', () => {
        expect(contribution.getContentKind(createToolCall('plain text'))).to.equal(undefined);
        expect(contribution.getContentKind(createToolCall({ content: [{ type: 'error', data: 'failed' }] }))).to.equal(undefined);
        expect(contribution.getContentKind(createToolCall({ success: false }))).to.equal(undefined);
    });

    it('leaves other parts of a response to the rail', () => {
        expect(contribution.getContentKind(new MarkdownChatResponseContentImpl('text'))).to.equal(undefined);
    });
});
