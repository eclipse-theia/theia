// *****************************************************************************
// Copyright (C) 2022 Ericsson and others.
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

import { inject, injectable } from 'inversify';
import { Disposable, DisposableCollection, disposableTimeout, isOSX, PreferenceService } from '../common/index.js';
import { MarkdownString } from '../common/markdown-rendering/markdown-string.js';
import { animationFrame } from './browser.js';
import { wireMarkdownLinkHandler } from './markdown-rendering/markdown-link-handler.js';
import { CoreMarkdownRenderer, MarkdownRenderer } from './markdown-rendering/markdown-renderer.js';
import { OpenerService } from './opener-service.js';

import '../../src/browser/style/hover-service.css';

export type HoverPosition = 'left' | 'right' | 'top' | 'bottom';

/** Where a hover is placed: on a side of its target, or at the mouse pointer (`'cursor'`). */
export type HoverPlacement = HoverPosition | 'cursor';

/** A location in the client coordinates of the target's window, as a `MouseEvent` gives it. */
export interface PointerLocation {
    readonly clientX: number;
    readonly clientY: number;
}

// Threshold, in milliseconds, over which a mouse movement is not considered
// quick enough as to be ignored
const quickMouseThresholdMillis = 200;

// Distance, in pixels, kept between the pointer and a hover placed at it. With its corner on the pointer,
// the box would appear underneath it, and the resulting `mouseout` would cancel the hover that just opened.
const cursorClearance = 12;

export namespace HoverPosition {
    export function invertIfNecessary(position: HoverPosition, target: DOMRect, host: DOMRect, totalWidth: number, totalHeight: number): HoverPosition {
        if (position === 'left') {
            if (target.left - host.width - 5 < 0) {
                return 'right';
            }
        } else if (position === 'right') {
            if (target.right + host.width + 5 > totalWidth) {
                return 'left';
            }
        } else if (position === 'top') {
            if (target.top - host.height - 5 < 0) {
                return 'bottom';
            }
        } else if (position === 'bottom') {
            if (target.bottom + host.height + 5 > totalHeight) {
                return 'top';
            }
        }
        return position;
    }

    /**
     * Tests whether a hover of the given dimensions fits next to its target in the given
     * position without extending beyond the window bounds.
     */
    export function fits(position: HoverPosition, target: DOMRect, host: DOMRect, totalWidth: number, totalHeight: number): boolean {
        if (position === 'left') {
            return target.left - host.width - 5 >= 0;
        } else if (position === 'right') {
            return target.right + host.width + 5 <= totalWidth;
        } else if (position === 'top') {
            return target.top - host.height - 5 >= 0;
        } else {
            return target.bottom + host.height + 5 <= totalHeight;
        }
    }
}

export interface HoverRequest {
    content: string | MarkdownString | HTMLElement
    target: HTMLElement
    /**
     * The position where the hover should appear.
     * Note that the hover service will try to invert the position (i.e. right -> left)
     * if the specified content does not fit in the window next to the target element.
     * `'cursor'` places the hover at the mouse pointer instead: above it and to its right, where that fits.
     * Such a hover follows the pointer until it is shown, and then stays where it is.
     */
    position: HoverPlacement
    /**
     * Where the pointer is when a hover at the `'cursor'` is requested: pass the mouse event that the hover is
     * requested for. Without it, the hover is placed at the top right corner of the target until the pointer moves.
     */
    pointer?: PointerLocation;
    /**
     * Milliseconds to wait before the hover is shown, in place of the delay set by the `workbench.hover.delay`
     * preference. Ignored with `skipHoverDelay`.
     */
    delay?: number;
    /**
     * Identifies the hover across requests. While a hover at the `'cursor'` waits to be shown or is shown, a request
     * with its `id` for the same target updates it in place: the hover takes the request's content and moves to its
     * `pointer`, without the flicker of rendering it again or restarting its delay. This suits a hover that follows the
     * pointer, requested again on every mouse move. Its other properties stay those of the request that started it.
     */
    id?: string;
    /**
     * Additional css classes that should be added to the hover box.
     * Used to style certain boxes different e.g. for the extended tab preview.
     */
    cssClasses?: string[]
    /**
     * A function to render a visual preview on the hover.
     * Function that takes the desired width and returns a HTMLElement to be rendered.
     */
    visualPreview?: (width: number) => HTMLElement | undefined;
    /**
     * Indicates if the hover contains interactive/clickable items.
     * When true, the hover will register a click handler to allow interaction with elements in the hover area.
     */
    interactive?: boolean;
    /**
     * If implemented, this method will be called when the hover is no longer shown or no longer scheduled to be shown,
     * also when it is cancelled or dropped before it was shown.
     */
    onHide?(): void;
    /**
     * When true, the hover will be shown immediately without any delay.
     * Useful for explicitly triggered hovers (e.g., on click) where the user expects instant feedback.
     * @default false
     */
    skipHoverDelay?: boolean;
}

