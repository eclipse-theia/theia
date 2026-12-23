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

import { enableJSDOM } from '../test/jsdom.js';
let disableJSDOM = enableJSDOM();

import { FrontendApplicationConfigProvider } from '../frontend-application-config-provider.js';
FrontendApplicationConfigProvider.set({ applicationName: 'Test App' });

import { expect } from 'chai';
import { Emitter } from '../../common/event.js';
import { InitialWindowTitleParts, WindowTitleService, WindowTitleContribution } from './window-title-service.js';
import { PreferenceChangeEvent } from '../../common/preferences/index.js';
import { CoreConfiguration } from '../../common/core-preferences.js';

disableJSDOM();

const APP_NAME = 'Test App';

/**
 * A simple title template for tests. The production default has a space between dirty and editor that
 * produces a leading space when dirty is empty; this template avoids that quirk for clearer assertions.
 */
const DEFAULT_TEMPLATE = '${activeEditorShort}${separator}${rootName}${separator}${appName}';
const DEFAULT_SEPARATOR = ' - ';

/**
 * Creates a `WindowTitleService` with minimal mocks, bypassing dependency injection.
 * The returned `preferenceEmitter` can be used to simulate preference changes.
 */
function createWindowTitleService(options?: {
    template?: string;
    separator?: string;
    contributions?: WindowTitleContribution[];
}): { service: WindowTitleService; preferenceEmitter: Emitter<PreferenceChangeEvent<CoreConfiguration>> } {
    const template = options?.template ?? DEFAULT_TEMPLATE;
    const separator = options?.separator ?? DEFAULT_SEPARATOR;
    const contributions = options?.contributions ?? [];
    const preferenceEmitter = new Emitter<PreferenceChangeEvent<CoreConfiguration>>();

    const service = Object.create(WindowTitleService.prototype) as WindowTitleService;
    Object.assign(service, {
        preferences: {
            'window.title': template,
            'window.titleSeparator': separator,
            onPreferenceChanged: preferenceEmitter.event,
        },
        titleContributions: {
            getContributions: () => contributions
        },
        // Initialize class fields that Object.create does not set
        _title: '',
        _titleSuffix: '',
        titleParts: new Map<string, string | undefined>(Object.entries(InitialWindowTitleParts)),
        separator: DEFAULT_SEPARATOR,
        onDidChangeTitleEmitter: new Emitter<string>(),
        onDidChangeTitleSuffixEmitter: new Emitter<string>(),
    });
    // Call the @postConstruct initializer
    service['init']();
    return { service, preferenceEmitter };
}

