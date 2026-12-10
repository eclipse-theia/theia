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

import { enableJSDOM } from './test/jsdom.js';
let disableJSDOM = enableJSDOM();

import { FrontendApplicationConfigProvider } from './frontend-application-config-provider.js';
FrontendApplicationConfigProvider.set({});

import * as chai from 'chai';
import { Emitter } from '../common/event.js';
import { SecondaryWindowStyleMirror } from './secondary-window-style-mirror.js';
import { SecondaryWindowService } from './window/secondary-window-service.js';
import { JSDOM } from 'jsdom';

disableJSDOM();

const expect = chai.expect;

function createSecondaryWindow(head = ''): Window {
    // In the same directory as the main window, like `secondary-window.html` and `index.html`
    const dom = new JSDOM(`<!DOCTYPE html><html><head>${head}</head><body></body></html>`, { url: 'http://localhost/secondary-window.html' });
    return dom.window as unknown as Window;
}

function waitForMutationObservers(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, 10));
}

/** Describes the stylesheets in the `<head>` of a document in order, by their `href` or their rules. */
function describeStylesheets(doc: Document): string[] {
    return Array.from(doc.head.querySelectorAll('style, link'), element =>
        element.getAttribute('href') ?? Array.from((element as HTMLStyleElement).sheet?.cssRules ?? [], rule => rule.cssText).join(' ')
    );
}

/**
 * Replicates how CSS-in-JS libraries inject styles, modeled after `StyleSheet` of `@emotion/sheet`.
 * In production builds (`speedy`), the rules are added to a single `<style>` element through `insertRule`.
 * In development builds, every rule gets its own `<style>` element.
 */
class CssInJsStyleSheet {

    readonly tags: HTMLStyleElement[] = [];

    /** The node that the first `<style>` element is inserted before, used to put global styles in front of the styles of components. */
    before: Node | undefined;

    constructor(protected readonly options: { key: string, speedy: boolean, prepend?: boolean }) { }

    insert(rule: string): void {
        if (!this.options.speedy || this.tags.length === 0) {
            this.insertTag(this.createTag());
        }
        const tag = this.tags[this.tags.length - 1];
        if (this.options.speedy) {
            tag.sheet!.insertRule(rule, tag.sheet!.cssRules.length);
        } else {
            tag.appendChild(document.createTextNode(rule));
        }
    }

    flush(): void {
        this.tags.forEach(tag => tag.remove());
        this.tags.length = 0;
    }

    protected createTag(): HTMLStyleElement {
        const tag = document.createElement('style');
        tag.setAttribute('data-css-in-js', this.options.key);
        tag.appendChild(document.createTextNode(''));
        return tag;
    }

    protected insertTag(tag: HTMLStyleElement): void {
        let before: Node | undefined;
        if (this.tags.length > 0) {
            before = this.tags[this.tags.length - 1].nextSibling ?? undefined;
        } else if (this.options.prepend) {
            // Lets the application's CSS override these styles
            before = document.head.firstChild ?? undefined;
        } else {
            before = this.before;
        }
        if (before) {
            document.head.insertBefore(tag, before);
        } else {
            document.head.appendChild(tag);
        }
        this.tags.push(tag);
    }
}

function createMirror(
    onWindowLoadedEmitter: Emitter<Window>,
    onWindowClosedEmitter: Emitter<Window>
): SecondaryWindowStyleMirror {
    const mirror = new SecondaryWindowStyleMirror();
    // Stub the @inject-decorated field that inversify would normally provide
    (mirror as unknown as { secondaryWindowService: Partial<SecondaryWindowService> }).secondaryWindowService = {
        onWindowLoaded: onWindowLoadedEmitter.event,
        onWindowClosed: onWindowClosedEmitter.event,
    };
    return mirror;
}

