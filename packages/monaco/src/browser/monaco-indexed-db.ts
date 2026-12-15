// *****************************************************************************
// Copyright (C) 2020 TypeFox and others.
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

import * as idb from 'idb';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { ThemeService } from '@theia/core/lib/browser/theming';
import * as monaco from '@theia/monaco-editor-core';
import { injectable } from '@theia/core/shared/inversify';
import type { ThemeMix } from './textmate/monaco-theme-types.js';
import { Theme } from '@theia/core/lib/common/theme';
import { Emitter, Event, isObject } from '@theia/core';

let _monacoDB: Promise<idb.IDBPDatabase> | undefined;
if ('indexedDB' in window) {
    _monacoDB = idb.openDB('theia-monaco', 1, {
        upgrade: db => {
            if (!db.objectStoreNames.contains('themes')) {
                db.createObjectStore('themes', { keyPath: 'id' });
            }
        }
    });
}

export const monacoDB = _monacoDB;

export interface MonacoThemeState {
    id: string,
    label: string,
    description?: string,
    uiTheme: monaco.editor.BuiltinTheme
    data: ThemeMix
}
export namespace MonacoThemeState {
    export function is(state: unknown): state is MonacoThemeState {
        return isObject(state) && 'id' in state && 'label' in state && 'uiTheme' in state && 'data' in state;
    }
}

export async function getThemes(): Promise<MonacoThemeState[]> {
    if (!monacoDB) {
        return [];
    }
    const db = await monacoDB;
    const result = await db.transaction('themes', 'readonly').objectStore('themes').getAll();
    return result.filter(MonacoThemeState.is);
}

export function putTheme(state: MonacoThemeState): Disposable {
    const toDispose = new DisposableCollection(Disposable.create(() => { /* mark as not disposed */ }));
    doPutTheme(state, toDispose);
    return toDispose;
}
async function doPutTheme(state: MonacoThemeState, toDispose: DisposableCollection): Promise<void> {
    if (!monacoDB) {
        return;
    }
    const db = await monacoDB;
    if (toDispose.disposed) {
        return;
    }
    const id = state.id;
    await db.transaction('themes', 'readwrite').objectStore('themes').put(state);
    if (toDispose.disposed) {
        await deleteTheme(id);
        return;
    }
    toDispose.push(Disposable.create(() => deleteTheme(id)));
}

export async function deleteTheme(id: string): Promise<void> {
    if (!monacoDB) {
        return;
    }
    const db = await monacoDB;
    await db.transaction('themes', 'readwrite').objectStore('themes').delete(id);
}

export function stateToTheme(state: MonacoThemeState): Theme {
    const { id, label, description, uiTheme, data } = state;
    const type = uiTheme === 'vs' ? 'light' : uiTheme === 'vs-dark' ? 'dark' : uiTheme === 'hc-light' ? 'hcLight' : 'hc';
    return {
        type,
        id,
        label,
        description,
        editorTheme: data.name!
    };
}

@injectable()
export class ThemeServiceWithDB extends ThemeService {
    /**
     * IDs of the VS Code built-in themes that were renamed in VS Code 1.146.0, mapped to their new IDs.
     * Such a theme is found by its old and by its new ID, so that settings with an old ID keep working
     * and applications can still ship built-in themes older than VS Code 1.146.0.
     */
    static readonly RENAMED_THEME_IDS: ReadonlyMap<string, string> = new Map([
        ['Default Dark Modern', 'Dark Modern'],
        ['Default Light Modern', 'Light Modern'],
        ['Default Dark+', 'Dark+'],
        ['Default Light+', 'Light+']
    ]);

    /** The theme loaded from the DB at startup because no theme with its ID was registered yet */
    protected retrievedTheme: Theme | undefined;

    protected onDidRetrieveThemeEmitter = new Emitter<MonacoThemeState>();
    get onDidRetrieveTheme(): Event<MonacoThemeState> {
        return this.onDidRetrieveThemeEmitter.event;
    }

    /**
     * @returns the other ID of a theme that was renamed in VS Code 1.146.0, i.e. the new ID for the old one and the other way around
     */
    getRenamedThemeId(themeId: string): string | undefined {
        for (const [oldId, newId] of ThemeServiceWithDB.RENAMED_THEME_IDS) {
            if (themeId === oldId) {
                return newId;
            }
            if (themeId === newId) {
                return oldId;
            }
        }
        return undefined;
    }

    protected override tryGetTheme(themeId: string): Theme | undefined {
        const renamedId = this.getRenamedThemeId(themeId);
        return this.themes[themeId] ?? (renamedId !== undefined ? this.themes[renamedId] : undefined);
    }

    override loadUserTheme(): void {
        this.loadUserThemeWithDB();
    }

    protected async loadUserThemeWithDB(): Promise<void> {
        const themeId = window.localStorage.getItem(ThemeService.STORAGE_KEY) ?? this.defaultTheme.id;
        const renamedId = this.getRenamedThemeId(themeId);
        const theme = this.tryGetTheme(themeId) ?? await getThemes().then(themes => {
            const matchingTheme = themes.find(candidate => candidate.id === themeId) ?? themes.find(candidate => candidate.id === renamedId);
            if (matchingTheme) {
                this.onDidRetrieveThemeEmitter.fire(matchingTheme);
                return stateToTheme(matchingTheme);
            }
        }) ?? this.getTheme(themeId);
        // In case the theme comes from the DB.
        if (!this.themes[theme.id]) {
            this.themes[theme.id] = theme;
            this.retrievedTheme = theme;
        }
        this.setCurrentTheme(theme.id, false);
        this.deferredInitializer.resolve();
    }

    /**
     * Removes the theme that was loaded from the DB at startup, if it has the given ID and no theme was registered under that ID since.
     * If it is the current theme, the theme found for the ID then, e.g. under the other ID of a renamed theme, becomes the current theme.
     */
    removeRetrievedTheme(themeId: string): void {
        const theme = this.retrievedTheme;
        if (!theme || theme.id !== themeId || this.themes[themeId] !== theme) {
            return;
        }
        this.retrievedTheme = undefined;
        delete this.themes[themeId];
        if (this.getCurrentTheme() === theme) {
            this.setCurrentTheme(this.getTheme(themeId).id, false);
        }
        this.updateColorThemePreference();
    }
}
