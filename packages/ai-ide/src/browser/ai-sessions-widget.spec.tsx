// *****************************************************************************
// Copyright (C) 2026 Eclipse Theia contributors.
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
import { ChatAgentLocation, ChatService, ChatServiceImpl, MutableChatModel } from '@theia/ai-chat';
import { expect } from 'chai';
import * as sinon from 'sinon';
import * as React from '@theia/core/shared/react';
import { createRoot } from '@theia/core/shared/react-dom/client';
import { AISessionsWidget } from './ai-sessions-widget.js';
import { ChatSessionListService } from './chat-session-list-service.js';
import { SessionRow } from './chat-session-list-components.js';
disableJSDOM();

class TestSessionListService extends ChatSessionListService {
    constructor(protected override readonly chatService: ChatService) {
        super();
    }
}

class TestSessionsWidget extends AISessionsWidget {
    constructor(protected override readonly sessionListService: ChatSessionListService) {
        super();
    }

    renderView(): React.ReactNode {
        return this.render();
    }

    protected override renderSessionRowAtDepth(row: SessionRow, depth: number, expandMatches: boolean): React.ReactNode {
        return <div key={row.session.sessionId} data-expanded={expandMatches}>{row.session.title}</div>;
    }
}

describe('AI Sessions view filters', () => {
    it('combines text and working filters, preserves text on refresh, and clears search with Escape', async () => {
        disableJSDOM = enableJSDOM();
        const disableAct = enableReactActEnvironment();
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const model = new MutableChatModel();
        const request = model.addRequest({
            request: { text: 'Implement WI-123' }, parts: [], toolRequests: new Map(), variables: []
        });
        const chatService = sinon.createStubInstance(ChatServiceImpl);
        chatService.getSession.withArgs('running').returns({ id: 'running', title: 'Generic title', model, isActive: false });
        const service = new TestSessionListService(chatService);
        sinon.stub(service, 'getSections').returns({
            active: [{ sessionId: 'running', title: 'Generic title', saveDate: 0, location: ChatAgentLocation.Panel }],
            restored: [{ sessionId: 'saved', title: 'WI-456', saveDate: 0, location: ChatAgentLocation.Panel }]
        });
        const widget = new TestSessionsWidget(service);

        try {
            await React.act(async () => root.render(widget.renderView()));
            const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
            const working = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
            const content = () => container.querySelector('.ai-sessions-view-content')!;
            expect(content().textContent).to.contain('WI-456');

            await React.act(async () => {
                Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(search, 'WI-123');
                search.dispatchEvent(new window.Event('input', { bubbles: true }));
            });
            expect(content().textContent).to.contain('Generic title').and.not.contain('WI-456');
            expect(content().querySelector('[data-expanded="true"]')).to.exist;

            await React.act(async () => working.click());
            request.response.complete();
            await React.act(async () => root.render(widget.renderView()));
            expect(search.value).to.equal('WI-123');
            expect(container.querySelector('[role="status"]')?.textContent).to.equal('No matching chat sessions.');

            await React.act(async () => working.click());
            expect(content().textContent).to.contain('Generic title');
            await React.act(async () => {
                search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            });
            expect(search.value).to.equal('');
            expect(content().textContent).to.contain('WI-456');
            expect(content().querySelector('[data-expanded="true"]')).not.to.exist;
        } finally {
            await React.act(async () => {
                root.unmount();
                widget.dispose();
            });
            model.dispose();
            container.remove();
            sinon.restore();
            disableAct();
            disableJSDOM();
        }
    });
});
