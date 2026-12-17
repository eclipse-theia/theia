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
import { codicon, HoverService } from '@theia/core/lib/browser';
import { Event } from '@theia/core/lib/common/event';
import { nls } from '@theia/core/lib/common/nls';
import { ChatConversationRailMarker, ChatConversationRailMarkerKind, ChatConversationRailPreview } from './chat-conversation-rail-service.js';

const MARKER_SELECTOR = '.theia-ChatConversationRail-marker';

export interface ChatConversationRailProps {
    markers: ChatConversationRailMarker[];
    /** Ids of the markers that point into a collapsed message. They are shown dimmed. */
    dimmedMarkerIds: ReadonlySet<string>;
    /** Ids of the requests that are on screen. Has to return the same set until {@link onDidChangeActiveRequestIds} fires. */
    getActiveRequestIds: () => ReadonlySet<string>;
    onDidChangeActiveRequestIds: Event<void>;
    onReveal: (marker: ChatConversationRailMarker) => void;
    /** Returns what the hover of the given marker shows. Called when the hover is requested, so that it is up to date. */
    getPreview: (marker: ChatConversationRailMarker) => ChatConversationRailPreview | undefined;
    hoverService: HoverService;
}

export const ChatConversationRail = (
    { markers, dimmedMarkerIds, onReveal, getPreview, hoverService, getActiveRequestIds, onDidChangeActiveRequestIds }: ChatConversationRailProps
): React.ReactNode => {
    // The rail subscribes on its own, so that scrolling the conversation renders the rail only and not the whole chat view.
    const subscribe = React.useCallback((listener: () => void) => {
        const subscription = onDidChangeActiveRequestIds(listener);
        return () => subscription.dispose();
    }, [onDidChangeActiveRequestIds]);
    const activeRequestIds = React.useSyncExternalStore(subscribe, getActiveRequestIds);

    /** The element that holds the markers. It scrolls when they do not fit at their minimum spacing. */
    // eslint-disable-next-line no-null/no-null
    const scrollerRef = React.useRef<HTMLDivElement>(null);
    useActiveMarkersInView(scrollerRef, activeRequestIds, markers);
    const [hiddenMarkers, measureHiddenMarkers] = useHiddenMarkers(scrollerRef, markers);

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
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(MARKER_SELECTOR));
        const next = getNextMarkerIndex(event.key, buttons.indexOf(event.target as HTMLElement), buttons.length);
        if (next !== undefined) {
            event.preventDefault();
            buttons[next].focus();
        }
    }, []);

    // The position of each request in the conversation, to tell the markers apart by their label.
    const requestNumbers = React.useMemo(() => {
        const numbers = new Map<string, number>();
        markers.forEach(marker => numbers.has(marker.requestId) || numbers.set(marker.requestId, numbers.size + 1));
        return numbers;
    }, [markers]);

    return <div
        className='theia-ChatConversationRail'
        role='navigation'
        aria-label={nls.localize('theia/ai/chat-ui/conversationOverview', 'Conversation Overview')}
        onFocus={handleFocus}
        onKeyDown={handleKeyDown}
    >
        <ChatConversationRailIndicator direction='above' hiddenMarkers={hiddenMarkers.above} onReveal={onReveal} />
        <div ref={scrollerRef} className='theia-ChatConversationRail-markers' onScroll={measureHiddenMarkers}>
            {markers.map(marker => <ChatConversationRailMarkerView
                key={marker.id}
                marker={marker}
                onReveal={onReveal}
                getPreview={getPreview}
                hoverService={hoverService}
                requestNumber={requestNumbers.get(marker.requestId) ?? 0}
                active={activeRequestIds.has(marker.requestId)}
                dimmed={dimmedMarkerIds.has(marker.id)}
                tabStop={marker === tabStop}
            />)}
        </div>
        <ChatConversationRailIndicator direction='below' hiddenMarkers={hiddenMarkers.below} onReveal={onReveal} />
    </div>;
};

/** Keeps the markers of the messages on screen in view when the markers do not fit and the rail scrolls. */
const useActiveMarkersInView = (
    scrollerRef: React.RefObject<HTMLDivElement | null>, activeRequestIds: ReadonlySet<string>, markers: ChatConversationRailMarker[]
): void => {
    React.useEffect(() => {
        const scroller = scrollerRef.current;
        const active = scroller?.querySelectorAll<HTMLElement>(`${MARKER_SELECTOR}.active`);
        if (!scroller || !active?.length) {
            return;
        }
        const first = active[0];
        const last = active[active.length - 1];
        if (first.offsetTop < scroller.scrollTop) {
            scroller.scrollTop = first.offsetTop;
        } else if (last.offsetTop + last.offsetHeight > scroller.scrollTop + scroller.clientHeight) {
            scroller.scrollTop = last.offsetTop + last.offsetHeight - scroller.clientHeight;
        }
    }, [scrollerRef, activeRequestIds, markers]);
};

interface HiddenMarkers {
    /** The markers that are scrolled out at the top of the rail, in the order of the conversation. */
    above: ChatConversationRailMarker[];
    /** The markers that are scrolled out at the bottom of the rail, in the order of the conversation. */
    below: ChatConversationRailMarker[];
}

/**
 * Tracks the markers that are scrolled out of the rail.
 * Returns them together with the function that measures them again, which is to be called when the rail scrolls.
 */
