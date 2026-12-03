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

import { expect } from 'chai';
import { Container } from 'inversify';
import { SessionPreferenceProvider, SessionPreferenceSource, SessionPreferenceValue } from './session-preference-provider.js';
import { PreferenceScope } from './preference-scope.js';
import { ILogger } from '../logger.js';
import { MockLogger } from '../test/mock-logger.js';

describe('SessionPreferenceProvider', () => {

    let provider: SessionPreferenceProvider;

    function createProvider(initialValues?: SessionPreferenceValue[]): SessionPreferenceProvider {
        const container = new Container();
        container.bind(ILogger).to(MockLogger).inSingletonScope();
        if (initialValues) {
            container.bind<SessionPreferenceSource>(SessionPreferenceSource).toConstantValue({ getInitialPreferences: async () => initialValues });
        }
        container.bind(SessionPreferenceProvider).toSelf().inSingletonScope();
        return container.get(SessionPreferenceProvider);
    }

    beforeEach(() => {
        provider = createProvider();
    });

    it('loads its initial values from the source before it is ready', async () => {
        const seeded = createProvider([
            { preferenceName: 'editor.fontSize', value: 20 },
            { preferenceName: 'editor.tabSize', value: 2, overrideIdentifier: 'json' }
        ]);
        await seeded.ready;
        expect(seeded.getPreferences()).to.deep.equal({ 'editor.fontSize': 20, '[json].editor.tabSize': 2 });
    });

    it('is ready without a source', async () => {
        await provider.ready;
        expect(provider.getPreferences()).to.deep.equal({});
    });

    it('claims only the Session scope', () => {
        expect(provider.canHandleScope(PreferenceScope.Session)).to.be.true;
        expect(provider.canHandleScope(PreferenceScope.User)).to.be.false;
        expect(provider.canHandleScope(PreferenceScope.Workspace)).to.be.false;
        expect(provider.canHandleScope(PreferenceScope.Folder)).to.be.false;
        expect(provider.canHandleScope(PreferenceScope.Default)).to.be.false;
    });

    it('starts empty', () => {
        expect(provider.getPreferences()).to.deep.equal({});
    });

    it('stores set values in memory and exposes them via get/resolve', async () => {
        const ok = await provider.setPreference('editor.fontSize', 18);
        expect(ok).to.be.true;
        expect(provider.get('editor.fontSize')).to.equal(18);
        expect(provider.resolve('editor.fontSize').value).to.equal(18);
        expect(provider.getPreferences()).to.deep.equal({ 'editor.fontSize': 18 });
    });

    it('emits a change event on set', async () => {
        let received: { name: string; newValue: unknown; oldValue: unknown; scope: PreferenceScope } | undefined;
        provider.onDidPreferencesChanged(changes => {
            received = {
                name: changes[0].preferenceName,
                newValue: changes[0].newValue,
                oldValue: changes[0].oldValue,
                scope: changes[0].scope
            };
        });
        await provider.setPreference('foo', 'bar');
        expect(received).to.deep.equal({ name: 'foo', newValue: 'bar', oldValue: undefined, scope: PreferenceScope.Session });
    });

    it('removes a value when set to undefined', async () => {
        await provider.setPreference('foo', 'bar');
        const removed = await provider.setPreference('foo', undefined as never);
        expect(removed).to.be.true;
        expect(provider.get('foo')).to.equal(undefined);
        expect(provider.getPreferences()).to.deep.equal({});
    });

    it('returns false when removing a key that was never set', async () => {
        const removed = await provider.setPreference('missing', undefined as never);
        expect(removed).to.be.false;
    });
});
