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
import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { Disposable } from '@theia/core/lib/common/disposable';
import { ILogger } from '@theia/core/lib/common/logger';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { PreferenceSchemaService } from '@theia/core/lib/common/preferences/preference-schema';
import type { MonacoThemeState, ThemeServiceWithDB } from './monaco-indexed-db.js';
import type { MonacoThemingService } from './monaco-theming-service.js';

describe('MonacoThemingService', () => {

    // Load the theming modules only once this suite runs, see monaco-outline-decorator.spec.
    let indexedDb: typeof import('./monaco-indexed-db.js');
    let theming: typeof import('./monaco-theming-service.js');
    let registry: typeof import('./textmate/monaco-theme-registry.js');
    let fileService: typeof import('@theia/filesystem/lib/browser/file-service');
    let disableJSDOM: () => void;

    before(async () => {
        disableJSDOM = enableJSDOM();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (!(global as any).DragEvent) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (global as any).DragEvent = class DragEvent extends (global as any).Event { };
        }
        const { FrontendApplicationConfigProvider } = await import('@theia/core/lib/browser/frontend-application-config-provider');
        try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }
        indexedDb = await import('./monaco-indexed-db.js');
        theming = await import('./monaco-theming-service.js');
        registry = await import('./textmate/monaco-theme-registry.js');
        fileService = await import('@theia/filesystem/lib/browser/file-service');
    });
    after(() => disableJSDOM());

    let configuredTheme: string | undefined;
    let themeService: ThemeServiceWithDB;
    let themingService: MonacoThemingService;

    beforeEach(() => {
        configuredTheme = undefined;
        const container = new Container();
        container.bind(PreferenceService).toConstantValue({
            ready: Promise.resolve(),
            isReady: true,
            onPreferencesChanged: () => Disposable.NULL,
            get: () => configuredTheme
        } as unknown as PreferenceService);
        container.bind(PreferenceSchemaService).toConstantValue({ getSchemaProperty: () => undefined } as unknown as PreferenceSchemaService);
        container.bind(ILogger).toConstantValue({ error: () => { } } as unknown as ILogger);
        container.bind(registry.MonacoThemeRegistry).toConstantValue({
            register: () => ({ name: 'theme' }),
            setTheme: () => { }
        } as unknown as InstanceType<typeof registry.MonacoThemeRegistry>);
        container.bind(fileService.FileService).toConstantValue({} as InstanceType<typeof fileService.FileService>);
        container.bind(indexedDb.ThemeServiceWithDB).toSelf().inSingletonScope();
        container.bind(theming.MonacoThemingService).toSelf().inSingletonScope();
        themeService = container.get(indexedDb.ThemeServiceWithDB);
        themingService = container.get(theming.MonacoThemingService);
    });

    function restoreTheme(id: string): void {
        const state: MonacoThemeState = { id, label: 'Dark Modern', uiTheme: 'vs-dark', data: { name: 'theme' } as MonacoThemeState['data'] };
        themingService['restoreTheme'](state);
    }

    function registerTheme(id: string): Disposable {
        return themingService.registerParsedTheme({ id, label: 'Dark Modern', uiTheme: 'vs-dark', json: {} });
    }

    function registeredIds(): string[] {
        return themeService.getThemes().map(theme => theme.id);
    }

    it('should replace a theme restored under the old ID once the theme with the new ID is registered', () => {
        configuredTheme = 'Default Dark Modern';
        restoreTheme('Default Dark Modern');
        expect(themeService.getCurrentTheme().id).to.equal('Default Dark Modern');

        registerTheme('Dark Modern');
        expect(registeredIds()).to.include('Dark Modern').and.not.include('Default Dark Modern');
        expect(themeService.getCurrentTheme().id).to.equal('Dark Modern');
    });

    it('should keep a theme restored under the old ID while the plugin registers the old ID', () => {
        configuredTheme = 'Default Dark Modern';
        restoreTheme('Default Dark Modern');
        registerTheme('Default Dark Modern');
        expect(registeredIds()).to.include('Default Dark Modern').and.not.include('Dark Modern');
        expect(themeService.getCurrentTheme().id).to.equal('Default Dark Modern');
    });

    it('should not restore a theme under the old ID if the theme with the new ID is already registered', () => {
        registerTheme('Dark Modern');
        restoreTheme('Default Dark Modern');
        expect(registeredIds()).to.include('Dark Modern').and.not.include('Default Dark Modern');
    });

    it('should remove the theme loaded from the DB under the old ID if the theme with the new ID is registered before it is restored', () => {
        const retrievedTheme = { id: 'Default Dark Modern', label: 'Dark Modern', type: 'dark', editorTheme: 'theme' } as const;
        themeService['themes'][retrievedTheme.id] = retrievedTheme;
        themeService['retrievedTheme'] = retrievedTheme;
        themeService.setCurrentTheme(retrievedTheme.id, false);

        registerTheme('Dark Modern');
        restoreTheme('Default Dark Modern');
        expect(registeredIds()).to.include('Dark Modern').and.not.include('Default Dark Modern');
        expect(themeService.getCurrentTheme().id).to.equal('Dark Modern');
    });

    it('should keep a plugin theme registered under the ID of a restored theme when the theme with the other ID is registered', () => {
        restoreTheme('Default Dark Modern');
        registerTheme('Default Dark Modern');
        registerTheme('Dark Modern');
        expect(registeredIds()).to.include('Default Dark Modern').and.include('Dark Modern');
    });
});
