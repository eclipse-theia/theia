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

import { enableJSDOM, enableReactActEnvironment } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});
import { expect } from 'chai';
import * as sinon from 'sinon';
import {
    ChatAgentLocation, ChatAgentService, ChatService, ChatSession, ChatSessionActivity, ChatSessionActivityChangeEvent,
    ChatSessionActivityService, ChatSessionStatus, ToolCallChatResponseContentImpl
} from '@theia/ai-chat';
import { Emitter, Event } from '@theia/core';
import { HoverService } from '@theia/core/lib/browser';
import { MarkdownRenderer } from '@theia/core/lib/browser/markdown-rendering/markdown-renderer';
import * as React from '@theia/core/shared/react';
import { createRoot } from '@theia/core/shared/react-dom/client';
import { ChatSessionItem } from './chat-session-item.js';
disableJSDOM();

describe('ChatSessionItem approval countdown', () => {
    let clock: sinon.SinonFakeTimers;
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let changed: Emitter<void>;
    let disableReactActEnvironment: () => void;

    beforeEach(() => {
        disableJSDOM = enableJSDOM();
        disableReactActEnvironment = enableReactActEnvironment();
        clock = sinon.useFakeTimers();
        container = document.createElement('div');
        root = createRoot(container);
        changed = new Emitter<void>();
    });

    afterEach(async () => {
        await React.act(async () => root.unmount());
        changed.dispose();
        clock.restore();
        disableReactActEnvironment();
        disableJSDOM();
    });

    async function renderSession(session: ChatSession): Promise<void> {
        await React.act(async () => root.render(<ChatSessionItem
            session={{ sessionId: 'background', title: 'Background chat', saveDate: 0, location: ChatAgentLocation.Panel }}
            isRestored={false}
            chatService={{ getSession: () => session } as unknown as ChatService}
            chatAgentService={{ getAgent: () => undefined } as unknown as ChatAgentService}
            hoverService={{} as HoverService}
            markdownRenderer={{} as MarkdownRenderer}
            unreadState={{ isUnread: () => false, onUnreadChanged: Event.None }}
            onClick={() => { }}
            formatTimeAgo={() => 'just now'}
        />));
    }

    it('shows the earliest pending approval for an unfocused session and updates when it is resolved', async () => {
        const first = new ToolCallChatResponseContentImpl('first', 'test', '{}');
        const second = new ToolCallChatResponseContentImpl('second', 'test', '{}');
        first.confirmationDeadline = Date.now() + 30_000;
        second.confirmationDeadline = Date.now() + 60_000;
        first.requestUserConfirmation();
        second.requestUserConfirmation();
        const session = {
            model: {
                status: 'awaitingApproval',
                getRequests: () => [{ response: { response: { content: [second, first] } } }],
                onDidChange: changed.event
            }
        } as unknown as ChatSession;
        clock.tick(10_000);
        await renderSession(session);
        const countdown = () => container.querySelector('.theia-chat-session-item-status-icon .theia-tool-confirmation-countdown');
        expect(countdown()?.textContent).to.equal('0:20');
        expect(countdown()?.getAttribute('aria-label')).to.equal('Auto-cancels in 0:20');
        expect(container.querySelector('.theia-chat-session-item-status-icon .codicon-bell')).to.exist;
        expect(container.querySelector('.theia-chat-session-item-attention-dot')).to.exist;
        expect(container.querySelector('.theia-chat-session-item-content .theia-tool-confirmation-countdown')).not.to.exist;

        await React.act(async () => clock.tick(1000));
        expect(countdown()?.textContent).to.equal('0:19');

        first.confirm();
        await React.act(async () => changed.fire());
        expect(countdown()?.textContent).to.equal('0:49');

        second.deny();
        await React.act(async () => changed.fire());
        expect(container.querySelector('.theia-tool-confirmation-countdown')).not.to.exist;
    });

    it('only scans requests while awaiting approval and clears the countdown in other states', async () => {
        const content = new ToolCallChatResponseContentImpl('pending', 'test', '{}');
        content.confirmationDeadline = Date.now() + 30_000;
        content.requestUserConfirmation();
        const getRequests = sinon.spy(() => [{ response: { response: { content: [content] } } }]);
        const model = {
            status: 'running' as ChatSessionStatus,
            getRequests,
            onDidChange: changed.event
        };
        await renderSession({ model } as unknown as ChatSession);
        await React.act(async () => changed.fire());
        expect(getRequests.callCount).to.equal(0);
        expect(container.querySelector('.theia-tool-confirmation-countdown')).not.to.exist;

        for (const status of ChatSessionStatus.VALUES.filter(value => value !== 'awaitingApproval')) {
            model.status = 'awaitingApproval';
            await React.act(async () => changed.fire());
            expect(container.querySelector('.theia-tool-confirmation-countdown')?.textContent).to.equal('0:30');
            getRequests.resetHistory();

            model.status = status;
            await React.act(async () => changed.fire());
            expect(getRequests.callCount, status).to.equal(0);
            expect(container.querySelector('.theia-tool-confirmation-countdown'), status).not.to.exist;
        }
    });
});

