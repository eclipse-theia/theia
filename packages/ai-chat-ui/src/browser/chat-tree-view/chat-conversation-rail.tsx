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
import { ChatConversationRailMarker, ChatConversationRailMarkerKind, ChatConversationRailPreview } from './chat-conversation-rail-service.js';
import { codicon, HoverService } from '@theia/core/lib/browser';

export interface ChatConversationRailProps {
    markers: ChatConversationRailMarker[];
    /** Ids of the requests that are on screen. Has to return the same set until {@link onDidChangeActiveRequestIds} fires. */
    getActiveRequestIds: () => ReadonlySet<string>;
    onDidChangeActiveRequestIds: Event<void>;
    onReveal: (marker: ChatConversationRailMarker) => void;
    /** Returns what the hover of the given marker shows. Called when the hover is requested, so that it is up to date. */
    getPreview: (marker: ChatConversationRailMarker) => ChatConversationRailPreview | undefined;
    hoverService: HoverService;
}

const MARKER_ICONS: Record<Exclude<ChatConversationRailMarkerKind, 'request'>, string> = {
    decision: 'check',
    waiting: 'bell',
    error: 'error'
};

export const ChatConversationRail = (
    { markers, onReveal, getPreview, hoverService, getActiveRequestIds, onDidChangeActiveRequestIds }: ChatConversationRailProps
): React.ReactNode => {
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

    // The position of each request in the conversation, to tell the markers apart by their label.
    const requestNumbers = React.useMemo(() => {
        const numbers = new Map<string, number>();
        markers.forEach(marker => numbers.has(marker.requestId) || numbers.set(marker.requestId, numbers.size + 1));
        return numbers;
    }, [markers]);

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
            getPreview={getPreview}
            hoverService={hoverService}
            requestNumber={requestNumbers.get(marker.requestId) ?? 0}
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
    getPreview: (marker: ChatConversationRailMarker) => ChatConversationRailPreview | undefined;
    hoverService: HoverService;
    /** The position of the request of the marker in the conversation, starting at 1. */
    requestNumber: number;
    active: boolean;
    /** Whether the marker is the one that the `Tab` key reaches. */
    tabStop: boolean;
}

const ChatConversationRailMarkerView = (
    { marker, onReveal, getPreview, hoverService, requestNumber, active, tabStop }: ChatConversationRailMarkerViewProps
): React.ReactNode => {
    const handleClick = React.useCallback(() => onReveal(marker), [marker, onReveal]);

    const showPreview = React.useCallback((target: HTMLElement, skipHoverDelay: boolean) => {
        const preview = getPreview(marker);
        if (preview) {
            // The rail is at the right edge of the view, so the preview opens towards the conversation.
            hoverService.requestHover({ content: createPreviewElement(preview), target, position: 'left', skipHoverDelay });
        }
    }, [marker, getPreview, hoverService]);
    const handleMouseEnter = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => showPreview(event.currentTarget, false), [showPreview]);
    // Only for the focus of the keyboard: after a click the marker is focused as well, and the preview would cover the revealed message.
    const handleFocus = React.useCallback((event: React.FocusEvent<HTMLButtonElement>) => {
        if (event.currentTarget.matches(':focus-visible')) {
            showPreview(event.currentTarget, true);
        }
    }, [showPreview]);
    const handleBlur = React.useCallback(() => hoverService.cancelHover(), [hoverService]);

    return <button
        className={`theia-ChatConversationRail-marker${active ? ' active' : ''}`}
        aria-label={getMarkerLabel(marker.kind, requestNumber)}
        tabIndex={tabStop ? 0 : -1}
        data-marker-id={marker.id}
        onClick={handleClick}
        onMouseEnter={handleMouseEnter}
        onFocus={handleFocus}
        onBlur={handleBlur}
    >
        <ChatConversationRailMarkerGlyph kind={marker.kind} />
    </button>;
};

/** The accessible name of a marker. It names the request by its position, as the preview is not read by screen readers. */
const getMarkerLabel = (kind: ChatConversationRailMarkerKind, requestNumber: number): string => {
    switch (kind) {
        case 'decision': return nls.localize('theia/ai/chat-ui/conversationOverviewDecision', 'Go to decision of request {0}', requestNumber);
        case 'waiting': return nls.localize('theia/ai/chat-ui/conversationOverviewWaiting', 'Go to pending decision of request {0}', requestNumber);
        case 'error': return nls.localize('theia/ai/chat-ui/conversationOverviewError', 'Go to error of request {0}', requestNumber);
        default: return nls.localize('theia/ai/chat-ui/conversationOverviewRequest', 'Go to request {0}', requestNumber);
    }
};

/** Builds the content of the hover of a marker. The text is set as text content, so that it is shown as it is and never interpreted. */
const createPreviewElement = (preview: ChatConversationRailPreview): HTMLElement => {
    const element = document.createElement('div');
    element.className = 'theia-ChatConversationRail-preview';
    const title = document.createElement('div');
    title.className = 'theia-ChatConversationRail-preview-title';
    title.textContent = preview.title;
    element.appendChild(title);
    if (preview.detail) {
        const detail = document.createElement('div');
        detail.className = 'theia-ChatConversationRail-preview-detail';
        detail.textContent = preview.detail;
        element.appendChild(detail);
    }
    return element;
};

const ChatConversationRailMarkerGlyph = ({ kind }: { kind: ChatConversationRailMarkerKind }): React.ReactNode =>
    kind === 'request'
        ? <span className='theia-ChatConversationRail-dot' />
        : <span className={`${codicon(MARKER_ICONS[kind])} theia-ChatConversationRail-icon ${kind}`} />;
