// *****************************************************************************
// Copyright (C) 2017 TypeFox and others.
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

/* eslint-disable @stylistic/indent */

import { DefaultTheme } from '@theia/application-package/lib/application-props';
import { EOL } from 'os';
import { AbstractGenerator, GeneratorOptions } from './abstract-generator';
import { existsSync, readFileSync } from 'fs';

/** The width and height of the default loading indicator of the page, in CSS pixels. */
const PRELOAD_SPINNER_SIZE = 72;

export class FrontendGenerator extends AbstractGenerator {

    async generate(options?: GeneratorOptions): Promise<void> {
        await this.write(this.pck.frontend('index.html'), await this.compileIndexHtml(this.pck.targetFrontendModules));
        await this.write(this.pck.frontend('index.js'), this.compileIndexJs(this.pck.targetFrontendModules, this.pck.targetFrontendPreloadModules));
        await this.write(this.pck.frontend('secondary-window.html'), this.compileSecondaryWindowHtml());
        await this.write(this.pck.frontend('secondary-index.js'), this.compileSecondaryIndexJs(this.pck.secondaryWindowModules));
        if (this.pck.isElectron()) {
            await this.write(this.pck.frontend('preload.js'), this.compilePreloadJs());
        }
    }

    protected compileIndexPreload(frontendModules: Map<string, string>): string {
        const template = this.pck.props.generator.config.preloadTemplate;
        if (!template) {
            return '';
        }

        // Support path to html file
        if (existsSync(template)) {
            return readFileSync(template).toString();
        }

        return template;
    }

    protected async compileIndexHtml(frontendModules: Map<string, string>): Promise<string> {
        const template = this.compileIndexPreload(frontendModules);
        // No element for an empty script: the page can then do without inline code, see `compileIndexStylesheet`.
        const skeletonScript = template ? '' : this.compileIndexSkeletonScript();
        const preload = template
            ? `<div class="theia-preload">${template}</div>`
            : `<div class="theia-preload theia-preload-default">${this.compileIndexSpinner()}</div>${skeletonScript && `
    <script type="text/javascript">${skeletonScript}</script>`}`;
        return `<!DOCTYPE html>
<html lang="en">

<head>${await this.compileIndexHead(frontendModules)}
</head>

<body>
    ${preload}
    <script type="text/javascript" src="./bundle.js" charset="utf-8"></script>
</body>

</html>`;
    }

    protected async compileIndexHead(frontendModules: Map<string, string>): Promise<string> {
        return `
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="apple-mobile-web-app-capable" content="yes">
  ${this.compileIndexStylesheet(frontendModules)}
  <title>${this.pck.props.frontend.config.applicationName}</title>`;
    }

    /**
     * How the page loads `bundle.css`. With a preload template, which may rely on the stylesheet, it is linked
     * as before and blocks the first paint. Otherwise it is preloaded, after the styles that the page needs
     * until then, see {@link compileIndexCriticalCss}.
     * An application whose Content-Security-Policy forbids inline code can return the link alone, and an empty
     * string from {@link compileIndexSkeletonScript}: the stylesheet of `@theia/core` styles the loading indicator too.
     */
    protected compileIndexStylesheet(frontendModules: Map<string, string>): string {
        if (this.compileIndexPreload(frontendModules)) {
            return '<link rel="stylesheet" href="./bundle.css">';
        }
        return `<style>${this.compileIndexCriticalCss()}</style>
  <link rel="preload" as="style" href="./bundle.css" data-theia-stylesheet onload="this.onload=null;this.rel='stylesheet'"
    onerror="if(this.rel==='stylesheet')this.setAttribute('data-theia-stylesheet-failed','')">`;
    }

