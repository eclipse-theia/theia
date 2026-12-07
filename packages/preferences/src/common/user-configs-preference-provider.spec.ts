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
import { Container } from '@theia/core/shared/inversify';
import URI from '@theia/core/lib/common/uri';
import { Emitter } from '@theia/core/lib/common/event';
import { ILogger } from '@theia/core/lib/common/logger';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { PreferenceConfiguration, bindPreferenceConfigurations } from '@theia/core/lib/common/preferences/preference-configurations';
import { PreferenceResolveResult } from '@theia/core/lib/common/preferences/preference-provider';
import { UserConfigsPreferenceProvider, UserStorageLocationProvider } from './user-configs-preference-provider.js';
import { UserPreferenceProvider, UserPreferenceProviderFactory } from './user-preference-provider.js';

describe('UserConfigsPreferenceProvider', () => {

    const userStorageUri = new URI('user-storage:/user');

    /**
     * Creates a stand-in for the provider of one file in the user storage, holding fixed preferences.
     */
    function createSectionProvider(uri: URI, preferences: { [key: string]: unknown }): UserPreferenceProvider {
        const provider: Partial<UserPreferenceProvider> = {
            ready: Promise.resolve(),
            onDidPreferencesChanged: new Emitter<never>().event,
            dispose: () => { },
            getConfigUri: () => uri,
            getPreferences: () => preferences,
            resolve: <T>(preferenceName: string): PreferenceResolveResult<T> => {
                const value = preferences[preferenceName] as T | undefined;
                return value === undefined ? {} : { configUri: uri, value };
            }
        };
        return provider as UserPreferenceProvider;
    }

    async function createProvider(files: { [section: string]: { [key: string]: unknown } }): Promise<UserConfigsPreferenceProvider> {
        const container = new Container();
        bindPreferenceConfigurations(container.bind.bind(container));
        container.bind(PreferenceConfiguration).toConstantValue({ name: 'launch' });
        container.bind(PreferenceConfiguration).toConstantValue({ name: 'tasks' });
        container.bind(ILogger).to(MockLogger).inSingletonScope();
        container.bind(UserStorageLocationProvider).toConstantValue(async () => userStorageUri);
        container.bind(UserPreferenceProviderFactory).toConstantValue(
            (uri: URI, section: string) => createSectionProvider(uri, files[section] ?? {})
        );
        container.bind(UserConfigsPreferenceProvider).toSelf().inSingletonScope();
        const provider = container.get(UserConfigsPreferenceProvider);
        await provider.ready;
        return provider;
    }

    const settingsLaunch = { version: '0.2.0', configurations: [{ name: 'from settings.json' }] };
    const launchJson = { version: '0.2.0', configurations: [{ name: 'from launch.json' }] };

    it('resolves launch.json over the launch section of settings.json', async () => {
        const provider = await createProvider({
            settings: { launch: settingsLaunch },
            launch: { launch: launchJson }
        });

        const result = provider.resolve('launch');

        expect(result.value).to.deep.equal(launchJson);
        expect(result.configUri?.toString()).to.equal(userStorageUri.resolve('launch.json').toString());
    });

    it('returns launch.json over the launch section of settings.json in all preferences', async () => {
        const provider = await createProvider({
            settings: { launch: settingsLaunch },
            launch: { launch: launchJson }
        });

        expect(provider.getPreferences().launch).to.deep.equal(launchJson);
    });

    it('resolves the launch section of settings.json when there is no launch.json', async () => {
        const provider = await createProvider({
            settings: { launch: settingsLaunch }
        });

        const result = provider.resolve('launch');

        expect(result.value).to.deep.equal(settingsLaunch);
        expect(result.configUri?.toString()).to.equal(userStorageUri.resolve('settings.json').toString());
    });
});
