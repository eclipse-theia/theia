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

import { ChatAgentService, ChatService, ChatSessionMetadata } from '@theia/ai-chat';
import { AI_CHAT_OPEN_SESSION } from '@theia/ai-chat-ui/lib/browser/chat-view-commands';
import { formatTimeAgo } from '@theia/ai-chat-ui/lib/browser/chat-date-utils';
import { ChatSessionItemAction, ChatSessionItemActionContribution } from './chat-session-item-action-contribution.js';
import { ChatSessionListService } from './chat-session-list-service.js';
import { SessionRow, SessionsList } from './chat-session-list-components.js';
import { ChatSessionItem } from './chat-session-item.js';
import { CommandRegistry, ContributionProvider, nls } from '@theia/core';
import { codicon, HoverService, ReactWidget } from '@theia/core/lib/browser';
import { MarkdownRenderer, MarkdownRendererFactory } from '@theia/core/lib/browser/markdown-rendering/markdown-renderer';
import { inject, injectable, named, postConstruct } from '@theia/core/shared/inversify';
import * as React from '@theia/core/shared/react';

@injectable()
export class AISessionsWidget extends ReactWidget {

    static readonly ID = 'ai-sessions-widget';
    static readonly LABEL = nls.localize('theia/ai-ide/sessionsView', 'AI Sessions');

    @inject(ChatSessionListService)
    protected readonly sessionListService: ChatSessionListService;

    @inject(ChatService)
    protected readonly chatService: ChatService;

    @inject(ChatAgentService)
    protected readonly chatAgentService: ChatAgentService;

    @inject(CommandRegistry)
    protected readonly commandRegistry: CommandRegistry;

    @inject(HoverService)
    protected readonly hoverService: HoverService;

    @inject(MarkdownRendererFactory)
    protected readonly markdownRendererFactory: MarkdownRendererFactory;

    @inject(ContributionProvider) @named(ChatSessionItemActionContribution)
    protected readonly chatSessionItemActionContributions: ContributionProvider<ChatSessionItemActionContribution>;

    protected _markdownRenderer: MarkdownRenderer | undefined;
    protected get markdownRenderer(): MarkdownRenderer {
        if (!this._markdownRenderer) {
            this._markdownRenderer = this.markdownRendererFactory();
        }
        return this._markdownRenderer;
    }

    @postConstruct()
    protected init(): void {
        this.id = AISessionsWidget.ID;
        this.title.label = AISessionsWidget.LABEL;
        this.title.caption = AISessionsWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = codicon('history');
        this.addClass('ai-sessions-view');

        this.toDispose.pushAll([
            this.sessionListService.onStateChanged(() => this.update()),
            this.sessionListService.onUnreadChanged(() => this.update())
        ]);

        this.update();
    }

    protected render(): React.ReactNode {
        const sections = this.sessionListService.getSections();
        const total = sections.active.length + sections.restored.length;

        if (total === 0) {
            return (
                <div className="ai-sessions-view-empty">
                    <span className={codicon('comment-discussion')} />
                    <p>{nls.localize('theia/ai-ide/noSessions', 'No chat sessions yet.')}</p>
                </div>
            );
        }

        const rows = this.sessionListService.buildRows(sections);

        return (
            <SessionsView
                rows={rows}
                sessionListService={this.sessionListService}
                renderRow={this.renderSessionRow}
            />
        );
    }

    protected getSessionActions(session: ChatSessionMetadata): ChatSessionItemAction[] {
        return this.chatSessionItemActionContributions
            .getContributions()
            .flatMap(c => c.getActions(session))
            .filter(action => this.commandRegistry.isEnabled(action.commandId, session))
            .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
    }

    protected renderSessionRow = (row: SessionRow, expandMatches: boolean): React.ReactNode => this.renderSessionRowAtDepth(row, 0, expandMatches);

    protected renderSessionRowAtDepth(row: SessionRow, depth: number, expandMatches: boolean): React.ReactNode {
        const hasChildSessions = row.childSessions.length > 0;
        const isExpanded = hasChildSessions && (expandMatches || this.sessionListService.isExpanded(row.session.sessionId));
        const descendantNeedsAttention = this.sessionListService.descendantRequiresAction(row);

        return (
            <React.Fragment key={row.session.sessionId}>
                <ChatSessionItem
                    session={row.session}
                    isRestored={row.isRestored}
                    chatService={this.chatService}
                    chatAgentService={this.chatAgentService}
                    hoverService={this.hoverService}
                    markdownRenderer={this.markdownRenderer}
                    unreadState={this.sessionListService}
                    onClick={async () => {
                        await this.commandRegistry.executeCommand(AI_CHAT_OPEN_SESSION.id, row.session.sessionId);
                    }}
                    actions={this.getSessionActions(row.session)}
                    onAction={(action: ChatSessionItemAction, s: ChatSessionMetadata) => {
                        this.commandRegistry.executeCommand(action.commandId, s);
                    }}
                    formatTimeAgo={date => formatTimeAgo(date)}
                    hasChildSessions={hasChildSessions && !expandMatches}
                    isChildSession={depth > 0}
                    depth={depth}
                    isExpanded={isExpanded}
                    descendantNeedsAttention={descendantNeedsAttention}
                    onToggleExpand={hasChildSessions && !expandMatches ? () => this.sessionListService.toggleExpand(row.session.sessionId) : undefined}
                />
                {isExpanded && row.childSessions.map(child => this.renderSessionRowAtDepth(child, depth + 1, expandMatches))}
            </React.Fragment>
        );
    }
}

function SessionsView({ rows, sessionListService, renderRow }: {
    rows: SessionRow[];
    sessionListService: ChatSessionListService;
    renderRow: (row: SessionRow, expandMatches: boolean) => React.ReactNode;
}): React.ReactElement {
    const [query, setQuery] = React.useState('');
    const [inProgressOnly, setInProgressOnly] = React.useState(false);
    const filteredRows = sessionListService.filterRows(rows, query, inProgressOnly);
    const filtering = query.trim().length > 0 || inProgressOnly;
    const searchLabel = nls.localize('theia/ai-ide/searchSessions', 'Search titles and loaded requests');

    return (
        <div className="ai-sessions-view-body">
            <div className="ai-sessions-view-filters">
                <input
                    className="theia-input"
                    type="search"
                    aria-label={searchLabel}
                    placeholder={searchLabel}
                    title={nls.localize('theia/ai-ide/searchSessionsScope',
                        'Search session titles and requests in loaded chats, including work-item IDs. Unopened saved chats match titles only.')}
                    value={query}
                    onChange={(event: React.ChangeEvent<HTMLInputElement>) => setQuery(event.target.value)}
                    onKeyDown={(event: React.KeyboardEvent<HTMLInputElement>) => {
                        if (event.key === 'Escape' && query) {
                            event.preventDefault();
                            event.stopPropagation();
                            setQuery('');
                        }
                    }}
                />
                <label>
                    <input
                        type="checkbox"
                        checked={inProgressOnly}
                        onChange={(event: React.ChangeEvent<HTMLInputElement>) => setInProgressOnly(event.target.checked)}
                    />
                    {nls.localize('theia/ai-ide/workingSessionsOnly', 'Working or waiting only')}
                </label>
            </div>
            <div className="ai-sessions-view-content">
                {filteredRows.length > 0
                    ? <SessionsList rows={filteredRows} renderRow={row => renderRow(row, filtering)} />
                    : <p className="ai-sessions-view-no-matches" role="status">
                        {nls.localize('theia/ai-ide/noMatchingSessions', 'No matching chat sessions.')}
                    </p>}
            </div>
        </div>
    );
}
