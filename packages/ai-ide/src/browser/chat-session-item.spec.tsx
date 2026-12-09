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
import { ChatAgentLocation, ChatAgentService, ChatService, ChatSession, ChatSessionMetadata, ChatSessionStatus, ToolCallChatResponseContentImpl } from '@theia/ai-chat';
import { Emitter, Event } from '@theia/core';
import { HoverService } from '@theia/core/lib/browser';
import { MarkdownRenderer } from '@theia/core/lib/browser/markdown-rendering/markdown-renderer';
import * as React from '@theia/core/shared/react';
import { createRoot } from '@theia/core/shared/react-dom/client';
import { ChatCommands } from '@theia/ai-chat-ui/lib/browser/chat-view-commands';
import { ChatSessionItem } from './chat-session-item.js';
import { DefaultChatSessionItemActionContribution } from './chat-session-item-action-contribution.js';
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

describe('ChatSessionItem imported marker', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let disableReactActEnvironment: () => void;

    beforeEach(() => {
        disableJSDOM = enableJSDOM();
        disableReactActEnvironment = enableReactActEnvironment();
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(async () => {
        await React.act(async () => root.unmount());
        disableReactActEnvironment();
        disableJSDOM();
    });

    async function renderItem(session: ChatSessionMetadata): Promise<void> {
        await React.act(async () => root.render(<ChatSessionItem
            session={session}
            isRestored={false}
            chatService={{ getSession: () => undefined, onSessionEvent: Event.None } as unknown as ChatService}
            chatAgentService={{ getAgent: () => undefined } as unknown as ChatAgentService}
            hoverService={{} as HoverService}
            markdownRenderer={{} as MarkdownRenderer}
            unreadState={{ isUnread: () => false, onUnreadChanged: Event.None }}
            onClick={() => { }}
            formatTimeAgo={() => 'just now'}
        />));
    }

    const base: ChatSessionMetadata = { sessionId: 's', title: 'A chat', saveDate: 0, location: ChatAgentLocation.Panel };

    it('renders the imported marker with the source label as title', async () => {
        await renderItem({
            ...base,
            importedFrom: { applicationName: 'Source App', applicationVersion: '1.2.3', exportDate: '2026-01-01T00:00:00.000Z', originalSessionId: 'orig' }
        });
        const markers = container.querySelectorAll('.theia-chat-session-item-subtitle .theia-chat-session-item-imported');
        expect(markers.length).to.equal(1);
        expect(markers[0].textContent).to.equal(' · Imported');
        expect(markers[0].getAttribute('title')).to.equal('Imported from Source App 1.2.3');
    });

    it('shows the imported marker as text of the subtitle, not as an icon next to the actions', async () => {
        await renderItem({ ...base, importedFrom: { exportDate: '2026-01-01T00:00:00.000Z', originalSessionId: 'orig' } });
        expect(container.querySelector('.theia-chat-session-item-subtitle')!.textContent).to.match(/ · Imported$/);
        expect(container.querySelector('.theia-chat-session-item-title-line .codicon')).not.to.exist;
    });

    it('renders no imported marker for a session that was not imported', async () => {
        await renderItem(base);
        expect(container.querySelector('.theia-chat-session-item-imported')).not.to.exist;
        expect(container.querySelector('.theia-chat-session-item-subtitle')!.textContent).not.to.contain('Imported');
    });
});

describe('DefaultChatSessionItemActionContribution', () => {
    it('offers export, rename and delete in that order', () => {
        const actions = new DefaultChatSessionItemActionContribution()
            .getActions({ sessionId: 's', title: 't', saveDate: 0, location: ChatAgentLocation.Panel })
            .toSorted((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
        expect(actions.map(a => a.commandId)).to.deep.equal([
            ChatCommands.AI_CHAT_EXPORT_SESSION.id,
            ChatCommands.AI_CHAT_RENAME_SESSION.id,
            ChatCommands.AI_CHAT_DELETE_SESSION.id
        ]);
        expect(actions[0].tooltip).to.equal(ChatCommands.AI_CHAT_EXPORT_SESSION.label);
    });
});
