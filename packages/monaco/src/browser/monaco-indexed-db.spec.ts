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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
const disableJSDOM = enableJSDOM();

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }

import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { Disposable } from '@theia/core/lib/common/disposable';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { PreferenceSchemaService } from '@theia/core/lib/common/preferences/preference-schema';
import { ThemeServiceWithDB } from './monaco-indexed-db.js';

after(() => disableJSDOM());

describe('ThemeServiceWithDB', () => {

    let configuredTheme: string | undefined;
    let updates: unknown[];

    function createThemeService(): ThemeServiceWithDB {
        const container = new Container();
        const recordUpdate = async (...args: unknown[]): Promise<void> => {
            updates.push(args);
        };
        container.bind(PreferenceService).toConstantValue({
            ready: Promise.resolve(),
            isReady: true,
            onPreferencesChanged: () => Disposable.NULL,
            get: () => configuredTheme,
            set: recordUpdate,
            updateValue: recordUpdate
        } as unknown as PreferenceService);
        container.bind(PreferenceSchemaService).toConstantValue({ getSchemaProperty: () => undefined } as unknown as PreferenceSchemaService);
        container.bind(ThemeServiceWithDB).toSelf().inSingletonScope();
        return container.get(ThemeServiceWithDB);
    }

    beforeEach(() => {
        configuredTheme = undefined;
        updates = [];
    });

    it('should map the theme IDs renamed in VS Code 1.146.0 in both directions', () => {
        const themeService = createThemeService();
        expect(themeService.getRenamedThemeId('Default Dark Modern')).to.equal('Dark Modern');
        expect(themeService.getRenamedThemeId('Default Light Modern')).to.equal('Light Modern');
        expect(themeService.getRenamedThemeId('Default Dark+')).to.equal('Dark+');
        expect(themeService.getRenamedThemeId('Default Light+')).to.equal('Light+');
        expect(themeService.getRenamedThemeId('Dark Modern')).to.equal('Default Dark Modern');
        expect(themeService.getRenamedThemeId('Visual Studio Dark')).to.be.undefined;
    });

    it('should apply the theme with the new ID while the old ID is configured', () => {
        configuredTheme = 'Default Dark Modern';
        const themeService = createThemeService();
        themeService.register({ id: 'Dark Modern', label: 'Dark Modern', type: 'dark' });
        expect(themeService.getCurrentTheme().id).to.equal('Dark Modern');
    });

    it('should apply the theme with the old ID while only the old ID is registered', () => {
        configuredTheme = 'Default Dark Modern';
        const themeService = createThemeService();
        themeService.register({ id: 'Default Dark Modern', label: 'Dark Modern', type: 'dark' });
        expect(themeService.getCurrentTheme().id).to.equal('Default Dark Modern');
    });

    it('should apply the theme with the old ID while the new ID is configured and only the old ID is registered', () => {
        configuredTheme = 'Dark Modern';
        const themeService = createThemeService();
        themeService.register({ id: 'Default Dark Modern', label: 'Dark Modern', type: 'dark' });
        expect(themeService.getCurrentTheme().id).to.equal('Default Dark Modern');
    });

    it('should prefer the theme with the configured ID if both IDs are registered', () => {
        configuredTheme = 'Default Dark Modern';
        const themeService = createThemeService();
        themeService.register(
            { id: 'Dark Modern', label: 'Dark Modern', type: 'dark' },
            { id: 'Default Dark Modern', label: 'Dark Modern (cached)', type: 'dark' }
        );
        expect(themeService.getCurrentTheme().id).to.equal('Default Dark Modern');
    });

    it('should find a theme by its renamed ID', () => {
        const themeService = createThemeService();
        themeService.register({ id: 'Light+', label: 'Light+', type: 'light' });
        expect(themeService.getTheme('Default Light+').id).to.equal('Light+');
    });

    it('should not change the settings for a renamed theme ID', async () => {
        configuredTheme = 'Default Dark Modern';
        const themeService = createThemeService();
        themeService.register({ id: 'Dark Modern', label: 'Dark Modern', type: 'dark' });
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(updates).to.deep.equal([]);
    });
});
