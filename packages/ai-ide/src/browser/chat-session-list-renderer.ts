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

import { ChatAgentService, ChatService, ChatSessionActivity, ChatSessionActivityKind, ChatSessionActivityService, ChatSessionMetadata } from '@theia/ai-chat';
import { AI_CHAT_OPEN_SESSION } from '@theia/ai-chat-ui/lib/browser/chat-view-commands';
import { formatTimeAgo } from '@theia/ai-chat-ui/lib/browser/chat-date-utils';
import { CommandRegistry, ContributionProvider } from '@theia/core';
import { codicon, HoverService } from '@theia/core/lib/browser';
import { MarkdownRenderer, MarkdownRendererFactory } from '@theia/core/lib/browser/markdown-rendering/markdown-renderer';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import * as React from '@theia/core/shared/react';
import { ChatSessionItem } from './chat-session-item.js';
import { ChatSessionItemAction, ChatSessionItemActionContribution } from './chat-session-item-action-contribution.js';
import { ChatSessionListService } from './chat-session-list-service.js';
import { SessionRow, SessionsList } from './chat-session-list-components.js';

/** The codicon of each activity kind, for activities without an icon of their own. The row shows the generic spinner for `working` instead. */
const ACTIVITY_ICONS: Record<ChatSessionActivityKind, string> = {
    working: 'loading',
    thinking: 'lightbulb',
    writing: 'comment',
    compacting: 'fold',
    tool: 'tools',
    shell: 'terminal',
    editFile: 'edit',
    readFile: 'file',
    search: 'search',
    web: 'globe',
    delegate: 'organization',
    mcp: 'plug',
    plan: 'checklist',
    task: 'play',
    browser: 'browser',
    context: 'library',
    approval: 'shield',
    question: 'question',
    review: 'list-selection'
};

@injectable()
export class ChatSessionListRenderer {

    @inject(ChatService)
    protected readonly chatService: ChatService;

    @inject(ChatAgentService)
    protected readonly chatAgentService: ChatAgentService;

    @inject(ChatSessionActivityService)
    protected readonly activityService: ChatSessionActivityService;

    @inject(HoverService)
    protected readonly hoverService: HoverService;

    @inject(MarkdownRendererFactory)
    protected readonly markdownRendererFactory: MarkdownRendererFactory;

    @inject(ChatSessionListService)
    protected readonly sessionListService: ChatSessionListService;

    @inject(CommandRegistry)
    protected readonly commandRegistry: CommandRegistry;

    @inject(ContributionProvider) @named(ChatSessionItemActionContribution)
    protected readonly chatSessionItemActionContributions: ContributionProvider<ChatSessionItemActionContribution>;

    protected _markdownRenderer: MarkdownRenderer | undefined;
    protected get markdownRenderer(): MarkdownRenderer {
        if (!this._markdownRenderer) {
            this._markdownRenderer = this.markdownRendererFactory();
        }
        return this._markdownRenderer;
    }

    /**
     * Renders the full sessions list, including Active/Restored sections.
     *
     * @param rows the session rows to render (typically from {@link ChatSessionListService.buildRows})
     * @param options optional rendering options
     */
    renderSessionsList(rows: SessionRow[], options?: { maxSessions?: number; onBrowseAll?: () => void }): React.ReactNode {
        return React.createElement(SessionsList, {
            rows,
            maxSessions: options?.maxSessions,
            renderRow: (row: SessionRow) => this.renderSessionRow(row),
            onBrowseAll: options?.onBrowseAll
        });
    }

    protected renderSessionRow(row: SessionRow): React.ReactNode {
        return this.renderSessionRowAtDepth(row, 0);
    }

    protected renderSessionRowAtDepth(row: SessionRow, depth: number): React.ReactNode {
        const hasChildSessions = row.childSessions.length > 0;
        const isExpanded = hasChildSessions && this.sessionListService.isExpanded(row.session.sessionId);
        const descendantNeedsAttention = this.sessionListService.descendantRequiresAction(row);

        return React.createElement(React.Fragment, { key: row.session.sessionId },
            React.createElement(ChatSessionItem, {
                session: row.session,
                isRestored: row.isRestored,
                chatService: this.chatService,
                chatAgentService: this.chatAgentService,
                activityService: this.activityService,
                activityIconClass: (activity: ChatSessionActivity) => this.getActivityIconClass(activity),
                hoverService: this.hoverService,
                markdownRenderer: this.markdownRenderer,
                unreadState: this.sessionListService,
                onClick: async () => {
                    await this.handleSessionItemClick(row.session.sessionId);
                },
                actions: this.getSessionActions(row.session),
                onAction: (action: ChatSessionItemAction, s: ChatSessionMetadata) => {
                    this.handleSessionItemAction(action, s);
                },
                formatTimeAgo: (date: number) => formatTimeAgo(date),
                hasChildSessions,
                isChildSession: depth > 0,
                depth,
                isExpanded,
                descendantNeedsAttention,
                onToggleExpand: hasChildSessions ? () => this.sessionListService.toggleExpand(row.session.sessionId) : undefined
            }),
            ...(isExpanded ? row.childSessions.map(child => this.renderSessionRowAtDepth(child, depth + 1)) : [])
        );
    }

    /** The icon class that a session row shows for the session's current activity: its own icon, or the icon of its kind. */
    protected getActivityIconClass(activity: ChatSessionActivity): string {
        return activity.iconClass ?? codicon(ACTIVITY_ICONS[activity.kind]);
    }

    protected getSessionActions(session: ChatSessionMetadata): ChatSessionItemAction[] {
        return this.chatSessionItemActionContributions
            .getContributions()
            .flatMap(c => c.getActions(session))
            .filter(action => this.commandRegistry.isEnabled(action.commandId, session))
            .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
    }

    protected handleSessionItemClick(sessionId: string): Promise<void> {
        return this.commandRegistry.executeCommand(AI_CHAT_OPEN_SESSION.id, sessionId);
    }

    protected handleSessionItemAction(action: ChatSessionItemAction, session: ChatSessionMetadata): void {
        this.commandRegistry.executeCommand(action.commandId, session);
    }
}
