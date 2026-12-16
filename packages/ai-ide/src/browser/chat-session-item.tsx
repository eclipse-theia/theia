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
    ChatAgentService, ChatService, ChatSession, ChatSessionActivity, ChatSessionActivityKind, ChatSessionActivityService, ChatSessionMetadata,
    ChatSessionStatus, ToolCallChatResponseContent
} from '@theia/ai-chat';
import { DisposableCollection, Event } from '@theia/core';
import { buttonKeyboardProps, codicon, HoverService, isActivationKey } from '@theia/core/lib/browser';
import { MarkdownRenderer } from '@theia/core/lib/browser/markdown-rendering/markdown-renderer';
import { nls } from '@theia/core/lib/common/nls';
import * as React from '@theia/core/shared/react';
import { CountdownTimer } from '@theia/ai-chat-ui/lib/browser/chat-response-renderer/tool-confirmation.js';
import { formatElapsedTime } from '@theia/ai-chat-ui/lib/browser/chat-date-utils';
import { ChatSessionItemAction } from './chat-session-item-action-contribution.js';
import { buildRestoredSessionTooltip, buildSessionTooltip } from './chat-session-tooltip.js';

/** Minimal view of the unread state that React components can subscribe to. */
export interface UnreadStateProvider {
    isUnread(sessionId: string): boolean;
    readonly onUnreadChanged: Event<string>;
}

export interface ChatSessionItemProps {
    session: ChatSessionMetadata;
    /** Whether the session is restored from disk (true) or actively loaded in the chat service (false). */
    isRestored: boolean;
    chatService: ChatService;
    chatAgentService: ChatAgentService;
    /**
     * Provides what the session is currently doing while a request is in progress. Without it, the row only shows
     * whether the session is working or waiting for the user.
     */
    activityService?: ChatSessionActivityService;
    /**
     * The icon class for the session's current activity. Without it, the row shows the generic working spinner and
     * attention bell instead.
     */
    activityIconClass?: (activity: ChatSessionActivity) => string;
    hoverService: HoverService;
    markdownRenderer: MarkdownRenderer;
    unreadState: UnreadStateProvider;
    onClick: () => void;
    /** Actions shown in the item's action bar on hover/focus, already filtered and sorted. */
    actions?: ChatSessionItemAction[];
    /** Invoked when an action is triggered, with the action and this item's session. */
    onAction?: (action: ChatSessionItemAction, session: ChatSessionMetadata) => void;
    /**
     * Whether this session has child sessions. The children themselves are rendered separately by
     * the parent list; this only drives the expand/collapse toggle.
     */
    hasChildSessions?: boolean;
    /** Whether this item is a child of a parent session. */
    isChildSession?: boolean;
    /** Depth level for indentation. */
    depth?: number;
    /** Whether the parent session is expanded. */
    isExpanded?: boolean;
    /** Whether any descendant session needs user action; shows a warning badge on this row. */
    descendantNeedsAttention?: boolean;
    /** Called when the user toggles the expand/collapse state. */
    onToggleExpand?: () => void;
}

/** Subscribes the component to the unread flag for one session. */
function useUnreadMessages(sessionId: string, provider: UnreadStateProvider): boolean {
    const [hasUnread, setHasUnread] = React.useState(() => provider.isUnread(sessionId));

    React.useEffect(() => {
        setHasUnread(provider.isUnread(sessionId));
        const disposable = provider.onUnreadChanged(changedId => {
            if (changedId === sessionId) {
                setHasUnread(provider.isUnread(sessionId));
            }
        });
        return () => disposable.dispose();
    }, [sessionId, provider]);

    return hasUnread;
}

/** Subscribes the component to the activity of one session. */
function useSessionActivity(sessionId: string, activityService: ChatSessionActivityService | undefined): ChatSessionActivity | undefined {
    const [activity, setActivity] = React.useState(() => activityService?.getActivity(sessionId));

    React.useEffect(() => {
        setActivity(activityService?.getActivity(sessionId));
        if (!activityService) {
            return undefined;
        }
        const disposable = activityService.onDidChangeActivity(event => {
            if (event.sessionId === sessionId) {
                setActivity(event.activity);
            }
        });
        return () => disposable.dispose();
    }, [sessionId, activityService]);

    return activity;
}

