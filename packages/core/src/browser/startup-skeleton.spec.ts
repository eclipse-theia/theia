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
import { Disposable } from '../common/disposable.js';
import { Deferred } from '../common/promise-util.js';
import { enableJSDOM } from './test/jsdom.js';
import type { FrontendApplication } from './frontend-application.js';
import type * as StartupSkeletonModule from './startup-skeleton.js';

describe('StartupSkeletonContribution', () => {

    let disableJSDOM: () => void;
    let skeleton: typeof StartupSkeletonModule;
    let ready: Deferred<void>;
    let contribution: StartupSkeletonModule.StartupSkeletonContribution;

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
        contribution = new skeleton.StartupSkeletonContribution();
        Object.assign(contribution, {
            shell: { isAttached: true, isVisible: true },
            themeService: { onDidColorThemeChange: () => Disposable.NULL },
            stateService: { reachedState: () => ready.promise },
            storageKeyProvider: new skeleton.StartupSkeletonStorageKeyProviderImpl()
        });
    });

    async function startAndReady(): Promise<void> {
        contribution.onStart({} as FrontendApplication);
        ready.resolve();
        await ready.promise;
    }

    it('stores the record under the key of the workspace that the window opened', async () => {
        window.location.hash = '/workspace/a';
        await startAndReady();
        expect(window.localStorage.getItem('theia.startupSkeleton:#/workspace/a')).to.be.a('string');
        expect(window.localStorage.getItem('theia.startupSkeleton')).to.be.a('string');
    });

    it('stores the record at the end of the session under the key of the workspace that the window opened', async () => {
        window.location.hash = '/workspace/a';
        await startAndReady();
        window.localStorage.clear();

        // opening another workspace in the same window sets the hash before it reloads
        window.location.hash = '/workspace/b';
        contribution.onStop();

        expect(window.localStorage.getItem('theia.startupSkeleton:#/workspace/a')).to.be.a('string');
        expect(window.localStorage.getItem('theia.startupSkeleton:#/workspace/b')).to.be.null;
    });

    it('stores the record under the key that its provider gives at the time', async () => {
        let key = 'theia.startupSkeleton:#/workspace/a';
        Object.assign(contribution, { storageKeyProvider: { getStorageKey: () => key } });
        await startAndReady();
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

        const workspaceKeys = Object.keys(window.localStorage).filter(key => key.startsWith('theia.startupSkeleton:'));
        expect(workspaceKeys).to.have.lengthOf(10);
        expect(workspaceKeys).to.include('theia.startupSkeleton:#/workspace/a');
        expect(workspaceKeys).not.to.include('theia.startupSkeleton:#/old/1');
        expect(workspaceKeys).not.to.include('theia.startupSkeleton:#/not/a/record');
        expect(window.localStorage.getItem('theia.startupSkeleton')).to.be.a('string');
        expect(window.localStorage.getItem('theia:other')).to.equal('kept');
    });

    describe('with a maximized area', () => {

        let bottomPanel: HTMLElement;
        let mainPanel: HTMLElement;

        function addPanel(id: string, height: () => number): HTMLElement {
            const panel = document.createElement('div');
            panel.id = id;
            panel.getBoundingClientRect = () => ({ width: 1000, height: height() }) as DOMRect;
            document.body.appendChild(panel);
            return panel;
        }

        function storedBottom(): number | undefined {
            return JSON.parse(window.localStorage.getItem('theia.startupSkeleton')!).layout.bottom;
        }

        let bottomHeight: number;

        beforeEach(() => {
            bottomHeight = 300;
            mainPanel = addPanel('theia-main-content-panel', () => 400);
            bottomPanel = addPanel('theia-bottom-content-panel', () => bottomHeight);
        });

        afterEach(() => {
            mainPanel.remove();
            bottomPanel.remove();
        });

        it('keeps the last height of the bottom panel while the panel is maximized', async () => {
            await startAndReady();
            expect(storedBottom()).to.equal(300);

            // the panel fills the overlay below the title bar
            bottomPanel.classList.add('theia-maximized');
            bottomHeight = 730;
            contribution.onStop();

            expect(storedBottom()).to.equal(300);
        });

        it('keeps the last height of the bottom panel while the main area is maximized', async () => {
            await startAndReady();

            // the panel is left alone in its split panel and fills it
            mainPanel.classList.add('theia-maximized');
            bottomHeight = 700;
            contribution.onStop();

            expect(storedBottom()).to.equal(300);
        });

        it('stores a bottom panel that is collapsed while the main area is maximized', async () => {
            await startAndReady();

            mainPanel.classList.add('theia-maximized');
            bottomHeight = 0;
            contribution.onStop();

            expect(storedBottom()).to.equal(0);
        });

        it('stores no height of the bottom panel that it never measured without a maximized area', async () => {
            bottomPanel.classList.add('theia-maximized');
            bottomHeight = 730;
            await startAndReady();

            expect(storedBottom()).to.be.undefined;
        });

        it('stores the height of the bottom panel again once no area is maximized', async () => {
            bottomPanel.classList.add('theia-maximized');
            await startAndReady();

            bottomPanel.classList.remove('theia-maximized');
            bottomHeight = 250;
            contribution.onStop();

            expect(storedBottom()).to.equal(250);
        });

    });

    it('does not store a record when the session ends before the application is ready', () => {
        window.location.hash = '/workspace/a';
        contribution.onStart({} as FrontendApplication);
        contribution.onStop();

        expect(window.localStorage.length).to.equal(0);
    });

});