@injectable()
export class HoverService {
    protected static hostClassName = 'theia-hover';
    protected static styleSheetId = 'theia-hover-style';
    @inject(PreferenceService) protected readonly preferences: PreferenceService;

    // Inject CoreMarkdownRenderer rather than the MarkdownRenderer symbol,
    // which is rebound by Monaco to a renderer that strips code block content.
    @inject(CoreMarkdownRenderer) protected readonly markdownRenderer: MarkdownRenderer;

    @inject(OpenerService) protected readonly openerService: OpenerService;

    protected _hoverHost: HTMLElement | undefined;
    /**
     * The host of the current hover, which may live in a secondary window's document.
     * Resolving against the main document here instead would silently replace the host
     * whenever the current hover lives in another document, detaching the dismissal
     * listeners and `unRenderHover` from the host that is actually rendered.
     */
    protected get hoverHost(): HTMLElement {
        return this._hoverHost ?? this.getOrCreateHoverHost(document);
    }

    /**
     * Returns the host element to render hovers into for the given document, creating it if the
     * current one belongs to a different document. A host is always created in the document it is
     * shown in: adopting a host into another document would let it outlive its window, and touching
     * it after that window was closed breaks (and in Electron crashes) the application.
     */
    protected getOrCreateHoverHost(targetDocument: Document): HTMLElement {
        if (!this._hoverHost || this._hoverHost.ownerDocument !== targetDocument) {
            this._hoverHost = targetDocument.createElement('div');
            this._hoverHost.classList.add(HoverService.hostClassName);
            this._hoverHost.style.position = 'absolute';
            this._hoverHost.setAttribute('popover', 'hint');
        }
        return this._hoverHost;
    }
    protected pendingTimeout: Disposable | undefined;
    protected hoverTarget: HTMLElement | undefined;
    /** Identifies the latest render so that superseded renders can detect they are stale. */
    protected renderSequence = 0;
    protected lastHidHover = Date.now();
    protected readonly disposeOnHide = new DisposableCollection();
    /** What rendering the content of the current hover set up: released when the content is replaced or hidden. */
    protected readonly disposeOnContentChange = new DisposableCollection();
    /**
     * The request of the current hover, waiting to be shown or shown. Requests that update the hover in place
     * (see {@link HoverRequest.id}) replace only its {@link currentContent}.
     */
    protected currentRequest: HoverRequest | undefined;
    /** The id of the current hover, as its request gives it. */
    protected currentHoverId: string | undefined;
    /** The content of the current hover, from the latest request that updated it. */
    protected currentContent: HoverRequest['content'] | undefined;
    /** The content rendered into the host for the current hover, once its render has started. */
    protected renderedContent: HoverRequest['content'] | undefined;
    /** Whether the current hover is on screen, its render having placed it. */
    protected hoverShown = false;
    /** Where the pointer was last seen, for a hover at the `'cursor'`; `undefined` while that is not known. */
    protected pointerPosition: PointerLocation | undefined;

