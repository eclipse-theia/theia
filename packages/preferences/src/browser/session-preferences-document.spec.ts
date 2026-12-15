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

import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { ConfigurableInMemoryResources } from '@theia/core/lib/common/configurable-in-memory-resources';
import {
    PreferenceLanguageOverrideService, PreferenceSchemaService, PreferenceScope, PreferenceService, SESSION_PREFERENCES_URI, SessionPreferenceProvider
} from '@theia/core/lib/common/preferences';
import { JSONValue } from '@theia/core/shared/@lumino/coreutils';
import { ILogger } from '@theia/core/lib/common/logger';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { SessionPreferencesDocument } from './session-preferences-document.js';

describe('SessionPreferencesDocument', () => {

    let provider: SessionPreferenceProvider;
    let resources: ConfigurableInMemoryResources;
    let document: SessionPreferencesDocument;

    beforeEach(() => {
        const container = new Container();
        container.bind(ILogger).to(MockLogger).inSingletonScope();
        container.bind(SessionPreferenceProvider).toSelf().inSingletonScope();
        container.bind(ConfigurableInMemoryResources).toSelf().inSingletonScope();
        container.bind(PreferenceSchemaService).toConstantValue({} as PreferenceSchemaService);
        container.bind(PreferenceLanguageOverrideService).toSelf().inSingletonScope();
        container.bind(PreferenceService).toConstantValue({
            set: async (name: string, value: JSONValue, scope: PreferenceScope, _resource?: string, overrideIdentifier?: string) => {
                expect(scope).to.equal(PreferenceScope.Session);
                await provider.setPreference(name, value, undefined, overrideIdentifier);
            }
        } as unknown as PreferenceService);
        container.bind(SessionPreferencesDocument).toSelf().inSingletonScope();
        provider = container.get(SessionPreferenceProvider);
        resources = container.get(ConfigurableInMemoryResources);
        document = container.get(SessionPreferencesDocument);
    });

    afterEach(() => document.onStop());

    async function contents(): Promise<string> {
        const resource = resources.resolve(SESSION_PREFERENCES_URI);
        try {
            return await resource.readContents();
        } finally {
            resource.dispose();
        }
    }

    async function save(text: string): Promise<void> {
        const resource = resources.resolve(SESSION_PREFERENCES_URI);
        try {
            await resource.saveContents(text);
        } finally {
            resource.dispose();
        }
    }

    function waitForChange(): Promise<void> {
        return new Promise(resolve => {
            const listener = provider.onDidPreferencesChanged(() => {
                listener.dispose();
                resolve();
            });
        });
    }

    it('is an empty object while the Session scope has no values', async () => {
        document.onStart();
        expect(JSON.parse(await contents())).to.deep.equal({});
    });

    it('shows the session values, with language overrides grouped as in a settings file', async () => {
        await provider.setPreference('editor.fontSize', 20);
        await provider.setPreference('editor.tabSize', 2, undefined, 'json');
        document.onStart();

        expect(JSON.parse(await contents())).to.deep.equal({ 'editor.fontSize': 20, '[json]': { 'editor.tabSize': 2 } });
    });

    it('follows changes to the session values', async () => {
        document.onStart();
        const changed = waitForChange();
        await provider.setPreference('editor.fontSize', 20);
        await changed;

        expect(JSON.parse(await contents())).to.deep.equal({ 'editor.fontSize': 20 });
    });

    it('writes the saved values to the Session scope, and removes the ones left out', async () => {
        await provider.setPreference('editor.fontSize', 20);
        await provider.setPreference('editor.tabSize', 8);
        document.onStart();

        await save('{ "editor.fontSize": 14, "[json]": { "editor.tabSize": 2 } }');

        expect(provider.getPreferences()).to.deep.equal({ 'editor.fontSize': 14, '[json].editor.tabSize': 2 });
    });

    it('saves a document that isn\'t a JSON object, and keeps the session values until it is one', async () => {
        await provider.setPreference('editor.fontSize', 20);
        document.onStart();

        await save('{ "editor.fontSize": ');
        expect(await contents()).to.equal('{ "editor.fontSize": ');
        expect(provider.getPreferences()).to.deep.equal({ 'editor.fontSize': 20 });

        await save('{ "editor.fontSize": 16 }');
        expect(provider.getPreferences()).to.deep.equal({ 'editor.fontSize': 16 });
    });
});
