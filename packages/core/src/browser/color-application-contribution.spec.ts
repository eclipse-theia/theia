// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH.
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

import { enableJSDOM } from './test/jsdom.js';
let disableJSDOM = enableJSDOM();

import { expect } from 'chai';
import './shell/application-shell.js'; // load first to avoid a circular import failure via `SecondaryWindowHandler`
import { ContributionProvider } from '../common/contribution-provider.js';
import { Event } from '../common/event.js';
import { ColorApplicationContribution, ColorContribution } from './color-application-contribution.js';
import { ColorRegistry } from './color-registry.js';
import { DEFAULT_BACKGROUND_COLOR_STORAGE_KEY } from './frontend-application-config-provider.js';
import { ThemeService } from './theming.js';
import { SecondaryWindowService } from './window/secondary-window-service.js';
disableJSDOM();

class TestColorRegistry extends ColorRegistry {

    readonly values = new Map<string, string>();

    override *getColors(): IterableIterator<string> {
        yield* this.values.keys();
    }

    override getCurrentColor(id: string): string | undefined {
        return this.values.get(id);
    }
}

class TestColorApplicationContribution extends ColorApplicationContribution {

    protected override readonly themeService = {
        getCurrentTheme: () => ({ type: 'dark' }),
        initialized: Promise.resolve(),
        onDidColorThemeChange: Event.None
    } as unknown as ThemeService;
    protected override readonly colorContributions: ContributionProvider<ColorContribution> = { getContributions: () => [] };
    protected override readonly secondaryWindowService = {
        onWindowLoaded: Event.None,
        onWindowClosed: Event.None
    } as unknown as SecondaryWindowService;

    constructor(protected override readonly colors: ColorRegistry) {
        super();
    }

    updateWindowForTest(win: Window): void {
        this.updateWindow(win);
    }

    async startForTest(): Promise<void> {
        this.onStart();
        await this.themeService.initialized;
    }
}

describe('ColorApplicationContribution', () => {

    let colors: TestColorRegistry;
    let contribution: TestColorApplicationContribution;

    beforeEach(() => {
        disableJSDOM = enableJSDOM();
        colors = new TestColorRegistry();
        colors.values.set('editor.background', '#1e1e1e');
        colors.values.set('scmGraph.historyItemHoverAdditionsForeground', '#487e02');
        colors.values.set('unresolved.color', '');
        contribution = new TestColorApplicationContribution(colors);
    });

    afterEach(() => {
        disableJSDOM();
    });

    it('sets a --theia- and a --vscode- prefixed variable for every resolved color', () => {
        contribution.updateWindowForTest(window);
        const style = document.documentElement.style;
        expect(style.getPropertyValue('--theia-editor-background')).to.equal('#1e1e1e');
        expect(style.getPropertyValue('--vscode-editor-background')).to.equal('#1e1e1e');
        expect(style.getPropertyValue('--theia-scmGraph-historyItemHoverAdditionsForeground')).to.equal('#487e02');
        expect(style.getPropertyValue('--vscode-scmGraph-historyItemHoverAdditionsForeground')).to.equal('#487e02');
        expect(style.length).to.equal(4);
    });

    it('does not set variables for colors without a value', () => {
        contribution.updateWindowForTest(window);
        const style = document.documentElement.style;
        expect(style.getPropertyValue('--theia-unresolved-color')).to.equal('');
        expect(style.getPropertyValue('--vscode-unresolved-color')).to.equal('');
    });

    it('overwrites the variables in place on a subsequent update', () => {
        contribution.updateWindowForTest(window);
        colors.values.set('editor.background', '#ffffff');
        contribution.updateWindowForTest(window);
        const style = document.documentElement.style;
        expect(style.getPropertyValue('--theia-editor-background')).to.equal('#ffffff');
        expect(style.getPropertyValue('--vscode-editor-background')).to.equal('#ffffff');
        expect(style.length).to.equal(4);
    });

    it('removes both variables of a color that the current theme does not provide anymore', () => {
        contribution.updateWindowForTest(window);
        colors.values.delete('scmGraph.historyItemHoverAdditionsForeground');
        contribution.updateWindowForTest(window);
        const style = document.documentElement.style;
        expect(style.getPropertyValue('--theia-scmGraph-historyItemHoverAdditionsForeground')).to.equal('');
        expect(style.getPropertyValue('--vscode-scmGraph-historyItemHoverAdditionsForeground')).to.equal('');
        expect(style.getPropertyValue('--theia-editor-background')).to.equal('#1e1e1e');
        expect(style.length).to.equal(2);
    });

    it('replaces the stored background of the last session if the theme was activated before the start', async () => {
        window.localStorage.setItem(DEFAULT_BACKGROUND_COLOR_STORAGE_KEY, '#FDF6E3');
        await contribution.startForTest();
        expect(window.localStorage.getItem(DEFAULT_BACKGROUND_COLOR_STORAGE_KEY)).to.equal('#1e1e1e');
    });
});
