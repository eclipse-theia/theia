// *****************************************************************************
// Copyright (C) 2018 Ericsson and others.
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

import '../../src/browser/style/index.css';
import { ContainerModule, interfaces } from '@theia/core/shared/inversify';
import { bindViewContribution, FrontendApplicationContribution, noopWidgetStatusBarContribution, OpenHandler, WidgetStatusBarContribution } from '@theia/core/lib/browser';
import { TabBarToolbarContribution } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { PreferenceTreeGenerator } from './util/preference-tree-generator.js';
import { bindPreferenceProviders } from './preference-bindings.js';
import { bindPreferencesWidgets } from './views/preference-widget-bindings.js';
import { PreferencesContribution } from './preferences-contribution.js';
import { PreferenceScopeCommandManager } from './util/preference-scope-command-manager.js';
import { JsonSchemaContribution } from '@theia/core/lib/browser/json-schema-store';
import { PreferencesJsonSchemaContribution } from './preferences-json-schema-contribution.js';
import { PreferenceTransaction, PreferenceTransactionFactory, preferenceTransactionFactoryCreator } from './preference-transaction-manager.js';
import { PreferenceOpenHandler } from './preference-open-handler.js';
import { CliPreferences, CliPreferencesPath } from '../common/cli-preferences.js';
import { ServiceConnectionProvider } from '@theia/core/lib/browser/messaging/service-connection-provider';
import { PreferenceFrontendContribution } from './preference-frontend-contribution.js';
import { CliPreferencesResolver } from './cli-preferences-resolver.js';
import { SessionPreferenceSource } from '@theia/core/lib/common/preferences/session-preference-provider';
import { SessionPreferencesDocument } from './session-preferences-document.js';
import { RemoteCliArgsContribution } from '@theia/core/lib/common/remote-cli-args-contribution';
import { SessionPreferenceRemoteCliContribution } from './session-preference-remote-cli-contribution.js';
import { SessionPreferenceStatusBarContribution } from './session-preference-status-bar-contribution.js';
import { PreferenceLayoutProvider } from './util/preference-layout.js';
import { PreferencesWidget } from './views/preference-widget.js';
import { PreferenceStorageFactory } from '../common/abstract-resource-preference-provider.js';
import { FrontendPreferenceStorage } from './frontend-preference-storage.js';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { PreferenceScope, URI } from '@theia/core';
import { WorkspaceRestrictionContribution } from '@theia/workspace/lib/browser/workspace-trust-service';
import { RestrictedPreferencesContribution } from './restricted-preferences-contribution.js';

export function bindPreferences(bind: interfaces.Bind, unbind: interfaces.Unbind): void {
    bindPreferenceProviders(bind, unbind);
    bindPreferencesWidgets(bind);

    bind(PreferenceTreeGenerator).toSelf().inSingletonScope();
    bind(PreferenceLayoutProvider).toSelf().inSingletonScope();

    bindViewContribution(bind, PreferencesContribution);

    bind(PreferenceOpenHandler).toSelf().inSingletonScope();
    bind(OpenHandler).toService(PreferenceOpenHandler);

    bind(PreferenceScopeCommandManager).toSelf().inSingletonScope();
    bind(TabBarToolbarContribution).toService(PreferencesContribution);

    bind(PreferencesJsonSchemaContribution).toSelf().inSingletonScope();
    bind(JsonSchemaContribution).toService(PreferencesJsonSchemaContribution);

    bind(PreferenceTransaction).toSelf();
    bind(PreferenceTransactionFactory).toFactory(preferenceTransactionFactoryCreator);
    bind(PreferenceStorageFactory).toFactory(({ container }) => (uri: URI, scope: PreferenceScope) => new FrontendPreferenceStorage(
        container.get(PreferenceTransactionFactory),
        container.get(FileService),
        uri,
        scope
    ));

    bind(CliPreferences).toDynamicValue(ctx => ServiceConnectionProvider.createProxy<CliPreferences>(ctx.container, CliPreferencesPath)).inSingletonScope();
    bind(CliPreferencesResolver).toSelf().inSingletonScope();
    bind(SessionPreferenceSource).toService(CliPreferencesResolver);
    bind(PreferenceFrontendContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(PreferenceFrontendContribution);
    bind(SessionPreferencesDocument).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(SessionPreferencesDocument);
    bind(SessionPreferenceRemoteCliContribution).toSelf().inSingletonScope();
    bind(RemoteCliArgsContribution).toService(SessionPreferenceRemoteCliContribution);
    bind(SessionPreferenceStatusBarContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(SessionPreferenceStatusBarContribution);

    bind(RestrictedPreferencesContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(RestrictedPreferencesContribution);
    bind(WorkspaceRestrictionContribution).toService(RestrictedPreferencesContribution);

    bind(WidgetStatusBarContribution).toConstantValue(noopWidgetStatusBarContribution(PreferencesWidget));
}

export default new ContainerModule((bind, unbind, isBound, rebind) => {
    bindPreferences(bind, unbind);
});