    /** Requests a hover, which replaces the current one unless it updates it in place (see {@link HoverRequest.id}). */
    requestHover(request: HoverRequest): void {
        if (this.canUpdateInPlace(request)) {
            this.updateInPlace(request);
            return;
        }
        this.cancelHover();
        const targetWindow = request.target.ownerDocument.defaultView;
        if (!targetWindow || targetWindow.closed) {
            // the window hosting the target is already gone, e.g. a closed secondary window:
            // its document must not be touched anymore
            request.onHide?.();
            return;
        }
        this.currentRequest = request;
        this.currentHoverId = request.id;
        this.currentContent = request.content;
        if (request.onHide) {
            // also when the hover is cancelled or dropped before it is shown
            this.disposeOnHide.push({ dispose: request.onHide.bind(request) });
        }
        this.pointerPosition = request.pointer && { clientX: request.pointer.clientX, clientY: request.pointer.clientY };
        const tracking = request.position === 'cursor' ? this.trackPointer(request.target) : Disposable.NULL;
        const delay = request.skipHoverDelay ? 0 : request.delay ?? this.getHoverDelay();
        this.pendingTimeout = new DisposableCollection(tracking, disposableTimeout(() => {
            tracking.dispose();
            this.renderHover(request);
        }, delay));
        this.hoverTarget = request.target;
        // resolve the host for the target's document up front so that the listeners below attach to the host that will be rendered
        this.getOrCreateHoverHost(request.target.ownerDocument);
        this.listenForWindowClose(request.target);
        this.listenForMouseOut();
        this.listenForMouseClick(request);
    }

    /**
     * Keeps {@link pointerPosition} up to date while a hover at the `'cursor'` waits to be shown: the pointer does not
     * wait with it, and a hover placed where the pointer was when it was requested can end up under the pointer.
     * Once the target has left the document, the pointer moving drops the hover, which would otherwise appear
     * wherever the pointer has gone.
     */
    protected trackPointer(target: HTMLElement): Disposable {
        const targetDocument = target.ownerDocument;
        const handleMouseMove = (e: MouseEvent) => {
            if (!target.isConnected) {
                this.cancelHover();
                return;
            }
            this.pointerPosition = { clientX: e.clientX, clientY: e.clientY };
        };
        targetDocument.addEventListener('mousemove', handleMouseMove, true);
        return Disposable.create(() => targetDocument.removeEventListener('mousemove', handleMouseMove, true));
    }

    /**
     * Whether the request can update the current hover, waiting to be shown or shown, in place. Not when its target has
     * left the document and no pointer location is known: the hover would be placed against the empty rectangle the
     * target measures as, so it is requested afresh instead, and dropped by {@link dropIfDetached}.
     */
    protected canUpdateInPlace(request: HoverRequest): boolean {
        const current = this.currentRequest;
        return !!current && request.id !== undefined && request.id === this.currentHoverId
            && request.position === 'cursor' && current.position === 'cursor'
            && request.target === current.target
            && (request.target.isConnected || !!request.pointer || !!this.pointerPosition);
    }

    /**
     * Gives the current hover the request's content and pointer location. A hover waiting to be shown takes them when
     * it is rendered; otherwise the content is put into the host, unless it is there already, and a shown hover moves
     * to the pointer.
     */
    protected updateInPlace(request: HoverRequest): void {
        const current = this.currentRequest!;
        if (request.pointer) {
            this.pointerPosition = { clientX: request.pointer.clientX, clientY: request.pointer.clientY };
        }
        this.currentContent = request.content;
        if (this.renderedContent === undefined) {
            return;
        }
        const host = this.hoverHost;
        if (this.hoverShown) {
            // measured where it does not touch the edge of the window, which would wrap its content, as in `renderHover`
            host.style.left = '0px';
            host.style.top = '0px';
        }
        if (request.content !== this.renderedContent) {
            this.disposeOnContentChange.dispose();
            host.replaceChildren();
            const firstChild = this.renderContent(host, request.content);
            this.renderedContent = request.content;
            this.renderVisualPreview(host, current, firstChild);
        }
        if (this.hoverShown) {
            this.setHostPosition(current.target, host, 'cursor');
        }
    }