describe('SecondaryWindowStyleMirror', () => {
    let onWindowLoadedEmitter: Emitter<Window>;
    let onWindowClosedEmitter: Emitter<Window>;
    let mirror: SecondaryWindowStyleMirror;

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    beforeEach(() => {
        // Clear the main document head and root element from prior tests
        document.head.replaceChildren();
        document.documentElement.getAttributeNames().forEach(name => document.documentElement.removeAttribute(name));
        document.body.className = '';

        onWindowLoadedEmitter = new Emitter<Window>();
        onWindowClosedEmitter = new Emitter<Window>();
        mirror = createMirror(onWindowLoadedEmitter, onWindowClosedEmitter);
    });

    afterEach(() => {
        mirror.onStop();
    });

    describe('style element mirroring', () => {

        it('clones existing style elements into a newly opened secondary window', () => {
            const style = document.createElement('style');
            style.textContent = '.test { color: red; }';
            document.head.appendChild(style);

            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            onWindowLoadedEmitter.fire(secondaryWin);

            const clonedStyles = secondaryWin.document.head.querySelectorAll('style');
            expect(clonedStyles.length).to.be.greaterThan(0);

            const clonedTexts = Array.from(clonedStyles).map(s => s.textContent);
            expect(clonedTexts).to.include('.test { color: red; }');
        });

        it('clones style elements added after a secondary window has opened', async () => {
            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            onWindowLoadedEmitter.fire(secondaryWin);

            // Add a new style element to the main head
            const style = document.createElement('style');
            style.textContent = '.dynamic { color: blue; }';
            document.head.appendChild(style);

            // MutationObserver is async — wait for it
            await new Promise(resolve => setTimeout(resolve, 10));

            const clonedStyles = secondaryWin.document.head.querySelectorAll('style');
            const clonedTexts = Array.from(clonedStyles).map(s => s.textContent);
            expect(clonedTexts).to.include('.dynamic { color: blue; }');
        });

        it('removes cloned elements when the source is removed from main head', async () => {
            const style = document.createElement('style');
            style.textContent = '.removable { color: green; }';
            document.head.appendChild(style);

            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            onWindowLoadedEmitter.fire(secondaryWin);

            // Verify it was cloned
            let clonedStyles = secondaryWin.document.head.querySelectorAll('style');
            let clonedTexts = Array.from(clonedStyles).map(s => s.textContent);
            expect(clonedTexts).to.include('.removable { color: green; }');

            // Remove from main head
            style.remove();

            // Wait for MutationObserver
            await new Promise(resolve => setTimeout(resolve, 10));

            clonedStyles = secondaryWin.document.head.querySelectorAll('style');
            clonedTexts = Array.from(clonedStyles).map(s => s.textContent);
            expect(clonedTexts).to.not.include('.removable { color: green; }');
        });
    });

    describe('exclusions', () => {

        it('excludes elements with class monaco-colors', () => {
            const style = document.createElement('style');
            style.classList.add('monaco-colors');
            style.textContent = '.monaco { color: white; }';
            document.head.appendChild(style);

            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            onWindowLoadedEmitter.fire(secondaryWin);

            const clonedStyles = secondaryWin.document.head.querySelectorAll('style');
            const clonedTexts = Array.from(clonedStyles).map(s => s.textContent);
            expect(clonedTexts).to.not.include('.monaco { color: white; }');
        });

        it('excludes elements with id contributedColorTheme', () => {
            const style = document.createElement('style');
            style.id = 'contributedColorTheme';
            style.textContent = '.contributed { color: black; }';
            document.head.appendChild(style);

            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            onWindowLoadedEmitter.fire(secondaryWin);

            const clonedStyles = secondaryWin.document.head.querySelectorAll('style');
            const clonedTexts = Array.from(clonedStyles).map(s => s.textContent);
            expect(clonedTexts).to.not.include('.contributed { color: black; }');
        });

        it('excludes elements with class theia-icon-theme', () => {
            const style = document.createElement('style');
            style.classList.add('theia-icon-theme');
            style.textContent = '.icon-theme { background: url(icon.png); }';
            document.head.appendChild(style);

            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            onWindowLoadedEmitter.fire(secondaryWin);

            const clonedStyles = secondaryWin.document.head.querySelectorAll('style');
            const clonedTexts = Array.from(clonedStyles).map(s => s.textContent);
            expect(clonedTexts).to.not.include('.icon-theme { background: url(icon.png); }');
        });
    });

    describe('body class mirroring', () => {

        it('syncs body classes to secondary window on open', () => {
            document.body.classList.add('theia-dark', 'vs-dark');

            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            onWindowLoadedEmitter.fire(secondaryWin);

            expect(secondaryWin.document.body.classList.contains('theia-dark')).to.be.true;
            expect(secondaryWin.document.body.classList.contains('vs-dark')).to.be.true;
        });

        it('propagates body class additions from main to secondary windows', async () => {
            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            onWindowLoadedEmitter.fire(secondaryWin);

            document.body.classList.add('theia-mod-debugging');

            // Wait for MutationObserver
            await new Promise(resolve => setTimeout(resolve, 10));

            expect(secondaryWin.document.body.classList.contains('theia-mod-debugging')).to.be.true;
        });

        it('propagates body class removals from main to secondary windows', async () => {
            document.body.classList.add('theia-mod-debugging');

            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            onWindowLoadedEmitter.fire(secondaryWin);

            expect(secondaryWin.document.body.classList.contains('theia-mod-debugging')).to.be.true;

            document.body.classList.remove('theia-mod-debugging');

            // Wait for MutationObserver
            await new Promise(resolve => setTimeout(resolve, 10));

            expect(secondaryWin.document.body.classList.contains('theia-mod-debugging')).to.be.false;
        });

        it('preserves secondary-window-only classes when main body changes', async () => {
            document.body.classList.add('theia-dark');

            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            onWindowLoadedEmitter.fire(secondaryWin);

            // Secondary window adds its own class (e.g. maximized from setupMaximizeRestoreToggle)
            secondaryWin.document.body.classList.add('maximized');

            // Main body changes — add a new class
            document.body.classList.add('theia-mod-debugging');

            // Wait for MutationObserver
            await new Promise(resolve => setTimeout(resolve, 10));

            // The secondary-window-only class should be preserved
            expect(secondaryWin.document.body.classList.contains('maximized')).to.be.true;
            // The newly added main class should be propagated
            expect(secondaryWin.document.body.classList.contains('theia-mod-debugging')).to.be.true;
            // The original main class should still be there
            expect(secondaryWin.document.body.classList.contains('theia-dark')).to.be.true;
        });

        it('does not remove secondary-only classes when main class is removed', async () => {
            document.body.classList.add('theia-dark');

            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            onWindowLoadedEmitter.fire(secondaryWin);

            // Secondary window adds its own class
            secondaryWin.document.body.classList.add('maximized');

            // Remove a class from main
            document.body.classList.remove('theia-dark');

            // Wait for MutationObserver
            await new Promise(resolve => setTimeout(resolve, 10));

            // The main-originated class should be removed
            expect(secondaryWin.document.body.classList.contains('theia-dark')).to.be.false;
            // The secondary-only class should still be there
            expect(secondaryWin.document.body.classList.contains('maximized')).to.be.true;
        });

        it('only removes classes that were added by the mirror', async () => {
            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            onWindowLoadedEmitter.fire(secondaryWin);

            // Secondary window has a class that was never from main
            secondaryWin.document.body.classList.add('custom-secondary-class');

            // Add and then remove a class from main
            document.body.classList.add('temp-class');
            await new Promise(resolve => setTimeout(resolve, 10));

            expect(secondaryWin.document.body.classList.contains('temp-class')).to.be.true;

            document.body.classList.remove('temp-class');
            await new Promise(resolve => setTimeout(resolve, 10));

            expect(secondaryWin.document.body.classList.contains('temp-class')).to.be.false;
            expect(secondaryWin.document.body.classList.contains('custom-secondary-class')).to.be.true;
        });
    });

    describe('bundle.css duplication prevention', () => {

        it('skips cloning a link element whose href already exists in the secondary window', () => {
            // Simulate a <link> in the main window
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = './bundle.css';
            document.head.appendChild(link);

            mirror.onStart();

            const secondaryWin = createSecondaryWindow();

            // Pre-add a matching <link> in the secondary window (as the HTML template would)
            const existingLink = secondaryWin.document.createElement('link');
            existingLink.rel = 'stylesheet';
            existingLink.href = './bundle.css';
            secondaryWin.document.head.appendChild(existingLink);

            onWindowLoadedEmitter.fire(secondaryWin);

            // Should still have only the one pre-existing link, not a duplicate
            const links = secondaryWin.document.head.querySelectorAll('link[rel="stylesheet"]');
            expect(links.length).to.equal(1);
        });

        it('matches links by their resolved URL', () => {
            document.head.innerHTML = '<link rel="stylesheet" href="bundle.css">';
            mirror.onStart();

            const secondaryWin = createSecondaryWindow('<link rel="stylesheet" href="./bundle.css">');
            onWindowLoadedEmitter.fire(secondaryWin);

            expect(describeStylesheets(secondaryWin.document)).to.deep.equal(['./bundle.css']);
        });
    });

    describe('CSS-in-JS styles', () => {

        const mainHead = '<meta charset="UTF-8"><link rel="stylesheet" href="./bundle.css"><title>Theia</title>';
        const secondaryHead = '<style>.secondary { color: gray; }</style>'
            + '<link rel="stylesheet" href="./bundle.css"><link rel="stylesheet" href="./secondary-window.css">';

        beforeEach(() => {
            document.head.innerHTML = mainHead;
        });

        it('copies rules that were inserted through the CSSOM before the window opened', () => {
            mirror.onStart();
            const sheet = new CssInJsStyleSheet({ key: 'css', speedy: true });
            sheet.insert('.css-a { color: red; }');
            sheet.insert('.css-b { color: blue; }');

            const secondaryWin = createSecondaryWindow(secondaryHead);
            onWindowLoadedEmitter.fire(secondaryWin);

            expect(describeStylesheets(secondaryWin.document)).to.deep.equal([
                '.secondary { color: gray; }',
                './bundle.css',
                './secondary-window.css',
                '.css-a { color: red; } .css-b { color: blue; }'
            ]);
        });

        it('copies rules that are inserted through the CSSOM after the window opened', async () => {
            mirror.onStart();
            const secondaryWin = createSecondaryWindow(secondaryHead);
            onWindowLoadedEmitter.fire(secondaryWin);

            // The rules are inserted before the mutation observer reports the new element
            const sheet = new CssInJsStyleSheet({ key: 'css', speedy: true });
            sheet.insert('.css-a { color: red; }');
            sheet.insert('.css-b { color: blue; }');
            await waitForMutationObservers();

            sheet.insert('.css-c { color: green; }');

            expect(describeStylesheets(secondaryWin.document)).to.deep.equal([
                '.secondary { color: gray; }',
                './bundle.css',
                './secondary-window.css',
                '.css-a { color: red; } .css-b { color: blue; } .css-c { color: green; }'
            ]);
        });

        it('copies text changes of style elements', async () => {
            const style = document.createElement('style');
            style.appendChild(document.createTextNode('.css-a { color: red; }'));
            document.head.appendChild(style);
            mirror.onStart();

            const secondaryWin = createSecondaryWindow(secondaryHead);
            onWindowLoadedEmitter.fire(secondaryWin);
            const clonedRules = (): string | undefined => describeStylesheets(secondaryWin.document).at(-1);

            // Appended as a text node, as some libraries do in development builds
            style.appendChild(document.createTextNode('.css-b { color: blue; }'));
            await waitForMutationObservers();
            expect(clonedRules()).to.equal('.css-a { color: red; } .css-b { color: blue; }');

            style.firstChild!.textContent = '.css-c { color: green; }';
            await waitForMutationObservers();
            expect(clonedRules()).to.equal('.css-c { color: green; } .css-b { color: blue; }');

            style.textContent = '.css-d { color: black; }';
            await waitForMutationObservers();
            expect(clonedRules()).to.equal('.css-d { color: black; }');
        });

        it('keeps prepended styles in front of the stylesheets of the window', async () => {
            mirror.onStart();
            const sheet = new CssInJsStyleSheet({ key: 'css', speedy: false, prepend: true });
            sheet.insert('.css-a { color: red; }');

            const secondaryWin = createSecondaryWindow(secondaryHead);
            onWindowLoadedEmitter.fire(secondaryWin);

            sheet.insert('.css-b { color: blue; }');
            await waitForMutationObservers();

            expect(describeStylesheets(secondaryWin.document)).to.deep.equal([
                '.secondary { color: gray; }',
                '.css-a { color: red; }',
                '.css-b { color: blue; }',
                './bundle.css',
                './secondary-window.css'
            ]);
        });

        it('keeps global styles in front of the styles of components', async () => {
            mirror.onStart();
            const secondaryWin = createSecondaryWindow(secondaryHead);
            onWindowLoadedEmitter.fire(secondaryWin);

            const sheet = new CssInJsStyleSheet({ key: 'css', speedy: true });
            sheet.insert('.css-a { color: red; }');
            const globalSheet = new CssInJsStyleSheet({ key: 'css-global', speedy: true });
            globalSheet.before = sheet.tags[0];
            globalSheet.insert('body { color: black; }');
            await waitForMutationObservers();

            // Global styles are replaced when they change
            globalSheet.before = globalSheet.tags[0].nextElementSibling ?? undefined;
            globalSheet.flush();
            globalSheet.insert('body { color: white; }');
            await waitForMutationObservers();

            expect(describeStylesheets(secondaryWin.document)).to.deep.equal([
                '.secondary { color: gray; }',
                './bundle.css',
                './secondary-window.css',
                'body { color: white; }',
                '.css-a { color: red; }'
            ]);
        });

        it('mirrors the color scheme of the html element', async () => {
            document.documentElement.setAttribute('data-color-scheme', 'light');
            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            const secondaryRoot = secondaryWin.document.documentElement;
            secondaryRoot.setAttribute('lang', 'en');
            secondaryRoot.classList.add('secondary-only');
            onWindowLoadedEmitter.fire(secondaryWin);

            expect(secondaryRoot.getAttribute('data-color-scheme')).to.equal('light');

            document.documentElement.setAttribute('data-color-scheme', 'dark');
            document.documentElement.classList.add('dark');
            await waitForMutationObservers();

            expect(secondaryRoot.getAttribute('data-color-scheme')).to.equal('dark');
            expect(secondaryRoot.classList.contains('dark')).to.be.true;

            document.documentElement.removeAttribute('data-color-scheme');
            document.documentElement.classList.remove('dark');
            await waitForMutationObservers();

            expect(secondaryRoot.hasAttribute('data-color-scheme')).to.be.false;
            expect(secondaryRoot.classList.contains('dark')).to.be.false;
            expect(secondaryRoot.classList.contains('secondary-only')).to.be.true;
            expect(secondaryRoot.getAttribute('lang')).to.equal('en');
        });
    });

    describe('window lifecycle', () => {

        it('stops tracking a closed window', async () => {
            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            onWindowLoadedEmitter.fire(secondaryWin);

            // Close the window
            onWindowClosedEmitter.fire(secondaryWin);

            // Add a new style — it should NOT appear in the closed window
            const style = document.createElement('style');
            style.textContent = '.after-close { color: pink; }';
            document.head.appendChild(style);

            await new Promise(resolve => setTimeout(resolve, 10));

            const clonedStyles = secondaryWin.document.head.querySelectorAll('style');
            const clonedTexts = Array.from(clonedStyles).map(s => s.textContent);
            expect(clonedTexts).to.not.include('.after-close { color: pink; }');
        });

        it('cleans up mainOriginatedClasses when window is closed', () => {
            mirror.onStart();

            const secondaryWin = createSecondaryWindow();
            onWindowLoadedEmitter.fire(secondaryWin);

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const mirrorAny = mirror as any;
            expect(mirrorAny.mainOriginatedClasses.has(secondaryWin)).to.be.true;

            onWindowClosedEmitter.fire(secondaryWin);

            expect(mirrorAny.mainOriginatedClasses.has(secondaryWin)).to.be.false;
        });
    });
});
