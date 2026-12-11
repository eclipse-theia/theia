// *****************************************************************************
// Copyright (C) 2026 EclipseSource and others.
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
import { Disposable, DisposableCollection } from '../common/disposable.js';
import { FrontendApplicationContribution } from './frontend-application-contribution.js';
import { SecondaryWindowService } from './window/secondary-window-service.js';

/**
 * Mirrors runtime-added `<style>` and `<link>` elements from the main window's `<head>`
 * into every secondary window, keeps CSSOM `insertRule`/`deleteRule` changes in sync,
 * and propagates body class mutations as well as class and `data-*` attribute mutations of the `<html>` element.
 *
 * This covers CSS-in-JS libraries, e.g. Emotion as used by MUI:
 * - Rules added through the CSSOM, as these libraries do in production builds, are copied.
 * - Text changes of `<style>` elements are copied, e.g. rules that are appended as text nodes in development builds.
 * - The clones keep the order of their sources relative to each other and to the stylesheets that both windows load,
 *   e.g. for styles that are prepended to the `<head>` so that the application's CSS overrides them.
 * - Color schemes that are selected through a class or `data-*` attribute of the `<html>` element apply.
 *
 * Elements that are already managed by dedicated services are excluded:
 * - `monaco-colors` class stylesheets (managed by `MonacoFrontendApplicationContribution`)
 * - `contributedColorTheme` ID stylesheets (managed by `StylingService`)
 * - `theia-icon-theme` class stylesheets (managed by `PluginIconThemeService`)
 */
@injectable()
export class SecondaryWindowStyleMirror implements FrontendApplicationContribution {

    @inject(SecondaryWindowService)
    protected readonly secondaryWindowService: SecondaryWindowService;

    /** Maps a main-window element to its clones in each secondary window. */
    protected readonly cloneMap = new Map<HTMLStyleElement | HTMLLinkElement, Map<Window, HTMLStyleElement | HTMLLinkElement>>();

    /** The set of currently tracked secondary windows. */
    protected readonly trackedWindows = new Set<Window>();

    /** Records of CSSOM insertRule calls keyed by the main-window style element. */
    protected readonly cssomRules = new Map<HTMLStyleElement, Array<{ rule: string; index: number }>>();

    /** Original CSSStyleSheet methods, saved before monkey-patching. */
    protected originalInsertRule: typeof CSSStyleSheet.prototype.insertRule | undefined;
    protected originalDeleteRule: typeof CSSStyleSheet.prototype.deleteRule | undefined;

    /** Body classes that represent per-window state and must not be mirrored. */
    protected static readonly EXCLUDED_BODY_CLASSES = new Set(['maximized']);

    /** Tracks which classes this mirror has added to each secondary window's body. */
    protected readonly mainOriginatedClasses = new Map<Window, Set<string>>();

    /** Tracks which classes this mirror has added to the `<html>` element of each secondary window. */
    protected readonly mainOriginatedRootClasses = new Map<Window, Set<string>>();

    /** Tracks which `data-*` attributes this mirror has set on the `<html>` element of each secondary window. */
    protected readonly mainOriginatedRootAttributes = new Map<Window, Set<string>>();

    /** Disposable collection for cleanup on stop. */
    protected readonly toDispose = new DisposableCollection();

    /** Pending CSSOM rule re-syncs after insertRule (to capture rule.style mutations). */
    protected readonly pendingRuleSyncs = new Set<{ sheet: CSSStyleSheet; index: number }>();
    protected pendingRuleSyncScheduled = false;