describe('WindowTitleService', () => {

    before(() => {
        disableJSDOM = enableJSDOM();
        FrontendApplicationConfigProvider.set({ applicationName: APP_NAME });
    });

    after(() => {
        disableJSDOM();
    });

    describe('title', () => {

        it('should render the full title from the default template', () => {
            const { service } = createWindowTitleService();
            service.update({
                activeEditorShort: 'file.ts',
                rootName: 'my-project',
            });
            expect(service.title).to.equal(`file.ts - my-project - ${APP_NAME}`);
        });

        it('should include the dirty indicator', () => {
            const { service } = createWindowTitleService({
                template: '${dirty} ${activeEditorShort}${separator}${rootName}${separator}${appName}'
            });
            service.update({
                dirty: '●',
                activeEditorShort: 'file.ts',
                rootName: 'my-project',
            });
            expect(service.title).to.equal(`● file.ts - my-project - ${APP_NAME}`);
        });

        it('should drop empty segments', () => {
            const { service } = createWindowTitleService();
            // No editor, no root — only appName remains
            expect(service.title).to.equal(APP_NAME);
        });

        it('should set document.title', () => {
            const { service } = createWindowTitleService();
            service.update({ rootName: 'workspace' });
            expect(document.title).to.equal(service.title);
        });

        it('should fall back to applicationName when the template is empty', () => {
            createWindowTitleService({ template: '' });
            expect(document.title).to.equal(APP_NAME);
        });

        it('should prepend developmentHost', () => {
            const { service } = createWindowTitleService();
            service.update({
                activeEditorShort: 'file.ts',
                rootName: 'my-project',
                developmentHost: '[Extension Development Host]',
            });
            expect(service.title).to.equal(`[Extension Development Host] - file.ts - my-project - ${APP_NAME}`);
        });

        it('should handle the production non-macOS template with dirty state', () => {
            const { service } = createWindowTitleService({
                template: '${dirty} ${activeEditorShort}${separator}${rootName}${separator}${appName}'
            });
            service.update({
                dirty: '●',
                activeEditorShort: 'file.ts',
                rootName: 'my-project',
            });
            expect(service.title).to.equal(`● file.ts - my-project - ${APP_NAME}`);
            expect(service.titleSuffix).to.equal(`my-project - ${APP_NAME}`);
        });

        it('should use a custom separator', () => {
            const { service } = createWindowTitleService({ separator: ' :: ' });
            service.update({
                activeEditorShort: 'file.ts',
                rootName: 'my-project',
            });
            expect(service.title).to.equal(`file.ts :: my-project :: ${APP_NAME}`);
        });

    });

    describe('titleSuffix', () => {

        it('should exclude editor-specific parts from the suffix', () => {
            const { service } = createWindowTitleService({
                template: '${dirty} ${activeEditorShort}${separator}${rootName}${separator}${appName}'
            });
            service.update({
                dirty: '●',
                activeEditorShort: 'file.ts',
                rootName: 'my-project',
            });
            expect(service.titleSuffix).to.equal(`my-project - ${APP_NAME}`);
        });

        it('should exclude all editor-related variables', () => {
            const { service } = createWindowTitleService({
                template: '${dirty}${activeEditorLong}${separator}${activeFolderShort}${separator}${rootName}'
            });
            service.update({
                dirty: '●',
                activeEditorLong: '/home/user/file.ts',
                activeFolderShort: 'src',
                rootName: 'my-project',
            });
            // Only rootName should remain
            expect(service.titleSuffix).to.equal('my-project');
        });

        it('should return all segments when no editor parts are set', () => {
            const { service } = createWindowTitleService({
                template: '${rootName}${separator}${appName}'
            });
            service.update({ rootName: 'my-project' });
            expect(service.titleSuffix).to.equal(`my-project - ${APP_NAME}`);
        });

        it('should return an empty string when only editor parts are in the template', () => {
            const { service } = createWindowTitleService({
                template: '${dirty} ${activeEditorShort}'
            });
            service.update({ dirty: '●', activeEditorShort: 'file.ts' });
            expect(service.titleSuffix).to.equal('');
        });

        it('should drop segments that mix editor and workspace parts', () => {
            const { service } = createWindowTitleService({
                template: '${activeEditorShort} (${rootName})${separator}${appName}'
            });
            service.update({
                activeEditorShort: 'file.ts',
                rootName: 'proj',
            });
            // The first segment mixes editor and workspace parts — it is dropped entirely
            expect(service.titleSuffix).to.equal(APP_NAME);
            // The full title still includes both
            expect(service.title).to.equal(`file.ts (proj) - ${APP_NAME}`);
        });

        it('should include developmentHost in the suffix', () => {
            const { service } = createWindowTitleService();
            service.update({
                rootName: 'my-project',
                developmentHost: '[Dev Host]',
            });
            expect(service.titleSuffix).to.equal(`[Dev Host] - my-project - ${APP_NAME}`);
        });

    });

    describe('onDidChangeTitle', () => {

        it('should fire when parts are updated', () => {
            const { service } = createWindowTitleService();
            const titles: string[] = [];
            service.onDidChangeTitle(t => titles.push(t));

            service.update({ activeEditorShort: 'a.ts', rootName: 'proj' });
            service.update({ activeEditorShort: 'b.ts' });

            expect(titles).to.have.lengthOf(2);
            expect(titles[0]).to.equal(`a.ts - proj - ${APP_NAME}`);
            expect(titles[1]).to.equal(`b.ts - proj - ${APP_NAME}`);
        });

        it('should fire even when the title does not change', () => {
            const { service } = createWindowTitleService();
            let fireCount = 0;
            service.onDidChangeTitle(() => fireCount++);

            service.update({ rootName: 'proj' });
            service.update({ rootName: 'proj' }); // same value
            expect(fireCount).to.equal(2);
        });

    });

    describe('onDidChangeTitleSuffix', () => {

        it('should fire when workspace-level parts change', () => {
            const { service } = createWindowTitleService();
            const suffixes: string[] = [];
            service.onDidChangeTitleSuffix(s => suffixes.push(s));

            service.update({ rootName: 'project-a' });
            service.update({ rootName: 'project-b' });

            expect(suffixes).to.deep.equal([
                `project-a - ${APP_NAME}`,
                `project-b - ${APP_NAME}`
            ]);
        });

        it('should not fire when only editor-specific parts change', () => {
            const { service } = createWindowTitleService();
            service.update({ rootName: 'my-project' });

            let suffixFired = false;
            service.onDidChangeTitleSuffix(() => { suffixFired = true; });

            service.update({ activeEditorShort: 'file.ts' });
            service.update({ dirty: '●' });
            service.update({ activeEditorShort: 'other.ts', dirty: '' });

            expect(suffixFired).to.be.false;
        });

        it('should fire when the suffix changes from non-empty to empty', () => {
            const { service } = createWindowTitleService({
                template: '${activeEditorShort}${separator}${rootName}'
            });
            service.update({ rootName: 'proj' });

            const suffixes: string[] = [];
            service.onDidChangeTitleSuffix(s => suffixes.push(s));

            service.update({ rootName: undefined });

            expect(suffixes).to.deep.equal(['']);
        });

    });

    describe('refresh', () => {

        it('should restore document.title after external modification', () => {
            const { service } = createWindowTitleService();
            service.update({ rootName: 'my-project' });
            const expectedTitle = service.title;

            // Simulate an external write (e.g. window blink)
            document.title = 'blink alert';
            expect(document.title).to.equal('blink alert');

            service.refresh();
            expect(document.title).to.equal(expectedTitle);
        });

        it('should fire onDidChangeTitleSuffix unconditionally', () => {
            const { service } = createWindowTitleService();
            service.update({ rootName: 'my-project' });

            let suffixFired = false;
            service.onDidChangeTitleSuffix(() => { suffixFired = true; });

            service.refresh();
            expect(suffixFired).to.be.true;
        });

    });

    describe('preference changes', () => {

        it('should update the title when the template preference changes', () => {
            const { service, preferenceEmitter } = createWindowTitleService();
            service.update({ activeEditorShort: 'file.ts', rootName: 'proj' });

            preferenceEmitter.fire({
                preferenceName: 'window.title',
                newValue: '${rootName}',
                affects: () => false,
            } as PreferenceChangeEvent<CoreConfiguration>);

            // The service reads from preferences, which we mocked — simulate the read
            Object.assign(service['preferences'], { 'window.title': '${rootName}' });
            preferenceEmitter.fire({
                preferenceName: 'window.title',
                newValue: '${rootName}',
                affects: () => false,
            } as PreferenceChangeEvent<CoreConfiguration>);

            expect(service.title).to.equal('proj');
        });

        it('should update the title when the separator preference changes', () => {
            const { service, preferenceEmitter } = createWindowTitleService();
            service.update({ activeEditorShort: 'file.ts', rootName: 'proj' });

            Object.assign(service['preferences'], { 'window.titleSeparator': ' | ' });
            preferenceEmitter.fire({
                preferenceName: 'window.titleSeparator',
                newValue: ' | ',
                affects: () => false,
            } as PreferenceChangeEvent<CoreConfiguration>);

            expect(service.title).to.equal('file.ts | proj | Test App');
        });

    });

    describe('WindowTitleContribution', () => {

        it('should apply contributions to the full title', () => {
            const contribution: WindowTitleContribution = {
                enhanceTitle: (title: string) => `${title} [Container]`
            };
            const { service } = createWindowTitleService({ contributions: [contribution] });
            service.update({ rootName: 'my-project' });

            expect(service.title).to.equal(`my-project - ${APP_NAME} [Container]`);
        });

        it('should apply contributions to the title suffix', () => {
            const contribution: WindowTitleContribution = {
                enhanceTitle: (title: string) => `${title} [Remote]`
            };
            const { service } = createWindowTitleService({ contributions: [contribution] });
            service.update({
                activeEditorShort: 'file.ts',
                rootName: 'my-project',
            });

            expect(service.title).to.equal(`file.ts - my-project - ${APP_NAME} [Remote]`);
            expect(service.titleSuffix).to.equal(`my-project - ${APP_NAME} [Remote]`);
        });

    });

    describe('macOS template', () => {

        it('should handle the macOS default template', () => {
            const { service } = createWindowTitleService({
                template: '${activeEditorShort}${separator}${rootName}'
            });
            service.update({
                activeEditorShort: 'file.ts',
                rootName: 'my-project',
            });
            expect(service.title).to.equal('file.ts - my-project');
            expect(service.titleSuffix).to.equal('my-project');
        });

    });

    describe('EDITOR_TITLE_PARTS', () => {

        it('should include all editor-specific variable names', () => {
            expect(WindowTitleService.EDITOR_TITLE_PARTS).to.include('activeEditorShort');
            expect(WindowTitleService.EDITOR_TITLE_PARTS).to.include('activeEditorMedium');
            expect(WindowTitleService.EDITOR_TITLE_PARTS).to.include('activeEditorLong');
            expect(WindowTitleService.EDITOR_TITLE_PARTS).to.include('activeFolderShort');
            expect(WindowTitleService.EDITOR_TITLE_PARTS).to.include('activeFolderMedium');
            expect(WindowTitleService.EDITOR_TITLE_PARTS).to.include('activeFolderLong');
            expect(WindowTitleService.EDITOR_TITLE_PARTS).to.include('dirty');
        });

        it('should not include workspace/app-level variable names', () => {
            expect(WindowTitleService.EDITOR_TITLE_PARTS).to.not.include('rootName');
            expect(WindowTitleService.EDITOR_TITLE_PARTS).to.not.include('rootPath');
            expect(WindowTitleService.EDITOR_TITLE_PARTS).to.not.include('folderName');
            expect(WindowTitleService.EDITOR_TITLE_PARTS).to.not.include('folderPath');
            expect(WindowTitleService.EDITOR_TITLE_PARTS).to.not.include('appName');
            expect(WindowTitleService.EDITOR_TITLE_PARTS).to.not.include('remoteName');
            expect(WindowTitleService.EDITOR_TITLE_PARTS).to.not.include('developmentHost');
        });

    });

});
