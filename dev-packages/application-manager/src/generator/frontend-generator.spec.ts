// *****************************************************************************
// Copyright (C) 2026 STMicroelectronics and others.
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

import { expect } from 'chai';
import { ApplicationPackage } from '@theia/application-package';
import { FrontendGenerator } from './frontend-generator';

class TestFrontendGenerator extends FrontendGenerator {
    indexHtml(): Promise<string> {
        return this.compileIndexHtml(new Map());
    }
    indexJs(): string {
        return this.compileIndexJs(new Map(), new Map());
    }
}

function createPackage(preloadTemplate?: string): ApplicationPackage {
    // The page only looks at the generator and frontend configuration, so stub those
    // instead of loading a real application from disk.
    const pck = Object.create(ApplicationPackage.prototype) as ApplicationPackage;
    Object.defineProperties(pck, {
        props: {
            value: {
                generator: { config: { preloadTemplate } },
                frontend: { config: { applicationName: 'Test' } }
            }
        },
        extensionPackages: { value: [] },
        isBrowser: { value: () => true },
        isBrowserOnly: { value: () => false },
        ifElectron: { value: (value: string, defaultValue = '') => defaultValue },
        ifBrowserOnly: { value: (value: string, defaultValue = '') => defaultValue }
    });
    return pck;
}

/** The stylesheet link of the page, as far as `stylesheetLoaded()` of the generated `index.js` uses it. */
class TestStylesheetLink extends EventTarget {
    sheet: object | undefined;
    protected readonly attributes = new Set<string>();
    constructor(public rel: string) {
        super();
    }
    hasAttribute(name: string): boolean {
        return this.attributes.has(name);
    }
    setAttribute(name: string): void {
        this.attributes.add(name);
    }
}

interface StylesheetLoadedTest {
    /** Runs the `onerror` handler that the page gives the link. */
    linkError(link: TestStylesheetLink): void;
    /** Runs `stylesheetLoaded()` of the generated `index.js` and reports whether it settled within a few ticks. */
    stylesheetLoaded(link: TestStylesheetLink): { settled: () => Promise<boolean> };
    errors: string[];
}

async function createStylesheetLoadedTest(): Promise<StylesheetLoadedTest> {
    const generator = new TestFrontendGenerator(createPackage());
    const onerror = /onerror="([^"]*)"/.exec(await generator.indexHtml())![1];
    const indexJs = generator.indexJs();
    const declaration = (name: string): string => new RegExp(`^function ${name}\\(.*\\) \\{$[\\s\\S]*?^\\}$`, 'm').exec(indexJs)![0];
    const errors: string[] = [];
    return {
        linkError: link => new Function(onerror).call(link),
        stylesheetLoaded: link => {
            const document = { querySelector: () => link };
            const console = { error: (message: string) => errors.push(message) };
            const stylesheetLoaded = new Function('document', 'console',
                `${declaration('reportError')}\n${declaration('stylesheetLoaded')}\nreturn stylesheetLoaded;`)(document, console);
            let settled = false;
            stylesheetLoaded().then(() => settled = true);
            return { settled: () => new Promise(resolve => setTimeout(() => resolve(settled), 10)) };
        },
        errors
    };
}

/** An element of the page, as far as its inline skeleton script uses it: the script must not set `style` attributes. */
class TestElement {
    readonly style: Record<string, string> = {};
    children: TestElement[] = [];
    constructor(public className = '') { }
    appendChild(child: TestElement): TestElement {
        this.children.push(child);
        return child;
    }
    replaceChildren(...children: TestElement[]): void {
        this.children = children;
    }
    querySelector(selector: string): TestElement | undefined {
        for (const child of this.children) {
            const found = `.${child.className}` === selector ? child : child.querySelector(selector);
            if (found) {
                return found;
            }
        }
        return undefined;
    }
}

interface SkeletonScriptTest {
    /** The size of the window that loads the page. */
    window: { width: number, height: number };
    /** The layout of the record of the last session, if there is a record. */
    layout?: Record<string, number>;
    /** Colours of that record other than the names of the parts, `undefined` for a part without a colour. */
    colors?: Record<string, string | undefined>;
    /** What `localStorage` has besides, or in place of, that record. */
    storage?: Record<string, string>;
}

