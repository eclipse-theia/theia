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

import '../../src/browser/style/index.css';

import { ContainerModule } from '@theia/core/shared/inversify';
import { CommandContribution, MenuContribution } from '@theia/core/lib/common';
import { TabBarDecorator } from '@theia/core/lib/browser/shell/tab-bar-decorator';
import {
    WidgetFactory, bindViewContribution, FrontendApplicationContribution, ViewContainerIdentifier, OpenHandler, WidgetManager, WebSocketConnectionProvider,
    WidgetStatusBarContribution,
    noopWidgetStatusBarContribution
} from '@theia/core/lib/browser';
import { ServiceConnectionProvider } from '@theia/core/lib/browser/messaging/service-connection-provider';
import { VSXExtensionsFilterContribution } from './vsx-extensions-filter-contribution.js';
import { VSXExtensionsViewContainer } from './vsx-extensions-view-container.js';
import { VSXExtensionsContribution } from './vsx-extensions-contribution.js';
import { VSXExtensionsSearchBar } from './vsx-extensions-search-bar.js';
import { VSXExtensionsModel } from './vsx-extensions-model.js';
import { VSXExtensionsUpdateService } from './vsx-extensions-update-service.js';
import { VSXExtensionsUpdateServiceImpl } from './vsx-extensions-update-service-impl.js';
import { VSXExtensionsUpdateContribution } from './vsx-extensions-update-contribution.js';
import { VSXExtensionsTabBarDecorator } from './vsx-extensions-tab-bar-decorator.js';
import { ColorContribution } from '@theia/core/lib/browser/color-application-contribution';
import { bindRootContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { FuzzySearch } from '@theia/core/lib/common/fuzzy-search';
import { ExtensionsSourceContribution } from './extensions-source-contribution.js';
import { VSXExtensionsContributionAdapter } from './vsx-extensions-contribution-adapter.js';
import { VSXExtensionsWidget, VSXExtensionsWidgetOptions } from './vsx-extensions-widget.js';
import { VSXExtensionFactory, VSXExtension, VSXExtensionOptions } from './vsx-extension.js';
import { VSXExtensionEditor } from './vsx-extension-editor.js';
import { VSXExtensionEditorManager } from './vsx-extension-editor-manager.js';
import { VSXExtensionsSourceOptions } from './vsx-extensions-source.js';
import { VSXExtensionsSearchModel } from './vsx-extensions-search-model.js';
import { bindExtensionPreferences } from '../common/recommended-extensions-preference-contribution.js';
import { bindPreferenceProviderOverrides } from './recommended-extensions/preference-provider-overrides.js';
import { bindVsxExtensionsPreferences } from './vsx-extensions-preferences.js';
import { VSXEnvironment, VSX_ENVIRONMENT_PATH } from '../common/vsx-environment.js';
import { VSXRegistryService, VSX_REGISTRY_SERVICE_PATH } from '../common/vsx-registry-service.js';
import { LanguageQuickPickService } from '@theia/core/lib/browser/i18n/language-quick-pick-service';
import { VSXLanguageQuickPickService } from './vsx-language-quick-pick-service.js';
import { VsxExtensionArgumentProcessor } from './vsx-extension-argument-processor.js';
import { ArgumentProcessorContribution } from '@theia/plugin-ext/lib/main/browser/command-registry-main';
import { ExtensionSchemaContribution } from './recommended-extensions/recommended-extensions-json-schema.js';
import { JsonSchemaContribution } from '@theia/core/lib/browser/json-schema-store';
import { WorkspaceRecommendationsService, WorkspaceRecommendationsServiceImpl } from './recommended-extensions/workspace-recommendations-service.js';

export default new ContainerModule((bind, unbind, isBound, rebind) => {
    bind(VSXEnvironment)
        .toDynamicValue(ctx => WebSocketConnectionProvider.createProxy(ctx.container, VSX_ENVIRONMENT_PATH))
        .inSingletonScope();
    bind(VSXExtension).toSelf();
    bind(VSXExtensionFactory).toFactory(ctx => (option: VSXExtensionOptions) => {
        const child = ctx.container.createChild();
        child.bind(VSXExtensionOptions).toConstantValue(option);
        return child.get(VSXExtension);
    });
    bind(VSXExtensionsModel).toSelf().inSingletonScope();
    bind(VSXExtensionsUpdateServiceImpl).toSelf().inSingletonScope();
    bind(VSXExtensionsUpdateService).toService(VSXExtensionsUpdateServiceImpl);

    bind(VSXRegistryService)
        .toDynamicValue(ctx => ServiceConnectionProvider.createProxy<VSXRegistryService>(ctx.container, VSX_REGISTRY_SERVICE_PATH))
        .inSingletonScope();

    bind(VSXExtensionEditor).toSelf();
    bind(WidgetFactory).toDynamicValue(ctx => ({
        id: VSXExtensionEditor.ID,
        createWidget: async (options: VSXExtensionOptions) => {
            const extension = await ctx.container.get(VSXExtensionsModel).resolve(options.id);
            const child = ctx.container.createChild();
            child.bind(VSXExtension).toConstantValue(extension);
            return child.get(VSXExtensionEditor);
        }
    })).inSingletonScope();
    bind(VSXExtensionEditorManager).toSelf().inSingletonScope();
    bind(OpenHandler).toService(VSXExtensionEditorManager);
    bind(WidgetStatusBarContribution).toConstantValue(noopWidgetStatusBarContribution(VSXExtensionEditor));

    bind(WidgetFactory).toDynamicValue(({ container }) => ({
        id: VSXExtensionsWidget.ID,
        createWidget: async (options: VSXExtensionsWidgetOptions) => VSXExtensionsWidget.createWidget(container, options)
    })).inSingletonScope();
    bind(WidgetFactory).toDynamicValue(ctx => ({
        id: VSXExtensionsViewContainer.ID,
        createWidget: async () => {
            const child = ctx.container.createChild();
            child.bind(ViewContainerIdentifier).toConstantValue({
                id: VSXExtensionsViewContainer.ID,
                progressLocationId: 'extensions'
            });
            child.bind(VSXExtensionsViewContainer).toSelf();
            child.bind(VSXExtensionsSearchBar).toSelf().inSingletonScope();
            const viewContainer = child.get(VSXExtensionsViewContainer);
            const widgetManager = child.get(WidgetManager);
            for (const id of [
                VSXExtensionsSourceOptions.SEARCH_RESULT,
                VSXExtensionsSourceOptions.RECOMMENDED,
                VSXExtensionsSourceOptions.INSTALLED,
                VSXExtensionsSourceOptions.OUTDATED,
                VSXExtensionsSourceOptions.BUILT_IN,
            ]) {
                const widget = await widgetManager.getOrCreateWidget(VSXExtensionsWidget.ID, { id });
                viewContainer.addWidget(widget, {
                    initiallyCollapsed: id === VSXExtensionsSourceOptions.BUILT_IN
                });
            }
            return viewContainer;
        }
    })).inSingletonScope();

    bind(VSXExtensionsSearchModel).toSelf().inSingletonScope();

    bind(VSXExtensionsFilterContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(VSXExtensionsFilterContribution);
    bind(MenuContribution).toService(VSXExtensionsFilterContribution);

    rebind(LanguageQuickPickService).to(VSXLanguageQuickPickService).inSingletonScope();

    bindViewContribution(bind, VSXExtensionsContribution);
    bind(FrontendApplicationContribution).toService(VSXExtensionsContribution);
    bind(ColorContribution).toService(VSXExtensionsContribution);

    bind(VSXExtensionsUpdateContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(VSXExtensionsUpdateContribution);

    bind(VSXExtensionsTabBarDecorator).toSelf().inSingletonScope();
    bind(TabBarDecorator).toService(VSXExtensionsTabBarDecorator);

    // Extensions view contribution provider: any package can bind an `ExtensionsSourceContribution`
    // to surface its artifact type (extensions, MCP servers, future skills, ...) in this view.
    bindRootContributionProvider(bind, ExtensionsSourceContribution);
    bind(VSXExtensionsContributionAdapter).toSelf().inSingletonScope();
    bind(ExtensionsSourceContribution).toService(VSXExtensionsContributionAdapter);
    // FuzzySearch is not bound globally by core - bind it here so the extensions
    // source can use it to merge search results across contributions.
    if (!isBound(FuzzySearch)) {
        bind(FuzzySearch).toSelf().inSingletonScope();
    }

    bindExtensionPreferences(bind);
    bindPreferenceProviderOverrides(bind, unbind);
    bindVsxExtensionsPreferences(bind);

    bind(VsxExtensionArgumentProcessor).toSelf().inSingletonScope();
    bind(ArgumentProcessorContribution).toService(VsxExtensionArgumentProcessor);

    bind(ExtensionSchemaContribution).toSelf().inSingletonScope();
    bind(JsonSchemaContribution).toService(ExtensionSchemaContribution);

    bind(WorkspaceRecommendationsServiceImpl).toSelf().inSingletonScope();
    bind(WorkspaceRecommendationsService).toService(WorkspaceRecommendationsServiceImpl);
});