    /**
     * Cancels the hover when the window hosting the target element goes away, e.g. when the
     * secondary window containing the target is closed: neither the hover host nor any listeners
     * may outlive the document they belong to.
     */
    protected listenForWindowClose(target: HTMLElement): void {
        const targetWindow = target.ownerDocument.defaultView;
        if (!targetWindow || targetWindow === window) {
            return;
        }
        const handlePageHide = () => this.cancelHover();
        targetWindow.addEventListener('pagehide', handlePageHide);
        this.disposeOnHide.push({ dispose: () => targetWindow.removeEventListener('pagehide', handlePageHide) });
    }

    protected getHoverDelay(): number {
        return Date.now() - this.lastHidHover < quickMouseThresholdMillis
            ? 0
            : this.preferences.get('workbench.hover.delay', isOSX ? 1500 : 500);
    }

    protected async renderHover(request: HoverRequest): Promise<void> {
        const { target, position, cssClasses, interactive } = request;
        const targetWindow = target.ownerDocument.defaultView;
        if (!targetWindow || targetWindow.closed) {
            // the window hosting the target is already gone, e.g. a closed secondary window:
            // its document must not be touched anymore
            return;
        }
        if (this.dropIfDetached(request)) {
            return;
        }
        const host = this.getOrCreateHoverHost(target.ownerDocument);
        const sequence = ++this.renderSequence;
        if (cssClasses) {
            host.classList.add(...cssClasses);
        }
        // the content of the latest request that updated the hover in place while it waited
        const content = this.currentRequest === request ? this.currentContent ?? request.content : request.content;
        const firstChild = this.renderContent(host, content);
        if (this.currentRequest === request) {
            this.renderedContent = content;
        }
        // browsers might insert linebreaks when the hover appears at the edge of the window
        // resetting the position prevents that
        host.style.left = '0px';
        host.style.top = '0px';
        // Keep the host hidden while it is parked at (0,0) for measurement. A visible popover there
        // would, for a target in the upper-left of the viewport (e.g. a view docked in the left panel),
        // flash over the target for one frame. That steals the pointer from the target, whose mouse-leave
        // handler then cancels the hover, and the cycle repeats: the tooltip flickers and never settles.
        // `visibility: hidden` still lays the host out (so it can be measured) but is not hit-tested.
        host.style.visibility = 'hidden';
        // Render the hover in the document of the target: it may be hosted in a secondary window,
        // whose coordinate space is unrelated to the main window's.
        target.ownerDocument.body.append(host);
        if (!host.matches(':popover-open')) {
            host.showPopover();
        }
        this.listenForPopoverClose(host);

        if (interactive) {
            // Add a click handler to the hover host to ensure clicks within the hover area work properly
            const clickHandler = (e: MouseEvent) => {
                // Let click events within the hover area be processed by their handlers
                // but prevent them from triggering document handlers that might dismiss the tooltip
                e.stopImmediatePropagation();
            };
            host.addEventListener('click', clickHandler);
            this.disposeOnHide.push({ dispose: () => host.removeEventListener('click', clickHandler) });
        }

        this.renderVisualPreview(host, request, firstChild);

        await this.hostAnimationFrame(target); // Allow the browser to size the host
        if (sequence !== this.renderSequence || !host.isConnected) {
            // this hover was cancelled or superseded by a newer one while waiting for the animation
            // frame: it must neither reposition nor reveal the host
            return;
        }
        if (this.dropIfDetached(request)) {
            return;
        }
        const updatedPosition = this.setHostPosition(target, host, position);
        // Reveal the host only once it sits at its final position, so it never overlaps the target while
        // parked at (0,0). Dropping the declaration rather than assigning a value hands `visibility` back
        // to the stylesheet, which is where it comes from for every hover but the one being measured.
        host.style.removeProperty('visibility');
        if (this.currentRequest === request) {
            this.hoverShown = true;
        }
        this.listenForPointerLeavingDetachedTarget(target, host);

        this.disposeOnHide.push({
            dispose: () => {
                this.lastHidHover = Date.now();
                host.classList.remove(updatedPosition);
                if (cssClasses) {
                    host.classList.remove(...cssClasses);
                }
            }
        });
    }

