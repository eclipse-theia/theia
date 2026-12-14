// *****************************************************************************
// Copyright (C) 2023 TypeFox and others.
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

import { ContainerModule } from 'inversify';
import { PreloadContribution, Preloader } from './preloader.js';
import { bindRootContributionProvider } from '../../common/contribution-provider.js';
import { I18nPreloadContribution } from './i18n-preload-contribution.js';
import { OSPreloadContribution } from './os-preload-contribution.js';
import { ThemePreloadContribution } from './theme-preload-contribution.js';
import { LocalizationServer, LocalizationServerPath } from '../../common/i18n/localization-server.js';
import { ServiceConnectionProvider } from '../messaging/service-connection-provider.js';
import { OSBackendProvider, OSBackendProviderPath } from '../../common/os.js';
import { TextReplacementContribution } from './text-replacement-contribution.js';

export default new ContainerModule((bind, _unbind, isBound) => {
    bind(Preloader).toSelf().inSingletonScope();
    bindRootContributionProvider(bind, PreloadContribution);
    bindRootContributionProvider(bind, TextReplacementContribution);

    bind(LocalizationServer).toDynamicValue(ctx =>
        ServiceConnectionProvider.createProxy<LocalizationServer>(ctx.container, LocalizationServerPath)
    ).inSingletonScope();

    // The Electron frontend binds its own in the messaging module, which is loaded before this one.
    if (!isBound(OSBackendProvider)) {
        bind(OSBackendProvider).toDynamicValue(ctx =>
            ServiceConnectionProvider.createProxy<OSBackendProvider>(ctx.container, OSBackendProviderPath)
        ).inSingletonScope();
    }

    bind(I18nPreloadContribution).toSelf().inSingletonScope();
    bind(PreloadContribution).toService(I18nPreloadContribution);
    bind(OSPreloadContribution).toSelf().inSingletonScope();
    bind(PreloadContribution).toService(OSPreloadContribution);
    bind(ThemePreloadContribution).toSelf().inSingletonScope();
    bind(PreloadContribution).toService(ThemePreloadContribution);
});
