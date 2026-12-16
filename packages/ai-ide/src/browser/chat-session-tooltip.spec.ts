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
import * as sinon from 'sinon';
import { ChatAgentLocation, ChatAgentService, ChatSession, ChatSessionActivity, ChatSessionStatus } from '@theia/ai-chat';
import { MarkdownRenderer } from '@theia/core/lib/browser/markdown-rendering/markdown-renderer';
import { buildSessionTooltip } from './chat-session-tooltip.js';
disableJSDOM();

describe('buildSessionTooltip', () => {
    let clock: sinon.SinonFakeTimers;

    beforeEach(() => {
        disableJSDOM = enableJSDOM();
        clock = sinon.useFakeTimers({ now: 1_000_000 });
    });

    afterEach(() => {
        clock.restore();
        disableJSDOM();
    });

    const format = (value: number, unit: 'second' | 'minute') =>
        new Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'narrow' }).format(value);

    function build(status: ChatSessionStatus, activity?: ChatSessionActivity): HTMLElement {
        const request = { request: { text: 'Fix the parser' }, response: { isComplete: false, response: { content: [] } } };
        const session = {
            model: { status, getRequests: () => [request] },
            lastInteraction: new Date(Date.now() - 65_000)
        } as unknown as ChatSession;
        const markdownRenderer = {
            render: ({ value }: { value: string }) => {
                const element = document.createElement('div');
                element.textContent = value;
                return { element, dispose: () => { } };
            }
        } as unknown as MarkdownRenderer;
        const agentService = { getAgent: () => undefined } as unknown as ChatAgentService;
        const metadata = { sessionId: 'session', title: 'Fix the parser', saveDate: 0, location: ChatAgentLocation.Panel };
        return buildSessionTooltip(session, metadata, agentService, markdownRenderer, false, false, activity).element;
    }

    const text = (element: HTMLElement, selector: string) => element.querySelector(selector)?.textContent;

    it('shows the running time and what the session is currently doing, with the full detail', () => {
        const tooltip = build('awaitingToolCall', { kind: 'shell', label: 'Run the tests', detail: 'npm test -- --watch=false', since: Date.now() });
        expect(text(tooltip, '.theia-chat-session-badge-running-tooltip')).to.equal(`Running · ${format(1, 'minute')} ${format(5, 'second')}`);
        expect(text(tooltip, '.theia-chat-session-tooltip-activity')).to.equal('Run the tests');
        expect(text(tooltip, '.theia-chat-session-tooltip-activity-detail')).to.equal('npm test -- --watch=false');
    });

    it('omits a detail that repeats the label', () => {
        const tooltip = build('running', { kind: 'working', label: 'Determining the agent', detail: 'Determining the agent', since: Date.now() });
        expect(text(tooltip, '.theia-chat-session-tooltip-activity')).to.equal('Determining the agent');
        expect(tooltip.querySelector('.theia-chat-session-tooltip-activity-detail')).not.to.exist;
    });

    it('labels a tool approval that an agent asks as a question as an approval', () => {
        const approval = build('awaitingInput', { kind: 'approval', label: 'Approve: Run the tests', since: Date.now() });
        expect(text(approval, '.theia-chat-session-badge-attention-tooltip')).to.equal('Requires your approval');

        const question = build('awaitingInput', { kind: 'question', label: 'Which database?', since: Date.now() });
        expect(text(question, '.theia-chat-session-badge-attention-tooltip')).to.equal('Waiting for your input');
    });

    it('shows no current activity once the session is idle', () => {
        const tooltip = build('idle', { kind: 'shell', label: 'Run the tests', since: Date.now() });
        expect(tooltip.querySelector('.theia-chat-session-tooltip-activity')).not.to.exist;
        expect(tooltip.querySelector('.theia-chat-session-badge-running-tooltip')).not.to.exist;
    });
});