    /**
     * The browser closes a hover on its own, e.g. on Escape or a click outside of it: the hover is cancelled then, so
     * that the next request shows it again rather than update the closed host. The `toggle` event of the service's own
     * closing arrives after the cancellation has removed this listener.
     */
    protected listenForPopoverClose(host: HTMLElement): void {
        const handleToggle = (e: Event) => {
            if ((e as ToggleEvent).newState === 'closed') {
                this.cancelHover();
            }
        };
        host.addEventListener('toggle', handleToggle);
        this.disposeOnHide.push({ dispose: () => host.removeEventListener('toggle', handleToggle) });
    }

    /**
     * Renders the content into the host.
     * @returns the element that holds the content, or `undefined` for text.
     */
    protected renderContent(host: HTMLElement, content: HoverRequest['content']): HTMLElement | undefined {
        if (content instanceof HTMLElement) {
            host.appendChild(content);
            return content;
        }
        if (typeof content === 'string') {
            host.textContent = content;
            return undefined;
        }
        const renderedContent = this.markdownRenderer.render(content);
        this.disposeOnContentChange.push(renderedContent);
        host.appendChild(renderedContent.element);
        this.disposeOnContentChange.push(wireMarkdownLinkHandler(renderedContent.element, content, this.openerService));
        return renderedContent.element;
    }

    /** Appends the visual preview of the request, if any, to the host, which must be in its document. */
    protected renderVisualPreview(host: HTMLElement, request: HoverRequest, firstChild: HTMLElement | undefined): void {
        if (request.visualPreview) {
            // If just a string is being rendered use the size of the outer box
            const width = firstChild ? firstChild.offsetWidth : host.offsetWidth;
            const visualPreview = request.visualPreview(width);
            if (visualPreview) {
                host.appendChild(visualPreview);
            }
        }
    }

    /**
     * A target can leave its document while its hover waits to be shown, e.g. when the view it belongs to is
     * rendered again under the pointer. A detached element measures as an empty rectangle at (0, 0), which would
     * put the hover in the corner of the window, and sends no `mouseout` to dismiss it, so the hover is cancelled
     * instead. A hover at a known pointer location does not measure its target, and is shown: the pointer moving away
     * from it dismisses it (see {@link listenForPointerLeavingDetachedTarget}).
     * @returns whether the hover was dropped.
     */
    protected dropIfDetached(request: HoverRequest): boolean {
        if (request.target.isConnected || (request.position === 'cursor' && this.pointerPosition)) {
            return false;
        }
        // not when a newer request has replaced it, which would be cancelled along with it
        if (this.currentRequest === request) {
            this.cancelHover();
        }
        return true;
    }

    /**
     * Waits for an animation frame in the window hosting the given target element,
     * which may be a secondary window whose rendering is independent of the main window's.
     */
    protected hostAnimationFrame(target: HTMLElement): Promise<void> {
        const targetWindow = target.ownerDocument.defaultView;
        if (!targetWindow || targetWindow === window) {
            return animationFrame();
        }
        return new Promise(resolve => targetWindow.requestAnimationFrame(() => resolve()));
    }