interface SkeletonScriptResult {
    /** The children of the preload element once the script has run. */
    children: TestElement[];
    /** The background colour that the script set for the page, if it set one. */
    background?: string;
    /** The parts of the skeleton by their colour, and the area of the spinner. */
    titleBar?: TestElement;
    toolbar?: TestElement;
    statusBar?: TestElement;
    activityBar?: TestElement;
    sideBar?: TestElement;
    panel?: TestElement;
    spinnerArea?: TestElement;
    spinner: TestElement;
}

/** Runs the inline skeleton script of the generated page. */
async function runSkeletonScript(test: SkeletonScriptTest): Promise<SkeletonScriptResult> {
    const html = await new TestFrontendGenerator(createPackage()).indexHtml();
    const script = /<script type="text\/javascript">([\s\S]*?)<\/script>/.exec(html)![1];
    const colors = { titleBar: 'title', toolbar: 'toolbar', statusBar: 'status', activityBar: 'activity', sideBar: 'side', panel: 'panel', ...test.colors };
    const storage = new Map<string, string>();
    if (test.layout) {
        storage.set('theia.startupSkeleton', JSON.stringify({ version: 1, time: 1, colors, layout: test.layout }));
    }
    for (const [key, value] of Object.entries(test.storage ?? {})) {
        storage.set(key, value);
    }
    const properties = new Map<string, string>();
    const spinner = new TestElement('theia-preload-spinner');
    const preload = new TestElement('theia-preload theia-preload-default');
    preload.appendChild(spinner);
    const window = {
        localStorage: { getItem: (key: string) => storage.get(key) },
        matchMedia: () => ({ matches: true }),
        innerWidth: test.window.width,
        innerHeight: test.window.height
    };
    const document = {
        documentElement: { style: { setProperty: (name: string, value: string) => properties.set(name, value) } },
        createElement: () => new TestElement(),
        querySelector: () => preload
    };
    new Function('window', 'document', 'location', script)(window, document, { hash: '' });
    const skeleton = preload.querySelector('.theia-preload-skeleton');
    const part = (color: string) => skeleton?.children.find(child => child.style.background === color);
    return {
        children: preload.children,
        background: properties.get('--theia-editor-background'),
        titleBar: part(colors.titleBar),
        toolbar: part('toolbar'),
        statusBar: part(colors.statusBar),
        activityBar: part(colors.activityBar),
        sideBar: part(colors.sideBar),
        panel: part(colors.panel),
        spinnerArea: skeleton?.querySelector('.theia-preload-skeleton-editor'),
        spinner
    };
}

/** What a Content-Security-Policy without `'unsafe-inline'` blocks: a style, a script without a source, an event handler or a style attribute. */
const inlineCode = /<style|<script(?![^>]*\ssrc=)|\son[a-z]+=|\sstyle=/;