    onStart(): void {
        this.observeHeadMutations();
        this.observeBodyClassMutations();
        this.observeRootElementMutations();
        this.patchCSSOM();

        this.toDispose.push(this.secondaryWindowService.onWindowLoaded(win => {
            this.trackedWindows.add(win);
            this.mainOriginatedClasses.set(win, new Set());
            this.mainOriginatedRootClasses.set(win, new Set());
            this.mainOriginatedRootAttributes.set(win, new Set());
            this.snapshotExistingElements(win);
            this.syncBodyClasses(win);
            this.syncRootElement(win);
        }));

        this.toDispose.push(this.secondaryWindowService.onWindowClosed(win => {
            this.trackedWindows.delete(win);
            this.mainOriginatedClasses.delete(win);
            this.mainOriginatedRootClasses.delete(win);
            this.mainOriginatedRootAttributes.delete(win);
            for (const clones of this.cloneMap.values()) {
                clones.delete(win);
            }
        }));
    }

    onStop(): void {
        this.toDispose.dispose();
    }

    protected shouldExclude(element: HTMLStyleElement | HTMLLinkElement): boolean {
        return element.classList.contains('monaco-colors')
            || element.id === 'contributedColorTheme'
            || element.classList.contains('theia-icon-theme');
    }

    protected isStyleOrLink(node: Node): node is HTMLStyleElement | HTMLLinkElement {
        return node instanceof HTMLStyleElement || node instanceof HTMLLinkElement;
    }

    protected observeHeadMutations(): void {
        const observer = new MutationObserver(mutations => {
            const changedStyles = new Set<HTMLStyleElement>();
            for (const mutation of mutations) {
                if (mutation.target !== document.head) {
                    // The text of an element in the `<head>` changed
                    const element = mutation.type === 'characterData' ? mutation.target.parentNode : mutation.target;
                    if (element instanceof HTMLStyleElement) {
                        changedStyles.add(element);
                    }
                    continue;
                }
                for (let i = 0; i < mutation.addedNodes.length; i++) {
                    const node = mutation.addedNodes[i];
                    if (this.isStyleOrLink(node) && !this.shouldExclude(node)) {
                        this.trackAndCloneToAll(node);
                    }
                }
                for (let i = 0; i < mutation.removedNodes.length; i++) {
                    const node = mutation.removedNodes[i];
                    if (this.isStyleOrLink(node)) {
                        this.removeClones(node);
                    }
                }
            }
            changedStyles.forEach(style => this.syncText(style));
        });
        observer.observe(document.head, { childList: true, subtree: true, characterData: true });
        this.toDispose.push(Disposable.create(() => observer.disconnect()));
    }

    /**
     * Copies the text of the given element to its clones after it changed.
     * Setting the text resets the rules of a clone, so the rules are synced afterwards.
     */
    protected syncText(source: HTMLStyleElement): void {
        const clones = this.cloneMap.get(source);
        if (!clones) {
            return;
        }
        for (const clone of clones.values()) {
            if (clone.textContent !== source.textContent) {
                clone.textContent = source.textContent;
            }
            this.syncRules(source, clone as HTMLStyleElement);
        }
    }