    protected setHostPosition(target: HTMLElement, host: HTMLElement, position: HoverPlacement): HoverPlacement {
        if (position === 'cursor') {
            return this.setHostPositionAtCursor(target, host);
        }
        const hostDocument = target.ownerDocument;
        const targetDimensions = target.getBoundingClientRect();
        const hostDimensions = host.getBoundingClientRect();
        const documentWidth = hostDocument.body.getBoundingClientRect().width;
        // document.body.getBoundingClientRect().height doesn't work as expected
        // scrollHeight will always be accurate here: https://stackoverflow.com/a/44077777
        const documentHeight = hostDocument.documentElement.scrollHeight;
        position = HoverPosition.invertIfNecessary(position, targetDimensions, hostDimensions, documentWidth, documentHeight);
        if (!HoverPosition.fits(position, targetDimensions, hostDimensions, documentWidth, documentHeight)) {
            // The hover fits on neither side of the target in the requested direction, e.g. when the
            // target spans the full width of a narrow secondary window. Try the perpendicular direction
            // so that the target and the hover both remain visible. If that does not fit either,
            // keep the requested direction; the clamping below keeps the hover inside the viewport.
            const fallback = HoverPosition.invertIfNecessary(
                position === 'left' || position === 'right' ? 'bottom' : 'right',
                targetDimensions, hostDimensions, documentWidth, documentHeight
            );
            if (HoverPosition.fits(fallback, targetDimensions, hostDimensions, documentWidth, documentHeight)) {
                position = fallback;
            }
        }
        if (position === 'top' || position === 'bottom') {
            const targetMiddleWidth = targetDimensions.left + (targetDimensions.width / 2);
            const middleAlignment = targetMiddleWidth - (hostDimensions.width / 2);
            const furthestRight = Math.min(documentWidth - hostDimensions.width, middleAlignment);
            const left = Math.max(0, furthestRight);
            const top = position === 'top'
                ? targetDimensions.top - hostDimensions.height - 5
                : targetDimensions.bottom + 5;
            host.style.setProperty('--theia-hover-before-position', `${targetMiddleWidth - left - 5}px`);
            host.style.top = `${top}px`;
            host.style.left = `${left}px`;
        } else {
            const targetMiddleHeight = targetDimensions.top + (targetDimensions.height / 2);
            const middleAlignment = targetMiddleHeight - (hostDimensions.height / 2);
            const furthestTop = Math.min(documentHeight - hostDimensions.height, middleAlignment);
            const top = Math.max(0, furthestTop);
            const desiredLeft = position === 'left'
                ? targetDimensions.left - hostDimensions.width - 5
                : targetDimensions.right + 5;
            // the hover may not fit on either side of the target, e.g. when the target
            // spans the full width of a narrow (secondary) window: keep it in the viewport
            const furthestRight = Math.min(documentWidth - hostDimensions.width, desiredLeft);
            const left = Math.max(0, furthestRight);
            host.style.setProperty('--theia-hover-before-position', `${targetMiddleHeight - top - 5}px`);
            host.style.left = `${left}px`;
            host.style.top = `${top}px`;
        }
        host.classList.add(position);
        return position;
    }

    /**
     * Places the host above and to the right of the pointer, or below or to the left of it where it does not fit,
     * keeping clear of the pointer. Without a known pointer location, it is placed at the top right corner of the target.
     */
    protected setHostPositionAtCursor(target: HTMLElement, host: HTMLElement): HoverPlacement {
        const hostDocument = target.ownerDocument;
        let pointer = this.pointerPosition;
        if (!pointer) {
            const targetDimensions = target.getBoundingClientRect();
            pointer = { clientX: targetDimensions.right, clientY: targetDimensions.top };
        }
        const hostDimensions = host.getBoundingClientRect();
        const documentWidth = hostDocument.body.getBoundingClientRect().width;
        // as in `setHostPosition`
        const documentHeight = hostDocument.documentElement.scrollHeight;
        const fitsRight = pointer.clientX + cursorClearance + hostDimensions.width <= documentWidth;
        const fitsAbove = pointer.clientY - cursorClearance - hostDimensions.height >= 0;
        const left = fitsRight ? pointer.clientX + cursorClearance : Math.max(0, pointer.clientX - cursorClearance - hostDimensions.width);
        // fitting neither above nor below the pointer, it is kept inside the window
        const top = fitsAbove
            ? pointer.clientY - cursorClearance - hostDimensions.height
            : Math.max(0, Math.min(documentHeight - hostDimensions.height, pointer.clientY + cursorClearance));
        host.style.left = `${left}px`;
        host.style.top = `${top}px`;
        host.classList.add('cursor');
        return 'cursor';
    }

