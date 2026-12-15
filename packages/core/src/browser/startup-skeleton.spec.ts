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
import { Emitter } from '../common/event.js';
import { Deferred } from '../common/promise-util.js';
import { enableJSDOM } from './test/jsdom.js';
import type { FrontendApplication } from './frontend-application.js';
import type * as StartupSkeletonModule from './startup-skeleton.js';

describe('StartupSkeletonContribution', () => {

    let disableJSDOM: () => void;
    let skeleton: typeof StartupSkeletonModule;
    let ready: Deferred<void>;
    let themeChange: Emitter<void>;
    let contribution: StartupSkeletonModule.StartupSkeletonContribution;
    let transientStatusBarStates: StartupSkeletonModule.TransientStatusBarStateContribution[];

    before(async () => {
        // the shell's modules need the DOM when they are loaded
        disableJSDOM = enableJSDOM();
        skeleton = await import('./startup-skeleton.js');
    });

    after(() => {
        disableJSDOM();
    });

    beforeEach(() => {
        window.localStorage.clear();
        window.location.hash = '';
        ready = new Deferred<void>();
        themeChange = new Emitter<void>();
        transientStatusBarStates = [];
        contribution = new skeleton.StartupSkeletonContribution();
        Object.assign(contribution, {
            shell: { isAttached: true, isVisible: true },
            transientStatusBarStates: { getContributions: () => transientStatusBarStates },
            themeService: { onDidColorThemeChange: themeChange.event },
            stateService: { reachedState: () => ready.promise },
            storageKeyProvider: new skeleton.StartupSkeletonStorageKeyProviderImpl()
        });
    });

    async function startAndReady(): Promise<void> {
        contribution.onStart({} as FrontendApplication);
        ready.resolve();
        await ready.promise;
    }

    it('does not store a record when the application is ready', async () => {
        window.location.hash = '/workspace/a';
        window.localStorage.setItem('theia.startupSkeleton', 'of the last session');
        await startAndReady();

        expect(window.localStorage.getItem('theia.startupSkeleton:#/workspace/a')).to.be.null;
        expect(window.localStorage.getItem('theia.startupSkeleton')).to.equal('of the last session');
    });

    it('stores the record at the end of the session under the key of the workspace that the window opened', async () => {
        window.location.hash = '/workspace/a';
        await startAndReady();
        contribution.onStop();

        expect(window.localStorage.getItem('theia.startupSkeleton:#/workspace/a')).to.be.a('string');
        expect(window.localStorage.getItem('theia.startupSkeleton')).to.be.a('string');
    });

    it('stores the record under the key of the workspace that the window opened when its URL names another by the end of the session', async () => {
        window.location.hash = '/workspace/a';
        await startAndReady();

        // opening another workspace in the same window sets the hash before it reloads
        window.location.hash = '/workspace/b';
        contribution.onStop();

        expect(window.localStorage.getItem('theia.startupSkeleton:#/workspace/a')).to.be.a('string');
        expect(window.localStorage.getItem('theia.startupSkeleton:#/workspace/b')).to.be.null;
    });

    it('stores the record when the theme changes', async () => {
        window.location.hash = '/workspace/a';
        await startAndReady();
        themeChange.fire();

        expect(window.localStorage.getItem('theia.startupSkeleton:#/workspace/a')).to.be.a('string');
        expect(window.localStorage.getItem('theia.startupSkeleton')).to.be.a('string');
    });

    it('does not store the record when the theme changes after the end of the session', async () => {
        await startAndReady();
        contribution.onStop();
        window.localStorage.clear();
        themeChange.fire();

        expect(window.localStorage.length).to.equal(0);
    });

    it('stores the record under the key that its provider gives at the time', async () => {
        let key = 'theia.startupSkeleton:#/workspace/a';
        Object.assign(contribution, { storageKeyProvider: { getStorageKey: () => key } });
        await startAndReady();
        themeChange.fire();
        const recordOfA = window.localStorage.getItem('theia.startupSkeleton:#/workspace/a');

        key = 'theia.startupSkeleton:#/workspace/b.theia-workspace';
        contribution.onStop();

        expect(window.localStorage.getItem('theia.startupSkeleton:#/workspace/b.theia-workspace')).to.be.a('string');
        expect(window.localStorage.getItem('theia.startupSkeleton:#/workspace/a')).to.equal(recordOfA);
    });

    it('keeps the records of the most recently stored workspaces only', async () => {
        for (let time = 1; time <= 10; time++) {
            window.localStorage.setItem(`theia.startupSkeleton:#/old/${time}`, JSON.stringify({ version: 1, time }));
        }
        window.localStorage.setItem('theia.startupSkeleton:#/not/a/record', '{');
        window.localStorage.setItem('theia:other', 'kept');

        window.location.hash = '/workspace/a';
        await startAndReady();
        contribution.onStop();

        const workspaceKeys = Object.keys(window.localStorage).filter(key => key.startsWith('theia.startupSkeleton:'));
        expect(workspaceKeys).to.have.lengthOf(10);
        expect(workspaceKeys).to.include('theia.startupSkeleton:#/workspace/a');
        expect(workspaceKeys).not.to.include('theia.startupSkeleton:#/old/1');
        expect(workspaceKeys).not.to.include('theia.startupSkeleton:#/not/a/record');
        expect(window.localStorage.getItem('theia.startupSkeleton')).to.be.a('string');
        expect(window.localStorage.getItem('theia:other')).to.equal('kept');
    });

    it('replaces a record of the window that cannot be read', async () => {
        window.location.hash = '/workspace/a';
        window.localStorage.setItem('theia.startupSkeleton:#/workspace/a', '{"version":1,"lay');
        await startAndReady();
        contribution.onStop();

        expect(JSON.parse(window.localStorage.getItem('theia.startupSkeleton:#/workspace/a')!).version).to.equal(1);
        expect(JSON.parse(window.localStorage.getItem('theia.startupSkeleton')!).version).to.equal(1);
    });

    it('takes nothing from a value under the key of the window that is not a record', async () => {
        window.localStorage.setItem('theia.startupSkeleton', '{"version":1,"colors":"red","layout":[7]}');
        await startAndReady();
        contribution.onStop();

        const record = JSON.parse(window.localStorage.getItem('theia.startupSkeleton')!);
        expect(Object.keys(record.colors)).to.deep.equal([]);
        expect(Object.keys(record.layout)).not.to.include('0');
    });

    describe('with a maximized area', () => {

        let topPanel: HTMLElement;
        let splitPanel: HTMLElement;
        let bottomPanel: HTMLElement;
        let mainPanel: HTMLElement;

        function addPanel(id: string, height: () => number, top: () => number = () => 0): HTMLElement {
            const panel = document.createElement('div');
            panel.id = id;
            panel.getBoundingClientRect = () => ({ width: 1000, height: height(), top: top(), bottom: top() + height() }) as DOMRect;
            document.body.appendChild(panel);
            return panel;
        }

        function storedBottom(): number | undefined {
            return JSON.parse(window.localStorage.getItem('theia.startupSkeleton')!).layout.bottom;
        }

        function storedMainTop(): number | undefined {
            return JSON.parse(window.localStorage.getItem('theia.startupSkeleton')!).layout.mainTop;
        }

        let bottomHeight: number;
        let splitPanelTop: number;

        beforeEach(() => {
            bottomHeight = 300;
            splitPanelTop = 58;
            topPanel = addPanel('theia-top-panel', () => 30);
            splitPanel = addPanel('theia-left-right-split-panel', () => 700, () => splitPanelTop);
            mainPanel = addPanel('theia-main-content-panel', () => 400);
            bottomPanel = addPanel('theia-bottom-content-panel', () => bottomHeight);
        });

        afterEach(() => {
            topPanel.remove();
            splitPanel.remove();
            mainPanel.remove();
            bottomPanel.remove();
        });

        it('stores where the area of the side bars and the main area starts below a toolbar', async () => {
            await startAndReady();
            contribution.onStop();

            const { layout } = JSON.parse(window.localStorage.getItem('theia.startupSkeleton')!);
            expect(layout.top).to.equal(30);
            expect(layout.mainTop).to.equal(58);
        });

        describe('and a toolbar', () => {

            const toolbarColor = 'rgb(212, 212, 212)';

            let toolbar: HTMLElement;
            let toolbarHeight: number;

            function storedToolbarColor(): string | undefined {
                return JSON.parse(window.localStorage.getItem('theia.startupSkeleton')!).colors.toolbar;
            }

            beforeEach(() => {
                toolbarHeight = 28;
                toolbar = addPanel('main-toolbar', () => toolbarHeight, () => 30);
                toolbar.style.backgroundColor = toolbarColor;
            });

            afterEach(() => {
                toolbar.remove();
            });

            it('stores the colour of what the shell has between the top panel and the area below it', async () => {
                await startAndReady();
                contribution.onStop();

                expect(storedToolbarColor()).to.equal(toolbarColor);
            });

            it('stores no such colour for a shell that has nothing there', async () => {
                toolbarHeight = 0;
                splitPanelTop = 30;
                await startAndReady();
                contribution.onStop();

                expect(storedToolbarColor()).to.be.undefined;
            });

            it('keeps the last such colour while an area is maximized', async () => {
                await startAndReady();
                themeChange.fire();

                // the toolbar hides while an area is maximized
                mainPanel.classList.add('theia-maximized');
                toolbarHeight = 0;
                splitPanelTop = 30;
                toolbar.style.backgroundColor = 'rgb(1, 2, 3)';
                contribution.onStop();

                expect(storedToolbarColor()).to.equal(toolbarColor);
            });

        });

        it('keeps where the area below the toolbar starts while an area is maximized', async () => {
            await startAndReady();
            themeChange.fire();

            // the toolbar hides while an area is maximized
            mainPanel.classList.add('theia-maximized');
            splitPanelTop = 30;
            contribution.onStop();

            expect(storedMainTop()).to.equal(58);
        });

        it('stores where the area below the top panel starts again once no area is maximized', async () => {
            mainPanel.classList.add('theia-maximized');
            await startAndReady();
            themeChange.fire();
            expect(storedMainTop()).to.be.undefined;

            mainPanel.classList.remove('theia-maximized');
            splitPanelTop = 30;
            contribution.onStop();

            expect(storedMainTop()).to.equal(30);
        });

        it('keeps the last height of the bottom panel while the panel is maximized', async () => {
            await startAndReady();
            themeChange.fire();
            expect(storedBottom()).to.equal(300);

            // the panel fills the overlay below the title bar
            bottomPanel.classList.add('theia-maximized');
            bottomHeight = 730;
            contribution.onStop();

            expect(storedBottom()).to.equal(300);
        });

        it('keeps the last height of the bottom panel while the main area is maximized', async () => {
            await startAndReady();
            themeChange.fire();

            // the panel is left alone in its split panel and fills it
            mainPanel.classList.add('theia-maximized');
            bottomHeight = 700;
            contribution.onStop();

            expect(storedBottom()).to.equal(300);
        });

        it('stores a bottom panel that is collapsed while the main area is maximized', async () => {
            await startAndReady();
            themeChange.fire();

            mainPanel.classList.add('theia-maximized');
            bottomHeight = 0;
            contribution.onStop();

            expect(storedBottom()).to.equal(0);
        });

        it('stores no height of the bottom panel that it never measured without a maximized area', async () => {
            bottomPanel.classList.add('theia-maximized');
            bottomHeight = 730;
            await startAndReady();
            contribution.onStop();

            expect(storedBottom()).to.be.undefined;
        });

        it('stores the height of the bottom panel again once no area is maximized', async () => {
            bottomPanel.classList.add('theia-maximized');
            await startAndReady();
            themeChange.fire();

            bottomPanel.classList.remove('theia-maximized');
            bottomHeight = 250;
            contribution.onStop();

            expect(storedBottom()).to.equal(250);
        });

    });

    describe('with a status bar', () => {

        const normalColor = 'rgb(0, 122, 204)';
        const debuggingColor = 'rgb(204, 102, 51)';

        let statusBar: HTMLElement;
        let debugging: boolean;

        function storedStatusBarColor(): string | undefined {
            return JSON.parse(window.localStorage.getItem('theia.startupSkeleton')!).colors.statusBar;
        }

        beforeEach(() => {
            statusBar = document.createElement('div');
            statusBar.id = 'theia-statusBar';
            statusBar.style.backgroundColor = normalColor;
            document.body.appendChild(statusBar);
            debugging = false;
            transientStatusBarStates.push({ hasTransientStatusBarState: () => false }, { hasTransientStatusBarState: () => debugging });
        });

        afterEach(() => {
            statusBar.remove();
        });

        it('stores the colour of the status bar as painted', async () => {
            await startAndReady();
            contribution.onStop();

            expect(storedStatusBarColor()).to.equal(normalColor);
        });

        it('keeps the last colour of the status bar while a contribution has a passing state', async () => {
            await startAndReady();
            themeChange.fire();
            expect(storedStatusBarColor()).to.equal(normalColor);

            debugging = true;
            statusBar.style.backgroundColor = debuggingColor;
            contribution.onStop();

            expect(storedStatusBarColor()).to.equal(normalColor);
        });

        it('stores no colour of the status bar that it only saw in a passing state', async () => {
            debugging = true;
            statusBar.style.backgroundColor = debuggingColor;
            await startAndReady();
            contribution.onStop();

            expect(storedStatusBarColor()).to.be.undefined;
        });

        it('stores the colour of the status bar again once the passing state is over', async () => {
            debugging = true;
            statusBar.style.backgroundColor = debuggingColor;
            await startAndReady();
            themeChange.fire();
            expect(storedStatusBarColor()).to.be.undefined;

            debugging = false;
            statusBar.style.backgroundColor = normalColor;
            contribution.onStop();

            expect(storedStatusBarColor()).to.equal(normalColor);
        });

    });

    it('does not store a record when the session ends before the application is ready', () => {
        window.location.hash = '/workspace/a';
        contribution.onStart({} as FrontendApplication);
        contribution.onStop();

        expect(window.localStorage.length).to.equal(0);
    });

});