describe('ChatSessionItem activity', () => {
    let clock: sinon.SinonFakeTimers;
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let changed: Emitter<void>;
    let activityChanged: Emitter<ChatSessionActivityChangeEvent>;
    let activity: ChatSessionActivity | undefined;
    let model: { status: ChatSessionStatus, getRequests: () => unknown[], onDidChange: Event<void> };
    let disableReactActEnvironment: () => void;

    beforeEach(() => {
        disableJSDOM = enableJSDOM();
        disableReactActEnvironment = enableReactActEnvironment();
        clock = sinon.useFakeTimers({ now: 100_000 });
        container = document.createElement('div');
        root = createRoot(container);
        changed = new Emitter<void>();
        activityChanged = new Emitter<ChatSessionActivityChangeEvent>();
        activity = undefined;
        model = { status: 'idle', getRequests: () => [], onDidChange: changed.event };
    });

    afterEach(async () => {
        await React.act(async () => root.unmount());
        changed.dispose();
        activityChanged.dispose();
        clock.restore();
        disableReactActEnvironment();
        disableJSDOM();
    });

    async function render(withActivityIcons: boolean = true): Promise<void> {
        const activityService = {
            getActivity: () => activity,
            onDidChangeActivity: activityChanged.event
        } as unknown as ChatSessionActivityService;
        await React.act(async () => root.render(<ChatSessionItem
            session={{ sessionId: 'session', title: 'Fix the parser', saveDate: 0, location: ChatAgentLocation.Panel }}
            isRestored={false}
            chatService={{ getSession: () => ({ model }) } as unknown as ChatService}
            chatAgentService={{ getAgent: () => undefined } as unknown as ChatAgentService}
            activityService={activityService}
            activityIconClass={withActivityIcons ? (next: ChatSessionActivity) => `test-icon-${next.kind}` : undefined}
            hoverService={{} as HoverService}
            markdownRenderer={{} as MarkdownRenderer}
            unreadState={{ isUnread: () => false, onUnreadChanged: Event.None }}
            onClick={() => { }}
            formatTimeAgo={() => 'just now'}
        />));
    }

    async function setActivity(next: ChatSessionActivity | undefined, status: ChatSessionStatus): Promise<void> {
        activity = next;
        model.status = status;
        await React.act(async () => {
            changed.fire();
            activityChanged.fire({ sessionId: 'session', activity: next });
        });
    }

    const subtitle = () => container.querySelector('.theia-chat-session-item-subtitle')?.textContent;
    const icon = () => container.querySelector('.theia-chat-session-item-agent-icon');
    const ring = () => container.querySelector('.theia-chat-session-item-activity-ring');
    const seconds = (value: number) => new Intl.NumberFormat(undefined, { style: 'unit', unit: 'second', unitDisplay: 'narrow' }).format(value);

    it('shows the kind of the activity as the icon and its label with the elapsed time as the subtitle', async () => {
        await render();
        expect(subtitle()).to.equal('just now');

        await setActivity({ kind: 'shell', label: 'Run the tests', since: Date.now() }, 'awaitingToolCall');
        expect(icon()?.classList.contains('test-icon-shell')).to.be.true;
        expect(icon()?.getAttribute('title')).to.equal('Run the tests');
        expect(ring()).to.exist;
        expect(subtitle()).to.equal('Run the tests');

        await React.act(async () => clock.tick(5_000));
        expect(subtitle()).to.equal(`Run the tests · ${seconds(5)}`);
        expect(container.querySelector('.theia-chat-session-item-subtitle-time')?.textContent, 'the time is apart from the label, so that it is not truncated')
            .to.equal(` · ${seconds(5)}`);

        await setActivity(undefined, 'idle');
        expect(ring()).not.to.exist;
        expect(subtitle()).to.equal('just now');
    });

    it('keeps the spinner for the generic working activity', async () => {
        await render();
        await setActivity({ kind: 'working', label: 'Working', since: Date.now() }, 'running');
        expect(icon()?.classList.contains('codicon-loading')).to.be.true;
        expect(ring()).not.to.exist;
        expect(subtitle()).to.equal('Working');
    });

    it('replaces the bell with the waiting activity and keeps the attention dot', async () => {
        await render();
        await setActivity({ kind: 'approval', label: 'Approve: Run the tests', since: Date.now() }, 'awaitingApproval');
        expect(icon()?.classList.contains('test-icon-approval')).to.be.true;
        expect(container.querySelector('.theia-chat-session-item-attention-dot')).to.exist;
        expect(ring()).not.to.exist;

        await React.act(async () => clock.tick(5_000));
        expect(subtitle(), 'no elapsed time while waiting for the user').to.equal('Approve: Run the tests');
    });

    it('labels a tool approval that an agent asks as a question as an approval', async () => {
        await render();
        await setActivity({ kind: 'approval', label: 'Approve: Run the tests', since: Date.now() }, 'awaitingInput');
        expect(icon()?.getAttribute('title')).to.equal('Requires your approval');

        await setActivity({ kind: 'question', label: 'Which database?', since: Date.now() }, 'awaitingInput');
        expect(icon()?.getAttribute('title')).to.equal('Waiting for your input');
    });

    it('keeps the generic icons without icons for the activity kinds', async () => {
        await render(false);
        await setActivity({ kind: 'shell', label: 'Run the tests', since: Date.now() }, 'awaitingToolCall');
        expect(icon()?.classList.contains('codicon-loading')).to.be.true;
        expect(ring()).not.to.exist;
        expect(subtitle()).to.equal('Run the tests');

        await setActivity({ kind: 'approval', label: 'Approve: Run the tests', since: Date.now() }, 'awaitingApproval');
        expect(icon()?.classList.contains('codicon-bell')).to.be.true;
    });

    it('ignores an activity while the session is not in progress', async () => {
        activity = { kind: 'shell', label: 'Run the tests', since: Date.now() };
        await render();
        expect(subtitle()).to.equal('just now');
        expect(ring()).not.to.exist;
    });
});