    /**
     * The styles the page needs before `bundle.css` has loaded: the page background and the loading
     * indicator. The stylesheet, which carries the icon font, is preloaded rather than linked, so that
     * neither the first paint nor the inline skeleton script waits for it; the generated `index.js`
     * waits for it before the application starts.
     * The stylesheet of `@theia/core` has the same `.theia-preload` rules, for a page that does not get these
     * styles: one whose head links the stylesheet instead, or whose Content-Security-Policy blocks inline styles.
     * A change to a rule here has to be made there as well.
     */
    protected compileIndexCriticalCss(): string {
        return `
    html, body { margin: 0; height: 100%; background: var(--theia-editor-background, ${DefaultTheme.defaultBackgroundColor(true)}); }
    @media (prefers-color-scheme: light) { html, body { background: var(--theia-editor-background, ${DefaultTheme.defaultBackgroundColor(false)}); } }
    .theia-preload { position: absolute; top: 0; left: 0; right: 0; bottom: 0; z-index: 50000; background: var(--theia-editor-background); }
    .theia-preload { display: flex; justify-content: center; align-items: center; transition: opacity 0.15s; }
    .theia-preload.theia-hidden { opacity: 0; pointer-events: none; }
    .theia-preload-spinner { width: ${PRELOAD_SPINNER_SIZE}px; height: ${PRELOAD_SPINNER_SIZE}px; color: #777; animation: theia-preload-rotate 1s linear infinite; }
    @keyframes theia-preload-rotate { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
    .theia-preload-skeleton { position: absolute; top: 0; left: 0; right: 0; bottom: 0; }
    .theia-preload-skeleton > div { position: absolute; }
    .theia-preload-skeleton-editor { display: flex; justify-content: center; align-items: center; }
  `;
    }

    /**
     * The default loading indicator: an inline SVG that does not depend on the icon font. Its size attributes
     * keep it in shape where its styles do not apply, as under a Content-Security-Policy that blocks inline
     * styles until `bundle.css` has loaded.
     */
    protected compileIndexSpinner(): string {
        return `<svg class="theia-preload-spinner" viewBox="0 0 16 16" width="${PRELOAD_SPINNER_SIZE}" height="${PRELOAD_SPINNER_SIZE}" aria-hidden="true">`
            + '<path fill="currentColor" d="M13.917 7A6.002 6.002 0 0 0 2.083 7H1.071a7.002 7.002 0 0 1 13.858 0h-1.012z"/></svg>';
    }

    /**
     * Draws the workbench skeleton of the last session, stored by `StartupSkeletonContribution` of `@theia/core`
     * under the `theia.startupSkeleton` key, suffixed with the workspace hash of the URL where there is one,
     * in place of the spinner, and applies the last background colour (`theme.background`, as the theme
     * preload contribution does later) before the bundle runs. The background comes first: a record that
     * cannot be read costs the page its skeleton only.
     * The storage keys and the record version are those of `StartupSkeleton` and `DEFAULT_BACKGROUND_COLOR_STORAGE_KEY`
     * in `@theia/core`.
     * The script sets styles as properties of the elements and not as `style` attributes, which a
     * Content-Security-Policy without `'unsafe-inline'` styles blocks even where it allows the script by its hash.
     */
    protected compileIndexSkeletonScript(): string {
        return `
    (function () {
        try {
            var storage = window.localStorage;
            var background = storage.getItem('theme.background')
                || (window.matchMedia('(prefers-color-scheme: dark)').matches
                    ? '${DefaultTheme.defaultBackgroundColor(true)}' : '${DefaultTheme.defaultBackgroundColor(false)}');
            document.documentElement.style.setProperty('--theia-editor-background', background);
            var key = 'theia.startupSkeleton';
            var record = JSON.parse((location.hash && storage.getItem(key + ':' + location.hash)) || storage.getItem(key) || 'null');
            var colors = record && record.version === 1 && record.colors || {};
            var layout = record && record.version === 1 && record.layout;
            var preload = document.querySelector('.theia-preload.theia-preload-default');
            if (!preload || !layout) {
                return;
            }
            var skeleton = document.createElement('div');
            skeleton.className = 'theia-preload-skeleton';
            function place(bounds) {
                var div = document.createElement('div');
                for (var side in bounds) {
                    div.style[side] = bounds[side] + 'px';
                }
                skeleton.appendChild(div);
                return div;
            }
            function part(color, bounds) {
                if (typeof color === 'string') {
                    place(bounds).style.background = color;
                }
            }
            var width = window.innerWidth, height = window.innerHeight;
            var top = layout.top || 0, status = layout.statusBar || 0;
            // The parts below the title bar start below what the shell has between them, such as a toolbar.
            var mainTop = Math.max(top, layout.mainTop || 0);
            var leftBar = layout.leftBar || 0, left = layout.left || 0, rightBar = layout.rightBar || 0, right = layout.right || 0;
            // The panel stays below the title bar, also in a window that is smaller than the one of the last session.
            var bottom = Math.max(0, Math.min(layout.bottom || 0, height - mainTop - status));
            if (top) { part(colors.titleBar, { top: 0, left: 0, right: 0, height: top }); }
            if (mainTop > top) { part(colors.toolbar, { top: top, left: 0, right: 0, height: mainTop - top }); }
            if (status) { part(colors.statusBar, { bottom: 0, left: 0, right: 0, height: status }); }
            if (leftBar) { part(colors.activityBar, { top: mainTop, bottom: status, left: 0, width: leftBar }); }
            if (left) { part(colors.sideBar, { top: mainTop, bottom: status, left: leftBar, width: left }); }
            if (rightBar) { part(colors.activityBar, { top: mainTop, bottom: status, right: 0, width: rightBar }); }
            if (right) { part(colors.sideBar, { top: mainTop, bottom: status, right: rightBar, width: right }); }
            if (bottom) { part(colors.panel, { bottom: status, left: leftBar + left, right: rightBar + right, height: bottom }); }
            // Keep the spinner, centered in the editor area of the skeleton. Where the panel or the side bars
            // leave the editor area no room for the spinner, it is centered over them as well.
            var tall = height - mainTop - status - bottom >= ${PRELOAD_SPINNER_SIZE};
            var wide = width - leftBar - left - rightBar - right >= ${PRELOAD_SPINNER_SIZE};
            var editorArea = place({
                top: mainTop, bottom: status + (tall ? bottom : 0), left: wide ? leftBar + left : 0, right: wide ? rightBar + right : 0
            });
            editorArea.className = 'theia-preload-skeleton-editor';
            var spinner = preload.querySelector('.theia-preload-spinner');
            if (spinner) {
                editorArea.appendChild(spinner);
            }
            preload.replaceChildren(skeleton);
        } catch (error) {
            // No skeleton: the spinner stays.
        }
    })();
  `;
    }