/** Returns the time elapsed since `since`, re-rendering the caller every second while `since` is set. */
function useElapsedTime(since: number | undefined): number | undefined {
    const [now, setNow] = React.useState(() => Date.now());

    React.useEffect(() => {
        if (since === undefined) {
            return undefined;
        }
        setNow(Date.now());
        const interval = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(interval);
    }, [since]);

    return since === undefined ? undefined : Math.max(0, now - since);
}

/** Re-renders the caller whenever the formatted time-ago string would change. */
function useTimeAgo(date: number, formatter: (date: number) => string): string {
    const [, forceUpdate] = React.useReducer((x: number) => x + 1, 0);

    React.useEffect(() => {
        let timeoutId: ReturnType<typeof setTimeout>;

        const schedule = () => {
            const ageMs = Date.now() - date;
            // Update frequently when very recent, then progressively slower.
            const delayMs = ageMs < 60_000 ? 10_000
                : ageMs < 3_600_000 ? 60_000
                    : 3_600_000;
            timeoutId = setTimeout(() => { forceUpdate(); schedule(); }, delayMs);
        };

        schedule();
        return () => clearTimeout(timeoutId);
    }, [date]);

    return formatter(date);
}

export interface ChatSessionItemComponentProps extends ChatSessionItemProps {
    formatTimeAgo: (date: number) => string;
}