    protected observeBodyClassMutations(): void {
        const observer = new MutationObserver(mutations => {
            for (const mutation of mutations) {
                const oldValue = mutation.oldValue || '';
                const newValue = document.body.getAttribute('class') || '';
                const oldClasses = new Set(oldValue.split(/\s+/).filter(c => c.length > 0));
                const newClasses = new Set(newValue.split(/\s+/).filter(c => c.length > 0));

                const added: string[] = [];
                const removed: string[] = [];

                for (const cls of newClasses) {
                    if (!oldClasses.has(cls)) {
                        added.push(cls);
                    }
                }
                for (const cls of oldClasses) {
                    if (!newClasses.has(cls)) {
                        removed.push(cls);
                    }
                }

                if (added.length === 0 && removed.length === 0) {
                    continue;
                }

                for (const win of this.trackedWindows) {
                    const tracked = this.mainOriginatedClasses.get(win);
                    if (!tracked) {
                        continue;
                    }
                    const secondaryBody = win.document.body;
                    if (!secondaryBody) {
                        continue;
                    }

                    for (const cls of added) {
                        if (SecondaryWindowStyleMirror.EXCLUDED_BODY_CLASSES.has(cls)) {
                            continue;
                        }
                        secondaryBody.classList.add(cls);
                        tracked.add(cls);
                    }
                    for (const cls of removed) {
                        if (tracked.has(cls)) {
                            secondaryBody.classList.remove(cls);
                            tracked.delete(cls);
                        }
                    }
                }
            }
        });
        observer.observe(document.body, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
        this.toDispose.push(Disposable.create(() => observer.disconnect()));
    }

    /**
     * Observes the `<html>` element, whose class or `data-*` attributes select the color scheme
     * of CSS variables in some libraries.
     */
    protected observeRootElementMutations(): void {
        const observer = new MutationObserver(mutations => {
            if (mutations.some(mutation => mutation.attributeName && this.isMirroredRootAttribute(mutation.attributeName))) {
                for (const win of this.trackedWindows) {
                    this.syncRootElement(win);
                }
            }
        });
        // No `attributeOldValue`, as the `style` attribute changes for every color of a theme
        observer.observe(document.documentElement, { attributes: true });
        this.toDispose.push(Disposable.create(() => observer.disconnect()));
    }

    protected isMirroredRootAttribute(name: string): boolean {
        return name === 'class' || name.startsWith('data-');
    }

    protected patchCSSOM(): void {
        const self = this;
        const proto = CSSStyleSheet.prototype;
        this.originalInsertRule = proto.insertRule;
        this.originalDeleteRule = proto.deleteRule;

        proto.insertRule = function (this: CSSStyleSheet, rule: string, index?: number): number {
            const result = self.originalInsertRule!.call(this, rule, index);
            self.onInsertRule(this, rule, result);
            return result;
        };

        proto.deleteRule = function (this: CSSStyleSheet, index: number): void {
            self.originalDeleteRule!.call(this, index);
            self.onDeleteRule(this, index);
        };

        this.toDispose.push(Disposable.create(() => {
            if (this.originalInsertRule) {
                proto.insertRule = this.originalInsertRule;
            }
            if (this.originalDeleteRule) {
                proto.deleteRule = this.originalDeleteRule;
            }
        }));
    }

    protected onInsertRule(sheet: CSSStyleSheet, rule: string, index: number): void {
        const ownerElement = sheet.ownerNode;
        if (!(ownerElement instanceof HTMLStyleElement) || this.shouldExclude(ownerElement)) {
            return;
        }

        const clones = this.cloneMap.get(ownerElement);
        if (!clones) {
            return;
        }

        for (const [, clonedElement] of clones) {
            try {
                this.originalInsertRule!.call(clonedElement.sheet!, rule, index);
            } catch {
                // ignore — e.g. if the cloned sheet is in a closed window
            }
        }

        this.scheduleRuleResync(sheet, index);
    }

    protected scheduleRuleResync(sheet: CSSStyleSheet, index: number): void {
        this.pendingRuleSyncs.add({ sheet, index });
        if (!this.pendingRuleSyncScheduled) {
            this.pendingRuleSyncScheduled = true;
            queueMicrotask(() => this.flushRuleResyncs());
        }
    }

    protected flushRuleResyncs(): void {
        this.pendingRuleSyncScheduled = false;
        const entries = Array.from(this.pendingRuleSyncs);
        this.pendingRuleSyncs.clear();

        for (const { sheet, index } of entries) {
            const ownerElement = sheet.ownerNode;
            if (!(ownerElement instanceof HTMLStyleElement) || this.shouldExclude(ownerElement)) {
                continue;
            }

            const clones = this.cloneMap.get(ownerElement);
            if (!clones) {
                continue;
            }

            let sourceRule: CSSRule | undefined;
            try {
                sourceRule = sheet.cssRules[index];
            } catch {
                continue;
            }
            if (!sourceRule) {
                continue;
            }
            const sourceCssText = sourceRule.cssText;

            for (const [, clonedElement] of clones) {
                try {
                    const clonedSheet = clonedElement.sheet;
                    if (!clonedSheet) {
                        continue;
                    }
                    const clonedRule = clonedSheet.cssRules[index];
                    if (clonedRule && clonedRule.cssText !== sourceCssText) {
                        this.originalDeleteRule!.call(clonedSheet, index);
                        this.originalInsertRule!.call(clonedSheet, sourceCssText, index);
                    }
                } catch {
                    // ignore
                }
            }
        }
    }

    protected onDeleteRule(sheet: CSSStyleSheet, index: number): void {
        const ownerElement = sheet.ownerNode;
        if (!(ownerElement instanceof HTMLStyleElement) || this.shouldExclude(ownerElement)) {
            return;
        }

        const clones = this.cloneMap.get(ownerElement);
        if (!clones) {
            return;
        }

        for (const [, clonedElement] of clones) {
            try {
                this.originalDeleteRule!.call(clonedElement.sheet!, index);
            } catch {
                // ignore
            }
        }
    }

    protected snapshotExistingElements(win: Window): void {
        const elements = document.head.querySelectorAll('style, link[rel="stylesheet"]');
        // In reverse order, so that the clone of the next sibling already exists when looking up where to insert a clone
        for (let i = elements.length - 1; i >= 0; i--) {
            const el = elements[i] as HTMLStyleElement | HTMLLinkElement;
            if (!this.shouldExclude(el)) {
                this.cloneIntoWindow(el, win);
            }
        }
    }

    protected trackAndCloneToAll(element: HTMLStyleElement | HTMLLinkElement): void {
        if (!this.cloneMap.has(element)) {
            this.cloneMap.set(element, new Map());
        }
        for (const win of this.trackedWindows) {
            this.cloneIntoWindow(element, win);
        }
    }

    protected cloneIntoWindow(element: HTMLStyleElement | HTMLLinkElement, win: Window): void {
        let clones = this.cloneMap.get(element);
        if (!clones) {
            clones = new Map();
            this.cloneMap.set(element, clones);
        }

        if (clones.has(win)) {
            return;
        }

        // Skip <link> elements whose href already exists in the target window's <head>
        if (element instanceof HTMLLinkElement) {
            const sourceHref = element.getAttribute('href');
            if (sourceHref && this.hasMatchingLink(win, sourceHref)) {
                return;
            }
        }

        const cloned = win.document.importNode(element, true) as HTMLStyleElement | HTMLLinkElement;
        const reference = this.findInsertionReference(element, win);
        if (reference) {
            win.document.head.insertBefore(cloned, reference);
        } else {
            win.document.head.appendChild(cloned);
        }
        clones.set(win, cloned);

        // Checks the source, as `instanceof` fails for the clone, which belongs to the realm of the secondary window
        if (element instanceof HTMLStyleElement) {
            this.syncRules(element, cloned as HTMLStyleElement);
        }
    }

    /**
     * Finds the node in the `<head>` of the given window that the clone of the given element is inserted before,
     * so that the clones keep the order of their sources. Returns `undefined` if the clone is appended.
     */
    protected findInsertionReference(element: HTMLStyleElement | HTMLLinkElement, win: Window): Node | undefined {
        for (let sibling = element.nextSibling; sibling; sibling = sibling.nextSibling) {
            const counterpart = this.findCounterpart(sibling, win);
            if (counterpart?.parentNode === win.document.head) {
                return counterpart;
            }
        }
        return undefined;
    }

    /**
     * Returns the element in the given window that corresponds to the given node of the main window's `<head>`:
     * its clone or, for a `<link>`, the link to the same stylesheet that the window loads itself.
     */
    protected findCounterpart(node: Node, win: Window): Element | undefined {
        if (!this.isStyleOrLink(node)) {
            return undefined;
        }
        const clone = this.cloneMap.get(node)?.get(win);
        if (clone) {
            return clone;
        }
        const href = node instanceof HTMLLinkElement ? node.getAttribute('href') : undefined;
        return href ? this.findMatchingLink(win, href) : undefined;
    }

    /**
     * Copies the rules of the source's stylesheet to the clone's stylesheet if they differ.
     * The clone only contains the rules of the source's text content, so rules that were added through the CSSOM are missing,
     * e.g. all rules of CSS-in-JS libraries in production builds.
     */
    protected syncRules(source: HTMLStyleElement, clone: HTMLStyleElement): void {
        const sourceSheet = source.sheet;
        const clonedSheet = clone.sheet;
        if (!sourceSheet || !clonedSheet) {
            return;
        }
        try {
            const sourceRules = Array.from(sourceSheet.cssRules, rule => rule.cssText);
            const clonedRules = clonedSheet.cssRules;
            if (clonedRules.length === sourceRules.length && sourceRules.every((rule, index) => clonedRules[index].cssText === rule)) {
                return;
            }
            for (let index = clonedRules.length - 1; index >= 0; index--) {
                this.originalDeleteRule!.call(clonedSheet, index);
            }
            for (const rule of sourceRules) {
                try {
                    this.originalInsertRule!.call(clonedSheet, rule, clonedSheet.cssRules.length);
                } catch {
                    // ignore rules that cannot be inserted
                }
            }
        } catch {
            // ignore, e.g. if the secondary window has been closed
        }
    }

    protected hasMatchingLink(win: Window, href: string): boolean {
        return this.findMatchingLink(win, href) !== undefined;
    }

    /**
     * Finds the stylesheet link in the given window that refers to the same URL as the given `href` of the main window.
     * Compares resolved URLs, so that e.g. `./bundle.css` matches `bundle.css`.
     */
    protected findMatchingLink(win: Window, href: string): HTMLLinkElement | undefined {
        let url: string;
        try {
            url = new URL(href, document.baseURI).href;
        } catch {
            return undefined;
        }
        const existingLinks = win.document.head.querySelectorAll('link[rel="stylesheet"]');
        for (let i = 0; i < existingLinks.length; i++) {
            const existing = existingLinks[i] as HTMLLinkElement;
            if (existing.href === url) {
                return existing;
            }
        }
        return undefined;
    }

    protected removeClones(element: HTMLStyleElement | HTMLLinkElement): void {
        const clones = this.cloneMap.get(element);
        if (clones) {
            for (const [, clonedElement] of clones) {
                clonedElement.remove();
            }
            this.cloneMap.delete(element);
        }
    }

    protected syncBodyClasses(win: Window): void {
        const mainClasses = document.body.classList;
        const secondaryBody = win.document.body;
        if (!secondaryBody) {
            return;
        }

        const tracked = this.mainOriginatedClasses.get(win);
        if (!tracked) {
            return;
        }

        // Add classes from main that are missing in secondary, and track them
        for (let i = 0; i < mainClasses.length; i++) {
            const cls = mainClasses[i];
            if (SecondaryWindowStyleMirror.EXCLUDED_BODY_CLASSES.has(cls)) {
                continue;
            }
            if (!secondaryBody.classList.contains(cls)) {
                secondaryBody.classList.add(cls);
            }
            tracked.add(cls);
        }
    }

    /**
     * Applies the classes and `data-*` attributes of the main window's `<html>` element to the one of the given window.
     * Only removes the classes and attributes that this mirror has added.
     */
    protected syncRootElement(win: Window): void {
        const source = document.documentElement;
        const target = win.document.documentElement;
        const classes = this.mainOriginatedRootClasses.get(win);
        const attributes = this.mainOriginatedRootAttributes.get(win);
        if (!target || !classes || !attributes) {
            return;
        }

        for (const cls of classes) {
            if (!source.classList.contains(cls)) {
                target.classList.remove(cls);
                classes.delete(cls);
            }
        }
        for (const cls of Array.from(source.classList)) {
            target.classList.add(cls);
            classes.add(cls);
        }

        for (const name of attributes) {
            if (!source.hasAttribute(name)) {
                target.removeAttribute(name);
                attributes.delete(name);
            }
        }
        for (const { name, value } of Array.from(source.attributes)) {
            if (name !== 'class' && this.isMirroredRootAttribute(name)) {
                target.setAttribute(name, value);
                attributes.add(name);
            }
        }
    }
}
