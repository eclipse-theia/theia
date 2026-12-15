// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH and others.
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

import { inject, injectable } from '@theia/core/shared/inversify';
import * as jsoncparser from 'jsonc-parser';
import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { ConfigurableInMemoryResources, ConfigurableMutableReferenceResource } from '@theia/core/lib/common/configurable-in-memory-resources';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { isObject } from '@theia/core/lib/common/types';
import {
    OVERRIDE_PROPERTY_PATTERN, PreferenceLanguageOverrideService, PreferenceScope, PreferenceService, PreferenceUtils, SESSION_PREFERENCES_URI,
    SessionPreferenceProvider
} from '@theia/core/lib/common/preferences';
import { JSONObject, JSONValue } from '@theia/core/shared/@lumino/coreutils';

/**
 * A value of the Session scope, keyed by preference name and language override.
 */
interface SessionPreferenceEntry {
    preferenceName: string;
    overrideIdentifier?: string;
    value: JSONValue;
}

/**
 * The document at {@link SESSION_PREFERENCES_URI}, which shows the values of the Session scope as a settings file.
 * Like a settings file, saving it always keeps the text, and its values take effect when it is a valid JSON object.
 */
@injectable()
export class SessionPreferencesDocument implements FrontendApplicationContribution {

    @inject(SessionPreferenceProvider)
    protected readonly sessionPreferenceProvider: SessionPreferenceProvider;

    @inject(PreferenceService)
    protected readonly preferenceService: PreferenceService;

    @inject(ConfigurableInMemoryResources)
    protected readonly inMemoryResources: ConfigurableInMemoryResources;

    @inject(PreferenceLanguageOverrideService)
    protected readonly languageOverrideService: PreferenceLanguageOverrideService;

    protected resource: ConfigurableMutableReferenceResource | undefined;
    protected contents = '';
    protected readonly toDispose = new DisposableCollection();

    onStart(): void {
        this.toDispose.push(this.sessionPreferenceProvider.onDidPreferencesChanged(() => this.update()));
        this.update();
    }

    onStop(): void {
        this.toDispose.dispose();
        this.resource?.dispose();
    }

    protected update(): void {
        const preferences = this.sessionPreferenceProvider.getPreferences();
        if (!this.resource) {
            this.contents = this.toContents(preferences);
            this.resource = this.inMemoryResources.add(SESSION_PREFERENCES_URI, {
                contents: this.contents,
                onSave: contents => this.save(contents)
            });
        } else if (!this.describesPreferences(this.contents, preferences)) {
            // Only replaced when the values differ, so that saving doesn't reformat the document.
            this.contents = this.toContents(preferences);
            this.resource.update({ contents: this.contents });
        }
    }

    protected async save(contents: string): Promise<void> {
        this.contents = contents;
        const entries = this.parse(contents);
        if (!entries) {
            // The editor shows what's wrong, and the values stay as they are until the document is valid.
            return;
        }
        const current = this.toEntries(this.sessionPreferenceProvider.getPreferences());
        const key = (entry: SessionPreferenceEntry) => `${entry.overrideIdentifier ?? ''}\n${entry.preferenceName}`;
        const wanted = new Map(entries.map(entry => [key(entry), entry]));
        for (const entry of current) {
            if (!wanted.has(key(entry))) {
                await this.preferenceService.set(entry.preferenceName, undefined, PreferenceScope.Session, undefined, entry.overrideIdentifier);
            }
        }
        const currentValues = new Map(current.map(entry => [key(entry), entry.value]));
        for (const entry of entries) {
            if (!PreferenceUtils.deepEqual(currentValues.get(key(entry)), entry.value)) {
                await this.preferenceService.set(entry.preferenceName, entry.value, PreferenceScope.Session, undefined, entry.overrideIdentifier);
            }
        }
    }

    protected describesPreferences(contents: string, preferences: JSONObject): boolean {
        const entries = this.parse(contents);
        return !!entries && PreferenceUtils.deepEqual(this.toPreferences(entries), preferences);
    }

    protected toContents(preferences: JSONObject): string {
        const document: JSONObject = {};
        for (const { preferenceName, overrideIdentifier, value } of this.toEntries(preferences)) {
            if (overrideIdentifier) {
                const overrideKey = this.languageOverrideService.markLanguageOverride(overrideIdentifier);
                const overrides = (document[overrideKey] ?? {}) as JSONObject;
                overrides[preferenceName] = value;
                document[overrideKey] = overrides;
            } else {
                document[preferenceName] = value;
            }
        }
        return JSON.stringify(document, undefined, 4) + '\n';
    }

    /**
     * @param preferences the values as the provider stores them, with keys such as `[json].editor.tabSize` for language overrides.
     */
    protected toEntries(preferences: JSONObject): SessionPreferenceEntry[] {
        return Object.entries(preferences).map(([name, value]) => {
            // The marker ends at the first `].`, as language identifiers contain no `]`.
            const markerEnd = name.indexOf('].') + 1;
            const match = markerEnd > 0 ? OVERRIDE_PROPERTY_PATTERN.exec(name.substring(0, markerEnd)) : undefined;
            return match
                ? { overrideIdentifier: match[1], preferenceName: name.substring(markerEnd + 1), value: value! }
                : { preferenceName: name, value: value! };
        });
    }

    protected toPreferences(entries: SessionPreferenceEntry[]): JSONObject {
        const preferences: JSONObject = {};
        for (const { preferenceName, overrideIdentifier, value } of entries) {
            preferences[overrideIdentifier ? this.languageOverrideService.overridePreferenceName({ preferenceName, overrideIdentifier }) : preferenceName] = value;
        }
        return preferences;
    }

    /**
     * @returns the values of the document, or `undefined` if it isn't a valid JSON object.
     */
    protected parse(contents: string): SessionPreferenceEntry[] | undefined {
        const errors: jsoncparser.ParseError[] = [];
        const document = jsoncparser.parse(contents, errors, { allowTrailingComma: true });
        if (errors.length > 0 || !isObject(document)) {
            return undefined;
        }
        const entries: SessionPreferenceEntry[] = [];
        for (const [name, value] of Object.entries(document as JSONObject)) {
            if (PreferenceLanguageOverrideService.testOverrideValue(name, value)) {
                const overrideIdentifier = OVERRIDE_PROPERTY_PATTERN.exec(name)![1];
                for (const [preferenceName, overrideValue] of Object.entries(value)) {
                    entries.push({ preferenceName, overrideIdentifier, value: overrideValue });
                }
            } else if (value !== undefined) {
                entries.push({ preferenceName: name, value: value as JSONValue });
            }
        }
        return entries;
    }
}