export function ChatSessionItem(props: ChatSessionItemComponentProps): React.ReactElement {
    const {
        session, isRestored, chatService, chatAgentService, activityService, activityIconClass, hoverService, markdownRenderer, unreadState,
        onClick, actions, onAction, formatTimeAgo, hasChildSessions, isChildSession, depth, isExpanded,
        descendantNeedsAttention, onToggleExpand
    } = props;
    const currentDepth = depth ?? 0;

    // eslint-disable-next-line no-null/no-null
    const itemRef = React.useRef<HTMLDivElement | null>(null);
    const hoverActiveRef = React.useRef(false);

    const timeAgo = useTimeAgo(session.saveDate, formatTimeAgo);
    const [status, setStatus] = React.useState<ChatSessionStatus>();
    const [pendingConfirmation, setPendingConfirmation] = React.useState<ToolCallChatResponseContent>();
    const [hasError, setHasError] = React.useState(session.hasError === true);
    const hasUnread = useUnreadMessages(session.sessionId, unreadState);
    const activity = useSessionActivity(session.sessionId, activityService);

    React.useEffect(() => {
        setHasError(session.hasError === true);
    }, [session.hasError]);

    const agent = session.pinnedAgentId ? chatAgentService.getAgent(session.pinnedAgentId) : undefined;
    const agentIcon = agent?.iconClass ?? codicon('comment-discussion');
    const agentLabel = agent ? `@${agent.name}` : undefined;
    const title = session.title || nls.localizeByDefault('Untitled Chat');

    React.useEffect(() => {
        const trash = new DisposableCollection();

        const attach = (s: ChatSession) => {
            const recompute = () => {
                setStatus(s.model.status);
                setHasError(s.model.status === 'failed');
                if (s.model.status !== 'awaitingApproval') {
                    setPendingConfirmation(undefined);
                    return;
                }
                const pending = s.model.getRequests()
                    .flatMap(request => request.response.response.content)
                    .filter(ToolCallChatResponseContent.is)
                    .filter(content => content.isAwaitingUserConfirmation && content.confirmationDeadline !== undefined)
                    .sort((a, b) => a.confirmationDeadline! - b.confirmationDeadline!);
                setPendingConfirmation(pending[0]);
            };
            recompute();
            s.model.onDidChange(recompute, undefined, trash);
        };

        const existing = chatService.getSession(session.sessionId);
        if (existing) {
            attach(existing);
        } else {
            chatService.onSessionEvent(event => {
                if (event.type === 'created' && event.sessionId === session.sessionId) {
                    const s = chatService.getSession(session.sessionId);
                    if (s) {
                        attach(s);
                    }
                }
            }, undefined, trash);
        }

        return () => trash.dispose();
    }, [session.sessionId, chatService]);

    const handleMouseEnter = React.useCallback((e: React.MouseEvent) => {
        if ((e.target as Element).closest('.theia-chat-session-item-action')) {
            return;
        }
        hoverActiveRef.current = true;
        const target = itemRef.current;
        if (!target) { return; }

        // Don't restore on hover: restoring would promote the item from Restored to Active.
        // For restored items we build a metadata-only tooltip; the rich tooltip is shown only
        // once the session is actually opened.
        const loadedSession = chatService.getSession(session.sessionId);
        const tooltip = loadedSession
            ? buildSessionTooltip(loadedSession, session, chatAgentService, markdownRenderer, hasUnread, descendantNeedsAttention,
                activityService?.getActivity(session.sessionId))
            : buildRestoredSessionTooltip(session, chatAgentService, descendantNeedsAttention);
        // The tooltip may hold a markdown render result; dispose it once the hover is torn down
        // (or right away if we no longer intend to show it).
        if (!hoverActiveRef.current) { tooltip.dispose(); return; }
        hoverService.requestHover({ content: tooltip.element, target, position: 'left', onHide: () => tooltip.dispose() });
    }, [session, chatService, chatAgentService, activityService, hoverService, markdownRenderer, hasUnread, descendantNeedsAttention]);

    React.useEffect(() => () => { hoverActiveRef.current = false; }, []);

    const handleMouseLeave = React.useCallback(() => {
        hoverActiveRef.current = false;
    }, []);

    const handleMouseOver = React.useCallback((e: React.MouseEvent) => {
        if ((e.target as Element).closest('.theia-chat-session-item-action')) {
            hoverActiveRef.current = false;
        }
    }, []);

    const handleKeyDown = React.useCallback((e: React.KeyboardEvent) => {
        if (isActivationKey(e)) {
            e.preventDefault();
            onClick();
        }
    }, [onClick]);

    // A session waiting for input or approval is still working (its request is in progress),
    // so the waiting state takes precedence over the generic working spinner: it signals that the
    // user, not the agent, needs to act.
    const isWorking = status !== undefined && ChatSessionStatus.isInProgress(status);
    const ownWaitingForInput = status !== undefined && ChatSessionStatus.requiresUserAction(status);
    // A row whose (possibly nested) delegated child needs action shows the same bell + dot as a row
    // that needs action itself, so the signal is consistent and stands out even when collapsed.
    const isWaitingForInput = ownWaitingForInput || descendantNeedsAttention === true;
    const showWorking = isWorking && !isWaitingForInput;
    const showUnread = hasUnread && !isWorking && !hasError && !isWaitingForInput;
    const currentActivity = isWorking ? activity : undefined;
    // Some agents ask for a tool approval as a question, which the activity reveals
    const attentionLabel = ownWaitingForInput
        ? (status === 'awaitingApproval' || currentActivity?.kind === 'approval'
            ? nls.localize('theia/ai/ide/requiresApproval', 'Requires your approval')
            : nls.localizeByDefault('Waiting for your input'))
        : nls.localize('theia/ai/ide/childInteractionNeeded', 'A delegated session needs your attention');
    const itemClasses = [
        'theia-chat-session-item',
        isChildSession && 'theia-chat-session-item-child',
        isWaitingForInput && 'theia-chat-session-item-attention',
        showWorking && 'theia-chat-session-item-working',
        hasError && !isWorking && 'theia-chat-session-item-error',
        showUnread && 'theia-chat-session-item-unread'
    ].filter(Boolean).join(' ');

    // While a request is in progress, the row shows what the session is doing: the kind of activity as the icon and its
    // label as the subtitle. A waiting session keeps the warning colour and dot of the bell it replaces.
    const waitingActivityIcon = ownWaitingForInput && currentActivity && ChatSessionActivityKind.isWaitingForUser(currentActivity.kind)
        ? activityIconClass?.(currentActivity)
        : undefined;
    const workingActivityIcon = showWorking && currentActivity && currentActivity.kind !== 'working'
        ? activityIconClass?.(currentActivity)
        : undefined;
    const iconClass = isWaitingForInput
        ? (waitingActivityIcon ?? codicon('bell'))
        : showWorking
            ? (workingActivityIcon ?? `${codicon('loading')} theia-animation-spin`)
            : agentIcon;
    const activityElapsedTime = useElapsedTime(
        currentActivity && !ChatSessionActivityKind.isWaitingForUser(currentActivity.kind) ? currentActivity.since : undefined
    );
    // The time is rendered apart from the label, so that a long label is truncated rather than the time.
    const [subtitle, subtitleTime]: [string, string | undefined] = currentActivity
        ? [currentActivity.label, activityElapsedTime !== undefined && activityElapsedTime >= 1000 ? formatElapsedTime(activityElapsedTime) : undefined]
        : (agentLabel ? [agentLabel, timeAgo] : [timeAgo, undefined]);

    return (
        <div ref={itemRef}
            className={itemClasses}
            role="button"
            tabIndex={0}
            style={{ '--tree-indent': `${currentDepth * 12}px` } as React.CSSProperties}
            onClick={onClick}
            onKeyDown={handleKeyDown}
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
            onMouseOver={handleMouseOver}>
            <div className="theia-chat-session-item-icon-col">
                {hasChildSessions ? (
                    <span className="theia-chat-session-item-expand-icon"
                        onClick={e => {
                            e.stopPropagation();
                            onToggleExpand?.();
                        }}
                        onKeyDown={e => {
                            if (isActivationKey(e)) {
                                e.preventDefault();
                                e.stopPropagation();
                                onToggleExpand?.();
                            }
                        }}
                        onMouseDown={e => e.preventDefault()}
                        role="button"
                        tabIndex={0}
                        aria-expanded={isExpanded}
                        aria-label={isExpanded
                            ? nls.localizeByDefault('Collapse {0}', title)
                            : nls.localizeByDefault('Expand {0}', title)}>
                        <span className={`codicon ${isExpanded ? 'codicon-chevron-down' : 'codicon-chevron-right'}`} />
                    </span>
                ) : (
                    <span className="theia-chat-session-item-expand-icon theia-chat-session-item-expand-placeholder" aria-hidden="true" />
                )}
                <span className="theia-chat-session-item-status-icon">
                    {isRestored && !isWaitingForInput ? (
                        <span className={`${codicon('archive')} theia-chat-session-item-archive-icon`}
                            title={nls.localize('theia/ai/ide/restoredSession', 'Restored session')} />
                    ) : (
                        <span className={`theia-chat-session-item-agent-icon ${iconClass}`}
                            title={isWaitingForInput ? attentionLabel : workingActivityIcon && currentActivity?.label} />
                    )}
                    {workingActivityIcon && (
                        <span className="theia-chat-session-item-activity-ring theia-animation-spin" aria-hidden="true" />
                    )}
                    {showUnread && (
                        <span className="theia-chat-session-item-unread-dot"
                            aria-label={nls.localize('theia/ai/ide/tooltip/unread', 'Unread')} />
                    )}
                    {isWaitingForInput && (
                        <span className="theia-chat-session-item-attention-dot"
                            aria-label={attentionLabel} />
                    )}
                    {pendingConfirmation && <CountdownTimer key={pendingConfirmation.id} response={pendingConfirmation} compact />}
                </span>
            </div>
            <div className="theia-chat-session-item-content">
                <div className="theia-chat-session-item-title-line">
                    <span className="theia-chat-session-item-title" title={title}>{title}</span>
                </div>
                <div className="theia-chat-session-item-subtitle">
                    <span className="theia-chat-session-item-subtitle-label">{subtitle}</span>
                    {subtitleTime && <span className="theia-chat-session-item-subtitle-time">{` · ${subtitleTime}`}</span>}
                </div>
            </div>
            {actions && actions.length > 0 && onAction && (
                <div className="theia-chat-session-item-actions">
                    {actions.map(action => (
                        <button key={action.commandId}
                            className={`theia-chat-session-item-action ${action.iconClass}`}
                            title={action.tooltip ?? ''}
                            {...buttonKeyboardProps(action.tooltip ?? '')}
                            onClick={e => { e.stopPropagation(); onAction(action, session); }} />
                    ))}
                </div>
            )}
        </div>
    );
}