describe('FrontendGenerator', () => {

    describe('index.html', () => {

        it('preloads the stylesheet for the default loading indicator', async () => {
            const html = await new TestFrontendGenerator(createPackage()).indexHtml();
            expect(html).to.contain('<link rel="preload" as="style" href="./bundle.css"');
            expect(html).not.to.contain('<link rel="stylesheet"');
            expect(html).to.contain('theia-preload-default');
        });

        it('links the stylesheet for a preload template', async () => {
            const html = await new TestFrontendGenerator(createPackage('<div class="my-loader"></div>')).indexHtml();
            expect(html).to.contain('<link rel="stylesheet" href="./bundle.css">');
            expect(html).not.to.contain('rel="preload"');
            expect(html).not.to.contain('data-theia-stylesheet');
            expect(html).not.to.contain('<style>');
            expect(html).to.contain('<div class="theia-preload"><div class="my-loader"></div></div>');
            expect(html).not.to.match(inlineCode);
        });

        it('links the stylesheet for a preload template when an override of the head calls super', async () => {
            // as an application did to add to the head before the page preloaded its stylesheet
            class HeadFrontendGenerator extends TestFrontendGenerator {
                protected override async compileIndexHead(frontendModules: Map<string, string>): Promise<string> {
                    return await super.compileIndexHead(frontendModules) + '<link rel="icon" href="./favicon.ico">';
                }
            }
            const html = await new HeadFrontendGenerator(createPackage('<div class="my-loader"></div>')).indexHtml();
            expect(html).to.contain('<link rel="stylesheet" href="./bundle.css">');
            expect(html).not.to.contain('rel="preload"');
            expect(html).not.to.contain('<style>');
            expect(html).to.contain('<link rel="icon" href="./favicon.ico">');
        });

        it('has no inline code with the overrides for a Content-Security-Policy that forbids it', async () => {
            class NoInlineCodeFrontendGenerator extends TestFrontendGenerator {
                protected override compileIndexStylesheet(): string {
                    return '<link rel="stylesheet" href="./bundle.css">';
                }
                protected override compileIndexSkeletonScript(): string {
                    return '';
                }
            }
            const html = await new NoInlineCodeFrontendGenerator(createPackage()).indexHtml();
            expect(html).not.to.match(inlineCode);
            expect(html).to.contain('<link rel="stylesheet" href="./bundle.css">');
            expect(html).to.contain('<svg class="theia-preload-spinner"');
            // and the default page has all of it
            expect((await new TestFrontendGenerator(createPackage()).indexHtml()).match(new RegExp(inlineCode, 'g'))).to.have.lengthOf(4);
        });

        it('gives the default loading indicator its size without its styles', async () => {
            // a head that links the stylesheet, or a Content-Security-Policy, leaves the page without the inline styles
            const html = await new TestFrontendGenerator(createPackage()).indexHtml();
            expect(html).to.contain('<svg class="theia-preload-spinner" viewBox="0 0 16 16" width="72" height="72"');
        });

    });

    describe('skeleton script of index.html', () => {

        const window = { width: 1200, height: 800 };
        const layout = { top: 30, statusBar: 22, leftBar: 48, left: 300, rightBar: 0, right: 0, bottom: 200 };

        it('draws the parts of the last session with the spinner in the editor area', async () => {
            const result = await runSkeletonScript({ window, layout });
            expect(result.titleBar?.style).to.deep.equal({ top: '0px', left: '0px', right: '0px', height: '30px', background: 'title' });
            expect(result.statusBar?.style).to.deep.equal({ bottom: '0px', left: '0px', right: '0px', height: '22px', background: 'status' });
            expect(result.activityBar?.style).to.deep.equal({ top: '30px', bottom: '22px', left: '0px', width: '48px', background: 'activity' });
            expect(result.sideBar?.style).to.deep.equal({ top: '30px', bottom: '22px', left: '48px', width: '300px', background: 'side' });
            expect(result.panel?.style).to.deep.equal({ bottom: '22px', left: '348px', right: '0px', height: '200px', background: 'panel' });
            expect(result.spinnerArea?.style).to.deep.equal({ top: '30px', bottom: '222px', left: '348px', right: '0px' });
            expect(result.spinnerArea?.children).to.deep.equal([result.spinner]);
            expect(result.toolbar).to.be.undefined;
        });

        it('keeps the spinner without a record of the last session', async () => {
            const result = await runSkeletonScript({ window });
            expect(result.children).to.deep.equal([result.spinner]);
        });

        it('applies the last background colour with the skeleton', async () => {
            const result = await runSkeletonScript({ window, layout, storage: { 'theme.background': '#123456' } });
            expect(result.background).to.equal('#123456');
            expect(result.titleBar).not.to.be.undefined;
        });

        it('applies the last background colour and keeps the spinner when the record cannot be read', async () => {
            const result = await runSkeletonScript({ window, storage: { 'theia.startupSkeleton': '{"version":1,"lay', 'theme.background': '#123456' } });
            expect(result.background).to.equal('#123456');
            expect(result.children).to.deep.equal([result.spinner]);
        });

        it('draws what the last session had between the title bar and the side bars', async () => {
            // a toolbar of 28 pixels
            const result = await runSkeletonScript({ window, layout: { ...layout, mainTop: 58 } });
            expect(result.titleBar?.style).to.deep.equal({ top: '0px', left: '0px', right: '0px', height: '30px', background: 'title' });
            expect(result.toolbar?.style).to.deep.equal({ top: '30px', left: '0px', right: '0px', height: '28px', background: 'toolbar' });
            expect(result.activityBar?.style).to.deep.equal({ top: '58px', bottom: '22px', left: '0px', width: '48px', background: 'activity' });
            expect(result.sideBar?.style).to.deep.equal({ top: '58px', bottom: '22px', left: '48px', width: '300px', background: 'side' });
            expect(result.spinnerArea?.style).to.deep.equal({ top: '58px', bottom: '222px', left: '348px', right: '0px' });
        });

        it('leaves room for what the last session had there without a colour', async () => {
            const result = await runSkeletonScript({ window, layout: { ...layout, mainTop: 58 }, colors: { toolbar: undefined } });
            expect(result.toolbar).to.be.undefined;
            expect(result.activityBar?.style.top).to.equal('58px');
        });

        it('keeps a panel that is higher than the main area of the window below a toolbar', async () => {
            const result = await runSkeletonScript({ window, layout: { ...layout, mainTop: 58, bottom: 770 } });
            expect(result.panel?.style.height).to.equal('720px');
        });

        it('centers the spinner over a panel that leaves the editor area no room for it', async () => {
            // 48 pixels are left of the main area, less than the size of the spinner
            const result = await runSkeletonScript({ window, layout: { ...layout, bottom: 700 } });
            expect(result.panel?.style.height).to.equal('700px');
            expect(result.spinnerArea?.style).to.deep.equal({ top: '30px', bottom: '22px', left: '348px', right: '0px' });
        });

        it('keeps a panel that is higher than the main area of the window below the title bar', async () => {
            const result = await runSkeletonScript({ window, layout: { ...layout, bottom: 770 } });
            expect(result.panel?.style).to.deep.equal({ bottom: '22px', left: '348px', right: '0px', height: '748px', background: 'panel' });
            expect(result.spinnerArea?.style).to.deep.equal({ top: '30px', bottom: '22px', left: '348px', right: '0px' });
        });

        it('centers the spinner over side bars that leave the editor area no room for it', async () => {
            const result = await runSkeletonScript({ window, layout: { ...layout, left: 600, rightBar: 48, right: 500 } });
            expect(result.spinnerArea?.style).to.deep.equal({ top: '30px', bottom: '222px', left: '0px', right: '0px' });
        });

    });

    describe('index.js', () => {

        it('starts the application once the stylesheet applies', async () => {
            const test = await createStylesheetLoadedTest();
            const link = new TestStylesheetLink('stylesheet');
            const loaded = test.stylesheetLoaded(link);
            expect(await loaded.settled()).to.be.false;

            link.sheet = {};
            link.dispatchEvent(new Event('load'));
            expect(await loaded.settled()).to.be.true;
            expect(test.errors).to.be.empty;
        });

        it('applies the stylesheet itself when its preload failed', async () => {
            const test = await createStylesheetLoadedTest();
            const link = new TestStylesheetLink('preload');
            test.linkError(link);
            const loaded = test.stylesheetLoaded(link);
            expect(link.rel).to.equal('stylesheet');
            expect(await loaded.settled()).to.be.false;

            link.sheet = {};
            link.dispatchEvent(new Event('load'));
            expect(await loaded.settled()).to.be.true;
        });

        it('starts the application without the stylesheet when it failed before index.js ran', async () => {
            const test = await createStylesheetLoadedTest();
            const link = new TestStylesheetLink('stylesheet');
            test.linkError(link);
            expect(await test.stylesheetLoaded(link).settled()).to.be.true;
            expect(test.errors).to.deep.equal(['Failed to load the stylesheet.']);
        });

        it('starts the application without the stylesheet when it fails', async () => {
            const test = await createStylesheetLoadedTest();
            const link = new TestStylesheetLink('stylesheet');
            const loaded = test.stylesheetLoaded(link);
            test.linkError(link);
            link.dispatchEvent(new Event('error'));
            expect(await loaded.settled()).to.be.true;
            expect(test.errors).to.deep.equal(['Failed to load the stylesheet.']);
        });

    });

});
