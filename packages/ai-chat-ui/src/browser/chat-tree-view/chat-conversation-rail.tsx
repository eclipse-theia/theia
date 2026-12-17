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
import * as React from '@theia/core/shared/react';
import { Event } from '@theia/core/lib/common/event';
import { nls } from '@theia/core/lib/common/nls';
import { ChatConversationRailMarker, ChatConversationRailMarkerKind } from './chat-conversation-rail-service.js';
import { codicon } from '@theia/core/lib/browser';

export interface ChatConversationRailProps {
    markers: ChatConversationRailMarker[];
    /** Ids of the requests that are on screen. Has to return the same set until {@link onDidChangeActiveRequestIds} fires. */
    getActiveRequestIds: () => ReadonlySet<string>;
    onDidChangeActiveRequestIds: Event<void>;
    onReveal: (marker: ChatConversationRailMarker) => void;
}

const MARKER_ICONS: Record<Exclude<ChatConversationRailMarkerKind, 'request'>, string> = {
    decision: 'check',
    waiting: 'bell',
    error: 'error'
};

export const ChatConversationRail = ({ markers, onReveal, getActiveRequestIds, onDidChangeActiveRequestIds }: ChatConversationRailProps): React.ReactNode => {
    // The rail subscribes on its own, so that scrolling the conversation renders the rail only and not the whole chat view.
    const subscribe = React.useCallback((listener: () => void) => {
        const subscription = onDidChangeActiveRequestIds(listener);
        return () => subscription.dispose();
    }, [onDidChangeActiveRequestIds]);
    const activeRequestIds = React.useSyncExternalStore(subscribe, getActiveRequestIds);

    // eslint-disable-next-line no-null/no-null
    const railRef = React.useRef<HTMLDivElement>(null);

    // Keep the active markers in view when the markers do not fit and the rail scrolls.
    React.useEffect(() => {
        const rail = railRef.current;
        const active = rail?.querySelectorAll<HTMLElement>('.theia-ChatConversationRail-marker.active');
        if (!rail || !active?.length) {
            return;
        }
        const first = active[0];
        const last = active[active.length - 1];
        if (first.offsetTop < rail.scrollTop) {
            rail.scrollTop = first.offsetTop;
        } else if (last.offsetTop + last.offsetHeight > rail.scrollTop + rail.clientHeight) {
            rail.scrollTop = last.offsetTop + last.offsetHeight - rail.clientHeight;
        }
    }, [activeRequestIds, markers]);

    /** Id of the marker that had the focus last. */
    const [focusedMarkerId, setFocusedMarkerId] = React.useState<string>();
    // The rail is a single tab stop (roving tabindex): the marker focused last, or else the first one on screen.
    const tabStop = markers.find(marker => marker.id === focusedMarkerId)
        ?? markers.find(marker => activeRequestIds.has(marker.requestId))
        ?? markers[0];

    const handleFocus = React.useCallback((event: React.FocusEvent<HTMLDivElement>) => {
        setFocusedMarkerId(event.target.dataset.markerId);
    }, []);

    const handleKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('.theia-ChatConversationRail-marker'));
        const next = getNextMarkerIndex(event.key, buttons.indexOf(event.target as HTMLElement), buttons.length);
        if (next !== undefined) {
            event.preventDefault();
            buttons[next].focus();
        }
    }, []);

    return <div
        ref={railRef}
        className='theia-ChatConversationRail'
        role='navigation'
        aria-label={nls.localize('theia/ai/chat-ui/conversationOverview', 'Conversation Overview')}
        onFocus={handleFocus}
        onKeyDown={handleKeyDown}
    >
        {markers.map(marker => <ChatConversationRailMarkerView
            key={marker.id}
            marker={marker}
            onReveal={onReveal}
            active={activeRequestIds.has(marker.requestId)}
            tabStop={marker === tabStop}
        />)}
    </div>;
};

/** The index of the marker an arrow key, `Home` or `End` moves the focus to, or `undefined` for any other key. */
export const getNextMarkerIndex = (key: string, current: number, count: number): number | undefined => {
    switch (key) {
        case 'ArrowDown': return Math.min(current + 1, count - 1);
        case 'ArrowUp': return Math.max(current - 1, 0);
        case 'Home': return 0;
        case 'End': return count - 1;
        default: return undefined;
    }
};

interface ChatConversationRailMarkerViewProps {
    marker: ChatConversationRailMarker;
    onReveal: (marker: ChatConversationRailMarker) => void;
    active: boolean;
    /** Whether the marker is the one that the `Tab` key reaches. */
    tabStop: boolean;
}

const ChatConversationRailMarkerView = ({ marker, onReveal, active, tabStop }: ChatConversationRailMarkerViewProps): React.ReactNode => {
    const handleClick = React.useCallback(() => onReveal(marker), [marker, onReveal]);
    const label = getMarkerLabel(marker.kind);
    return <button
        className={`theia-ChatConversationRail-marker${active ? ' active' : ''}`}
        aria-label={label}
        title={label}
        tabIndex={tabStop ? 0 : -1}
        data-marker-id={marker.id}
        onClick={handleClick}
    >
        <ChatConversationRailMarkerGlyph kind={marker.kind} />
    </button>;
};

const getMarkerLabel = (kind: ChatConversationRailMarkerKind): string => {
    switch (kind) {
        case 'decision': return nls.localize('theia/ai/chat-ui/conversationOverviewDecision', 'Go to decision');
        case 'waiting': return nls.localize('theia/ai/chat-ui/conversationOverviewWaiting', 'Go to pending decision');
        case 'error': return nls.localize('theia/ai/chat-ui/conversationOverviewError', 'Go to error');
        default: return nls.localize('theia/ai/chat-ui/conversationOverviewRequest', 'Go to request');
    }
};

const ChatConversationRailMarkerGlyph = ({ kind }: { kind: ChatConversationRailMarkerKind }): React.ReactNode =>
    kind === 'request'
        ? <span className='theia-ChatConversationRail-dot' />
        : <span className={`${codicon(MARKER_ICONS[kind])} theia-ChatConversationRail-icon ${kind}`} />;