const useHiddenMarkers = (scrollerRef: React.RefObject<HTMLDivElement | null>, markers: ChatConversationRailMarker[]): [HiddenMarkers, () => void] => {
    const [indexes, setIndexes] = React.useState<HiddenMarkerIndexes>(NO_HIDDEN_MARKERS);
    const measure = React.useCallback(() => {
        const scroller = scrollerRef.current;
        // Without a height the rail is not laid out, e.g. while the view is hidden.
        if (!scroller?.clientHeight) {
            return;
        }
        const positions = Array.from(scroller.querySelectorAll<HTMLElement>(MARKER_SELECTOR))
            .map(button => ({ top: button.offsetTop, bottom: button.offsetTop + button.offsetHeight }));
        const next = getHiddenMarkerIndexes(positions, scroller.scrollTop, scroller.scrollTop + scroller.clientHeight);
        // Keep the state when nothing changed, as this runs after every render.
        setIndexes(current => current.above.join() === next.above.join() && current.below.join() === next.below.join() ? current : next);
    }, [scrollerRef]);
    // After every render, as the markers and the height of the rail change without an event of the rail.
    React.useEffect(measure);
    const hidden = React.useMemo(() => ({
        // The indexes can be those of the markers of the previous render.
        above: indexes.above.map(index => markers[index]).filter(marker => !!marker),
        below: indexes.below.map(index => markers[index]).filter(marker => !!marker)
    }), [indexes, markers]);
    return [hidden, measure];
};

export interface HiddenMarkerIndexes {
    /** Indexes of the markers that are scrolled out at the top of the rail, in order. */
    above: number[];
    /** Indexes of the markers that are scrolled out at the bottom of the rail, in order. */
    below: number[];
}

const NO_HIDDEN_MARKERS: HiddenMarkerIndexes = { above: [], below: [] };

/**
 * Determines the markers that are scrolled out of the rail.
 * The positions of the markers and the visible range are offsets in the scrolled content of the rail.
 */
export const getHiddenMarkerIndexes = (markers: { top: number, bottom: number }[], visibleTop: number, visibleBottom: number): HiddenMarkerIndexes => {
    const hidden: HiddenMarkerIndexes = { above: [], below: [] };
    markers.forEach((marker, index) => {
        if (marker.bottom <= visibleTop) {
            hidden.above.push(index);
        } else if (marker.top >= visibleBottom) {
            hidden.below.push(index);
        }
    });
    return hidden;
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
    /** Whether the marker points into a collapsed message. */
    dimmed: boolean;
    /** Whether the marker is the one that the `Tab` key reaches. */
    tabStop: boolean;
}

const ChatConversationRailMarkerView = (
    { marker, onReveal, getPreview, hoverService, requestNumber, active, dimmed, tabStop }: ChatConversationRailMarkerViewProps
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
        className={`theia-ChatConversationRail-marker${active ? ' active' : ''}${dimmed ? ' dimmed' : ''}`}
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

/** The icons are circles like the dot of a request where possible, so that the markers look alike in size. */
const MARKER_ICONS: Record<Exclude<ChatConversationRailMarkerKind, 'request'>, string> = {
    decision: 'pass',
    waiting: 'bell',
    error: 'error'
};

const ChatConversationRailMarkerGlyph = ({ kind }: { kind: ChatConversationRailMarkerKind }): React.ReactNode =>
    kind === 'request'
        ? <span className='theia-ChatConversationRail-dot' />
        : <span className={`${codicon(MARKER_ICONS[kind])} theia-ChatConversationRail-icon ${kind}`} />;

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

interface ChatConversationRailIndicatorProps {
    direction: 'above' | 'below';
    /** The markers that are scrolled out of the rail in the direction of the indicator, in the order of the conversation. */
    hiddenMarkers: ChatConversationRailMarker[];
    onReveal: (marker: ChatConversationRailMarker) => void;
}

/** Shows that the rail has more markers in a direction. Takes the color of the most important one and reveals the nearest of that kind. */
const ChatConversationRailIndicator = ({ direction, hiddenMarkers, onReveal }: ChatConversationRailIndicatorProps): React.ReactNode => {
    const kind = getMostImportantMarkerKind(hiddenMarkers);
    const handleClick = React.useCallback(() => {
        const matches = (marker: ChatConversationRailMarker) => !kind || marker.kind === kind;
        const target = direction === 'above' ? hiddenMarkers.findLast(matches) : hiddenMarkers.find(matches);
        if (target) {
            onReveal(target);
        }
    }, [direction, hiddenMarkers, kind, onReveal]);
    if (!hiddenMarkers.length) {
        return undefined;
    }
    const label = direction === 'above'
        ? nls.localize('theia/ai/chat-ui/conversationOverviewMoreAbove', 'More markers above')
        : nls.localize('theia/ai/chat-ui/conversationOverviewMoreBelow', 'More markers below');
    return <button
        className={`theia-ChatConversationRail-indicator ${direction} ${kind ?? ''}`}
        aria-label={label}
        title={label}
        // Not a tab stop: the rail is a single one, and the arrow keys reach every marker.
        tabIndex={-1}
        onClick={handleClick}
    >
        <span className={codicon(direction === 'above' ? 'chevron-up' : 'chevron-down')} />
    </button>;
};

/** The kind of the most important of the given markers: a pending decision, then an error. `undefined` if there is neither. */
export const getMostImportantMarkerKind = (markers: ChatConversationRailMarker[]): 'waiting' | 'error' | undefined => {
    if (markers.some(marker => marker.kind === 'waiting')) {
        return 'waiting';
    }
    return markers.some(marker => marker.kind === 'error') ? 'error' : undefined;
};
