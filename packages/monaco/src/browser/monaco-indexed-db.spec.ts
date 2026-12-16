// *****************************************************************************
// Copyright (C) 2026 Safi Seid-Ahmad, K2view and others.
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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();

import { expect } from 'chai';
import { BuiltinThemeProvider, ThemeService } from '@theia/core/lib/browser/theming';
import {
    DEFAULT_BACKGROUND_COLOR_STORAGE_KEY, FrontendApplicationConfigProvider
} from '@theia/core/lib/browser/frontend-application-config-provider';
import { ThemeServiceWithDB } from './monaco-indexed-db.js';

disableJSDOM();

describe('ThemeServiceWithDB', () => {

    before(() => {
        disableJSDOM = enableJSDOM();
        FrontendApplicationConfigProvider.set({ defaultTheme: 'light' });
    });

    after(() => disableJSDOM());

    beforeEach(() => window.localStorage.clear());

    function createService(): { service: ThemeServiceWithDB, themeChanges: string[] } {
        const service = new ThemeServiceWithDB();
        // What `init` registers, without the preferences these tests do not need.
        for (const theme of BuiltinThemeProvider.themes) {
            service['themes'][theme.id] = theme;
        }
        const themeChanges: string[] = [];
        service.onDidColorThemeChange(event => themeChanges.push(event.newTheme.id));
        return { service, themeChanges };
    }

    function storeLastSession(themeId: string, background?: string): void {
        window.localStorage.setItem(ThemeService.STORAGE_KEY, themeId);
        if (background) {
            window.localStorage.setItem(DEFAULT_BACKGROUND_COLOR_STORAGE_KEY, background);
        }
    }

    describe('while a stored theme is read from the database', () => {

        it('shows the built-in light theme for a light background', () => {
            storeLastSession('Default Light Modern', '#FFFFFF');
            const { service } = createService();
            service.loadUserTheme();
            expect(service.getCurrentTheme().id).to.equal(BuiltinThemeProvider.lightTheme.id);
        });

        it('shows the built-in dark theme for a dark background', () => {
            storeLastSession('Default Dark Modern', '#1F1F1F');
            const { service } = createService();
            service.loadUserTheme();
            expect(service.getCurrentTheme().id).to.equal(BuiltinThemeProvider.darkTheme.id);
        });

        it('reads an rgb() background', () => {
            storeLastSession('Default Light Modern', 'rgb(243, 243, 243)');
            const { service } = createService();
            service.loadUserTheme();
            expect(service.getCurrentTheme().id).to.equal(BuiltinThemeProvider.lightTheme.id);
        });

        it('shows the default theme without a stored background', () => {
            storeLastSession('Default Light Modern');
            const { service } = createService();
            service.loadUserTheme();
            expect(service.getCurrentTheme().id).to.equal('light');
        });

        it('shows the default theme for a background it cannot parse, and still loads', async () => {
            // Monaco's parser throws on these, instead of returning `undefined`.
            for (const background of ['rgba(0, 0, 0, .5)', 'rgb(30 30 30)']) {
                window.localStorage.clear();
                storeLastSession('Default Dark Modern', background);
                const { service } = createService();
                service.loadUserTheme();
                expect(service.getCurrentTheme().id).to.equal('light');
                await service.initialized;
            }
        });
    });

    it('applies a stored built-in theme directly', async () => {
        storeLastSession(BuiltinThemeProvider.darkTheme.id, '#FFFFFF');
        const { service, themeChanges } = createService();
        service.loadUserTheme();
        await service.initialized;
        expect(themeChanges).to.deep.equal([BuiltinThemeProvider.darkTheme.id]);
    });
});
