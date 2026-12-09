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
import { PreferenceScope } from '@theia/core/lib/common/preferences/preference-scope';
import { PreferenceSchemaService } from '@theia/core/lib/common/preferences/preference-schema';
import { ThemeServiceWithDB } from './monaco-indexed-db.js';

after(() => disableJSDOM());

describe('ThemeServiceWithDB', () => {

    let configuredTheme: string | undefined;
    let userTheme: string | undefined;
    let workspaceTheme: string | undefined;
    let updates: [string, unknown, PreferenceScope | undefined][];

    function createThemeService(): ThemeServiceWithDB {
        const container = new Container();
        container.bind(PreferenceService).toConstantValue({
            ready: Promise.resolve(),
            isReady: true,
            onPreferencesChanged: () => Disposable.NULL,
            get: () => configuredTheme,
            inspect: () => ({ globalValue: userTheme, workspaceValue: workspaceTheme }),
            set: async (name: string, value: unknown, scope?: PreferenceScope) => {
                updates.push([name, value, scope]);
            }
        } as unknown as PreferenceService);
        container.bind(PreferenceSchemaService).toConstantValue({ getSchemaProperty: () => undefined } as unknown as PreferenceSchemaService);
        container.bind(ThemeServiceWithDB).toSelf().inSingletonScope();
        return container.get(ThemeServiceWithDB);
    }

    beforeEach(() => {
        configuredTheme = undefined;
        userTheme = undefined;
        workspaceTheme = undefined;
        updates = [];
    });

    it('should map the theme IDs renamed in VS Code 1.146.0 to their new IDs', () => {
        const themeService = createThemeService();
        expect(themeService.migrateThemeId('Default Dark Modern')).to.equal('Dark Modern');
        expect(themeService.migrateThemeId('Default Light Modern')).to.equal('Light Modern');
        expect(themeService.migrateThemeId('Default Dark+')).to.equal('Dark+');
        expect(themeService.migrateThemeId('Default Light+')).to.equal('Light+');
        expect(themeService.migrateThemeId('Visual Studio Dark')).to.equal('Visual Studio Dark');
    });

    it('should replace a renamed theme ID in the user and workspace settings', async () => {
        userTheme = 'Default Dark Modern';
        workspaceTheme = 'Default Light+';
        createThemeService();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(updates).to.deep.equal([
            ['workbench.colorTheme', 'Dark Modern', PreferenceScope.User],
            ['workbench.colorTheme', 'Light+', PreferenceScope.Workspace]
        ]);
    });

    it('should not change the settings if no renamed theme ID is configured', async () => {
        userTheme = 'Dark Modern';
        workspaceTheme = 'Monokai';
        createThemeService();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(updates).to.deep.equal([]);
    });

    it('should apply the theme with the new ID while a renamed ID is configured', () => {
        configuredTheme = 'Default Dark Modern';
        const themeService = createThemeService();
        themeService.register({ id: 'Dark Modern', label: 'Dark Modern', type: 'dark' });
        expect(themeService.getCurrentTheme().id).to.equal('Dark Modern');
    });
});