    protected listenForMouseOut(): void {
        const handleMouseLeave = (e: MouseEvent) => {
            this.disposeOnHide.push(disposableTimeout(() => {
                if (!this.hoverHost.matches(':hover') && !this.hoverTarget?.matches(':hover')) {
                    this.cancelHover();
                }
            }, quickMouseThresholdMillis));
        };
        this.hoverTarget?.addEventListener('mouseout', handleMouseLeave);
        this.hoverHost.addEventListener('mouseout', handleMouseLeave);
        this.disposeOnHide.push({
            dispose: () => {
                this.hoverTarget?.removeEventListener('mouseout', handleMouseLeave);
                this.hoverHost.removeEventListener('mouseout', handleMouseLeave);
            }
        });
    }

    /**
     * Dismisses a shown hover whose target has left the document, e.g. when the view it belongs to is rendered again
     * under the pointer, or which was shown at a known pointer location without its target (see {@link dropIfDetached}).
     * A detached target sends no `mouseout`, so the pointer moving anywhere but over the hover dismisses it instead.
     */
    protected listenForPointerLeavingDetachedTarget(target: HTMLElement, host: HTMLElement): void {
        const targetDocument = target.ownerDocument;
        let pendingDismissal: Disposable | undefined;
        const handleMouseMove = (e: MouseEvent) => {
            if (pendingDismissal || target.isConnected || host.contains(e.target as Node)) {
                return;
            }
            // as for a `mouseout`, the pointer is given a moment to reach the hover
            pendingDismissal = disposableTimeout(() => {
                pendingDismissal = undefined;
                if (!host.matches(':hover')) {
                    this.cancelHover();
                }
            }, quickMouseThresholdMillis);
        };
        targetDocument.addEventListener('mousemove', handleMouseMove, true);
        this.disposeOnHide.push(Disposable.create(() => {
            targetDocument.removeEventListener('mousemove', handleMouseMove, true);
            pendingDismissal?.dispose();
        }));
    }

    cancelHover(): void {
        this.pendingTimeout?.dispose();
        this.unRenderHover();
        this.disposeOnHide.dispose();
        this.disposeOnContentChange.dispose();
        this.hoverTarget = undefined;
        this.currentRequest = undefined;
        this.currentHoverId = undefined;
        this.currentContent = undefined;
        this.renderedContent = undefined;
        this.hoverShown = false;
        this.pointerPosition = undefined;
    }

    /**
     * Listen for mouse click (mousedown) events and handle them based on hover interactivity.
     * For non-interactive hovers, any mousedown cancels the hover immediately.
     * For interactive hovers, the hover remains visible to allow interaction with its elements.
     */
    protected listenForMouseClick(request: HoverRequest): void {
        const handleMouseDown = (e: MouseEvent) => {
            if (this.hoverHost.contains(e.target as Node)) {
                return;
            }
            if (!request.interactive) {
                this.cancelHover();
            }
        };
        // Listen in the document of the target, which may be hosted in a secondary window
        const targetDocument = request.target.ownerDocument;
        targetDocument.addEventListener('mousedown', handleMouseDown, true);
        this.disposeOnHide.push({ dispose: () => targetDocument.removeEventListener('mousedown', handleMouseDown, true) });
    }

    protected unRenderHover(): void {
        const host = this._hoverHost;
        if (!host) {
            return;
        }
        const hostWindow = host.ownerDocument.defaultView;
        if (!hostWindow || hostWindow.closed) {
            // the window hosting the hover is already gone, e.g. a closed secondary window:
            // its DOM must not be touched anymore; abandon the host and start from scratch
            this._hoverHost = undefined;
            return;
        }
        try {
            if (host.matches(':popover-open')) {
                host.hidePopover();
            }
        } catch {
            // hidePopover throws for popovers in documents that are no longer fully active,
            // e.g. while the secondary window hosting the hover is being closed
        }
        host.remove();
        host.replaceChildren();
        // drop the classes added for the rendered hover (position and request classes): a render
        // aborted because it was superseded must not leak its classes into the next hover
        host.className = HoverService.hostClassName;
        // The host is reused across hovers; drop the transient hidden state set during measurement so a
        // hover cancelled before it was revealed does not leave the next one invisible.
        host.style.removeProperty('visibility');
        if (host.ownerDocument !== document) {
            // never keep a host from another document: it must not outlive its window
            this._hoverHost = undefined;
        }
    }
}