    /**
     * Everything the emitted code requires ahead of the `await preload(container)` that ends the
     * preload phase runs while the localization data is still missing. A module of '@theia/core'
     * required there has to be listed in 'dev-packages/private-eslint-plugin/util/preload-phase-modules.json',
     * which is what the '@theia/preload-localization-check' ESLint rule checks such modules against.
     * The test of that list runs this generator and fails when the two drift apart.
     */
    protected compileIndexJs(frontendModules: Map<string, string>, frontendPreloadModules: Map<string, string>): string {
        return `\
// @ts-check
import 'reflect-metadata';
import { Container } from '@theia/core/shared/inversify';
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
${this.emitStartupLogger('Frontend', 'frontend page start')}
${this.emitStartupLog('loading modules...')}

FrontendApplicationConfigProvider.set(${this.prettyStringify(this.pck.props.frontend.config)});

${this.ifMonaco(() => `
self.MonacoEnvironment = {
    getWorkerUrl: function (moduleId, label) {
        return './editor.worker.js';
    }
}`)}

/**
 * Logs how long a step of the start-up took, in the format of the \`Stopwatch\`, and records it as a user timing
 * measure, so that it shows both in the start-up reports and in a performance trace.
 */
function measureStartup(activity, startTime) {
    const endTime = performance.now();
    performance.measure(\`Frontend \${activity}\`, { start: startTime, end: endTime });
    console.debug(\`Frontend \${activity}: \${(endTime - startTime).toFixed(1)} ms [\${(endTime / 1000).toFixed(3)} s since frontend page start]\`);
}

let taskStartTime = performance.now();

/**
 * Yields to the event loop when the current task has run for longer than ${this.moduleLoadingTaskBudget()} ms, so that the page can
 * paint and handle events between the modules instead of being blocked until all of them are loaded.
 */
function yieldIfDue() {
    if (performance.now() - taskStartTime < ${this.moduleLoadingTaskBudget()}) {
        return undefined;
    }
    const scheduler = self['scheduler'];
    const yielded = scheduler && typeof scheduler.yield === 'function'
        ? scheduler.yield()
        : new Promise(resolve => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => {
                channel.port1.close();
                resolve(undefined);
            };
            channel.port2.postMessage(undefined);
        });
    return yielded.then(() => {
        taskStartTime = performance.now();
    });
}

/**
 * Loads a container module and measures it. The time includes the evaluation of every module that it is the first to require.
 */
async function load(container, name, loadModule) {
    const startTime = performance.now();
    const containerModule = await loadModule();
    container.load(containerModule.default);
    measureStartup(\`module \${name}\`, startTime);
    await yieldIfDue();
}

/**
 * The page preloads its stylesheet instead of linking it, so that it paints its loading indicator or skeleton
 * without waiting for it. The application must not start before the stylesheet applies, though.
 */
function stylesheetLoaded() {
    const link = document.querySelector('link[data-theia-stylesheet]');
    if (!link) {
        return Promise.resolve();
    }
    if (link.rel !== 'stylesheet') {
        // Not applied yet (or preloading is unsupported): apply it now, the preload is reused if there is one.
        link.rel = 'stylesheet';
    }
    return new Promise(resolve => {
        const failed = () => {
            reportError('Failed to load the stylesheet.');
            resolve();
        };
        const settle = () => {
            if (link.sheet) {
                resolve();
            } else if (link.hasAttribute('data-theia-stylesheet-failed')) {
                // It failed before this script ran, so no more events follow.
                failed();
            } else {
                // The preload finished but the stylesheet is not applied yet; its own load event follows.
                link.addEventListener('load', settle, { once: true });
            }
        };
        link.addEventListener('error', failed, { once: true });
        settle();
    });
}

function reportError(message, reason) {
    console.error(message);
    if (reason) {
        console.error(reason);
    }
}

/**
 * Loads the \`frontendPreload\` modules and runs the \`Preloader\`.
 * Resolves to \`false\` if the frontend cannot start.
 */
async function preload(container) {
    let preloadModulesLoaded = false;
    try {
${Array.from(frontendPreloadModules.values(), jsModulePath => `\
        await load(container, '${jsModulePath}', () => import('${jsModulePath}'));`).join(EOL)}
        preloadModulesLoaded = true;
    } catch (reason) {
        reportError('Failed to run preload scripts.', reason);
    }
${this.ifElectron(`
    // The window loads while the backend is still starting, and the Preloader makes the first connection to it.
    // The port is resolved once the preload modules are loaded, so that they can rebind the resolver.
    try {
        const { ElectronBackendPortResolver } = await import('@theia/core/lib/electron-browser/messaging/electron-backend-port-resolver');
        await container.get(ElectronBackendPortResolver).resolve();
        ${this.emitStartupLog('backend port resolved')}
    } catch (reason) {
        reportError('Failed to resolve the backend port.', reason);
        return false;
    }
`)}
    if (preloadModulesLoaded) {
        try {
            const { Preloader } = await import('@theia/core/lib/browser/preload/preloader');
            const preloader = container.get(Preloader);
            await preloader.initialize();
        } catch (reason) {
            reportError('Failed to run preload scripts.', reason);
        }
    }
    return true;
}

export default (async () => {
    const { messagingFrontendModule } = await import('@theia/core/lib/${this.pck.isBrowser() || this.pck.isBrowserOnly()
                ? 'browser/messaging/messaging-frontend-module'
                : 'electron-browser/messaging/electron-messaging-frontend-module'}');
    const container = new Container();
    container.load(messagingFrontendModule);
    ${this.ifBrowserOnly(`const { messagingFrontendOnlyModule } = await import('@theia/core/lib/browser-only/messaging/messaging-frontend-only-module');
    container.load(messagingFrontendOnlyModule);`)}

    ${this.emitStartupLog('container created')}

    const preloadStartTime = performance.now();
    if (!await preload(container)) {
        return;
    }
    measureStartup('preload', preloadStartTime);
    ${this.emitStartupLog('preloaded')}

    ${this.ifMonaco(() => `
    const monacoStartTime = performance.now();
    const { MonacoInit } = await import('@theia/monaco/lib/browser/monaco-init');
    measureStartup('Monaco module', monacoStartTime);
    await yieldIfDue();
    `)};

    const coreModulesStartTime = performance.now();
    const { FrontendApplication } = await import('@theia/core/lib/browser');
    const { frontendApplicationModule } = await import('@theia/core/lib/browser/frontend-application-module');
    const { loggerFrontendModule } = await import('@theia/core/lib/browser/logger-frontend-module');

    container.load(frontendApplicationModule);
    ${this.pck.ifBrowserOnly(`const { frontendOnlyApplicationModule } = await import('@theia/core/lib/browser-only/frontend-only-application-module');
    container.load(frontendOnlyApplicationModule);`)}

    container.load(loggerFrontendModule);
    ${this.ifBrowserOnly(`const { loggerFrontendOnlyModule } = await import('@theia/core/lib/browser-only/logger-frontend-only-module');
    container.load(loggerFrontendOnlyModule);`)}

    measureStartup('core modules', coreModulesStartTime);
    ${this.emitStartupLog('core modules loaded')}

    try {
        await yieldIfDue();
        const modulesStartTime = performance.now();
${Array.from(frontendModules.values(), jsModulePath => `\
        await load(container, '${jsModulePath}', () => import('${jsModulePath}'));`).join(EOL)}
        ${this.ifMonaco(() => `
        MonacoInit.init(container);
        `)};
        measureStartup('modules', modulesStartTime);
        ${this.emitStartupLog('modules loaded')}
        await stylesheetLoaded();
        ${this.emitStartupLog('stylesheet loaded')}
        await start();
    } catch (reason) {
        console.error('Failed to start the frontend application.');
        if (reason) {
            console.error(reason);
        }
    }

    function start() {
        (window['theia'] = window['theia'] || {}).container = container;
        ${this.emitStartupLog('resolving application')}
        const resolveStartTime = performance.now();
        const application = container.get(FrontendApplication);
        measureStartup('application resolution', resolveStartTime);
        ${this.emitStartupLog('application resolved')}
        return application.start();
    }
})();
`;
    }

