// *****************************************************************************
// Copyright (C) 2026 Safi Seid-Ahmad, K2view and others.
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

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
const disableJSDOM = enableJSDOM();
// xterm.js (pulled in transitively via plugin-ext from VSXExtensionsModel) calls
// HTMLCanvasElement.prototype.getContext at module-load time. JSDOM's default impl
// throws 'Not implemented' without the optional `canvas` package; replace it with a
// no-op so the module graph evaluates. The tests below never render xterm itself.
const canvasProto = (globalThis as { HTMLCanvasElement?: { prototype: { getContext?: unknown } } }).HTMLCanvasElement?.prototype;
if (canvasProto) {
    canvasProto.getContext = () => undefined;
}
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }

import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { Disposable, Emitter } from '@theia/core';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { MenuModelRegistry } from '@theia/core/lib/common/menu';
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import {
    ApplicationShell, ContextMenuRenderer, KeybindingRegistry, SplitPositionHandler, ViewContainer, ViewContainerIdentifier, WidgetManager, Widget
} from '@theia/core/lib/browser';
import { ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { FrontendApplicationStateService } from '@theia/core/lib/browser/frontend-application-state';
import { ProgressBarFactory } from '@theia/core/lib/browser/progress-bar-factory';
import { TabBarToolbarRegistry } from '@theia/core/lib/browser/shell/tab-bar-toolbar/tab-bar-toolbar-registry';
import { TabBarToolbarFactory } from '@theia/core/lib/browser/shell/tab-bar-toolbar/tab-bar-toolbar';
import { TabBarDecoratorService } from '@theia/core/lib/browser/shell/tab-bar-decorator';
import { ExtensionsSourceContribution } from './extensions-source-contribution.js';
import { VSXExtensionsModel } from './vsx-extensions-model.js';
import { VSXExtensionsSearchBar } from './vsx-extensions-search-bar.js';
import { VSXExtensionsSearchModel, VSXSearchMode } from './vsx-extensions-search-model.js';
import { VSXExtensionsSourceOptions } from './vsx-extensions-source.js';
import { VSXExtensionsViewContainer } from './vsx-extensions-view-container.js';
import { generateExtensionWidgetId } from './vsx-extensions-widget.js';

after(() => disableJSDOM());

const SECTIONS = [
    VSXExtensionsSourceOptions.SEARCH_RESULT,
    VSXExtensionsSourceOptions.RECOMMENDED,
    VSXExtensionsSourceOptions.INSTALLED,
    VSXExtensionsSourceOptions.OUTDATED,
    VSXExtensionsSourceOptions.BUILT_IN
];

function createViewContainer(): { viewContainer: VSXExtensionsViewContainer; searchModel: VSXExtensionsSearchModel } {
    const child = new Container({ defaultScope: 'Singleton' });
    const provider: ContributionProvider<ExtensionsSourceContribution> = { getContributions: () => [] };
    child.bind(ContributionProvider).toConstantValue(provider).whenTargetNamed(ExtensionsSourceContribution);
    child.bind(VSXExtensionsSearchModel).toSelf();
    const searchModel = child.get(VSXExtensionsSearchModel);
    child.bind(VSXExtensionsViewContainer).toSelf();
    child.bind(ViewContainerIdentifier).toConstantValue({ id: VSXExtensionsViewContainer.ID });
    child.bind(VSXExtensionsSearchBar).toConstantValue(new Widget() as VSXExtensionsSearchBar);
    child.bind(VSXExtensionsModel).toConstantValue({ search: searchModel, onDidChange: new Emitter<void>().event } as unknown as VSXExtensionsModel);
    child.bind(FrontendApplicationStateService).toConstantValue({ state: 'ready' } as unknown as FrontendApplicationStateService);
    child.bind(ContextMenuRenderer).toConstantValue({} as ContextMenuRenderer);
    child.bind(CommandRegistry).toConstantValue({ registerCommand: () => Disposable.NULL, unregisterCommand: () => { }, getAllHandlers: () => [] } as unknown as CommandRegistry);
    child.bind(MenuModelRegistry).toConstantValue({
        registerMenuAction: () => Disposable.NULL,
        unregisterMenuAction: () => { }
    } as unknown as MenuModelRegistry);
    child.bind(WidgetManager).toConstantValue({ getDescription: () => undefined } as unknown as WidgetManager);
    child.bind(SplitPositionHandler).toConstantValue({ setSplitHandlePosition: async () => 0 } as unknown as SplitPositionHandler);
    child.bind(TabBarToolbarRegistry).toConstantValue({
        onDidChange: new Emitter<void>().event,
        registerItem: () => Disposable.NULL,
        doRegisterItem: () => Disposable.NULL
    } as unknown as TabBarToolbarRegistry);
    child.bind(TabBarToolbarFactory).toConstantValue(() => Object.assign(new Widget(), {
        updateTarget: () => { },
        shouldHandleMouseEvent: () => false
    }));
    child.bind(ProgressBarFactory).toConstantValue(() => Disposable.NULL);
    child.bind(ApplicationShell).toConstantValue({} as ApplicationShell);
    child.bind(TabBarDecoratorService).toConstantValue({ fireDidChangeDecorations: () => { } } as unknown as TabBarDecoratorService);
    child.bind(ContextKeyService).toConstantValue({} as ContextKeyService);
    child.bind(KeybindingRegistry).toConstantValue({} as KeybindingRegistry);
    const viewContainer = child.get(VSXExtensionsViewContainer);
    for (const id of SECTIONS) {
        const widget = new Widget();
        widget.id = generateExtensionWidgetId(id);
        widget.title.label = id;
        viewContainer.addWidget(widget);
    }
    return { viewContainer, searchModel };
}

function visibleSections(viewContainer: VSXExtensionsViewContainer): string[] {
    return viewContainer.getParts().filter(part => !part.isHidden).map(part => part.wrapped.id.substring(SECTION_ID_PREFIX.length));
}

const SECTION_ID_PREFIX = generateExtensionWidgetId('');

describe('VSXExtensionsViewContainer available updates section', () => {

    let previousRequestAnimationFrame: typeof globalThis.requestAnimationFrame | undefined;

    before(() => {
        // jsdom has no animation frames.
        previousRequestAnimationFrame = globalThis.requestAnimationFrame;
        globalThis.requestAnimationFrame = callback => setTimeout(() => callback(Date.now())) as unknown as number;
    });

    after(() => {
        if (previousRequestAnimationFrame) {
            globalThis.requestAnimationFrame = previousRequestAnimationFrame;
        } else {
            delete (globalThis as Partial<typeof globalThis>).requestAnimationFrame;
        }
    });

    let viewContainer: VSXExtensionsViewContainer;
    let searchModel: VSXExtensionsSearchModel;

    beforeEach(() => {
        ({ viewContainer, searchModel } = createViewContainer());
        Widget.attach(viewContainer, document.body);
    });

    afterEach(() => {
        viewContainer.dispose();
    });

    it('hides the outdated section outside the Outdated mode', () => {
        // In the default mode only the recommended, installed and built-in sections are visible.
        expect(visibleSections(viewContainer)).to.deep.equal(['recommended', 'installed', 'builtin']);

        searchModel.query = '@installed';
        expect(visibleSections(viewContainer)).to.deep.equal(['installed']);

        searchModel.query = '@outdated';
        expect(visibleSections(viewContainer)).to.deep.equal(['outdated']);

        // Back to a mode whose state was saved while the outdated section was the visible one.
        searchModel.query = '@installed';
        expect(visibleSections(viewContainer)).to.deep.equal(['installed']);

        searchModel.query = '';
        expect(visibleSections(viewContainer)).to.deep.equal(['recommended', 'installed', 'builtin']);
    });

    it('keeps the outdated section hidden when a restored state for a mode shows it', () => {
        const outdatedPart = viewContainer.getParts().find(part => part.wrapped.id === generateExtensionWidgetId(VSXExtensionsSourceOptions.OUTDATED))!;
        const everythingVisible: ViewContainer.State = {
            parts: viewContainer.getParts().map(part => ({
                widget: part.wrapped,
                partId: part.partId,
                collapsed: false,
                hidden: false,
                relativeSize: 0.2,
                originalContainerId: VSXExtensionsViewContainer.ID
            }))
        };
        viewContainer.restoreState({ query: '@installed', modes: { [VSXSearchMode.Installed]: everythingVisible } } as unknown as ViewContainer.State);

        expect(searchModel.query).to.equal('@installed');
        expect(outdatedPart.isHidden).to.equal(true);
    });

    it('shows it for @outdated when the restored state has no entry for that mode', () => {
        viewContainer.restoreState({ query: '@outdated', modes: {} } as unknown as ViewContainer.State);

        expect(searchModel.query).to.equal('@outdated');
        expect(visibleSections(viewContainer)).to.deep.equal(['outdated']);
    });

    it('shows it for @outdated when the restored state for that mode does not know the part', () => {
        const withoutOutdated: ViewContainer.State = {
            parts: viewContainer.getParts()
                .filter(part => part.wrapped.id !== generateExtensionWidgetId(VSXExtensionsSourceOptions.OUTDATED))
                .map(part => ({
                    widget: part.wrapped,
                    partId: part.partId,
                    collapsed: false,
                    // As saved from the Outdated mode by a version that did not have the section yet.
                    hidden: true,
                    relativeSize: 0.25,
                    originalContainerId: VSXExtensionsViewContainer.ID
                }))
        };
        viewContainer.restoreState({ query: '@outdated', modes: { [VSXSearchMode.Outdated]: withoutOutdated } } as unknown as ViewContainer.State);

        expect(visibleSections(viewContainer)).to.deep.equal(['outdated']);
    });
});