    /**
     * The time in milliseconds after which the loading of the frontend modules yields to the event loop.
     * Loading a module is not interrupted, so a task can run longer when a module takes longer to load.
     */
    protected moduleLoadingTaskBudget(): number {
        return 50;
    }

    /** HTML for secondary windows that contain an extracted widget. */
    protected compileSecondaryWindowHtml(): string {
        return `<!DOCTYPE html>
<html lang="en">

<head>
    <meta charset="UTF-8">
    <title>Theia — Secondary Window</title>
    <style>
    html, body {
        overflow: hidden;
        -ms-overflow-style: none;
    }

    body {
        margin: 0;
        display: flex;
        flex-direction: column;
    }

    html,
    head,
    body {
        width: 100% !important;
        height: 100% !important;
    }

    #theia-top-panel {
        flex: 0 0 auto;
    }

    #theia-top-panel:empty {
        display: none;
    }

    #widget-host {
        width: 100% !important;
        flex: 1 1 auto;
        overflow: hidden;
    }

    .secondary-widget-root {
        width: 100% !important;
        height: 100% !important;
    }
    </style>
    <link rel="stylesheet" href="./bundle.css">
    <link rel="stylesheet" href="./secondary-window.css">
</head>

<body>
    <div id="theia-top-panel"></div>
    <div id="widget-host"></div>
</body>

</html>`;
    }

    protected compileSecondaryIndexJs(secondaryWindowModules: Map<string, string>): string {
        return `\
// @ts-check
import 'reflect-metadata';
import { Container } from '@theia/core/shared/inversify';

export default (async () => {
    const { frontendApplicationModule } = await import('@theia/core/lib/browser/frontend-application-module');
    const container = new Container();
    container.load(frontendApplicationModule);
${Array.from(secondaryWindowModules.values(), jsModulePath => `\
    container.load((await import('${jsModulePath}')).default);`).join(EOL)}
})();
`;
    }

    compilePreloadJs(): string {
        const preloadModules = Array.from(this.pck.preloadModules.values());
        return `\
// @ts-check
${preloadModules.map((path, index) => `import { preload as preload${index} } from '${path}';`).join(EOL)}

${preloadModules.map((_, index) => `preload${index}();`).join(EOL)}
`;
    }
}
