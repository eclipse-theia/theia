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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import { Widget } from '@lumino/widgets';
import { EditorWidget } from '@theia/editor/lib/browser';
import { StandaloneServices } from '@theia/monaco-editor-core/esm/vs/editor/standalone/browser/standaloneServices.js';
import { IInstantiationService } from '@theia/monaco-editor-core/esm/vs/platform/instantiation/common/instantiation.js';
import { ICodeEditor } from '@theia/monaco-editor-core/esm/vs/editor/browser/editorBrowser.js';
import type { MonacoEditorService as MonacoEditorServiceType } from './monaco-editor-service.js';
import type { MonacoEditorCommandHandlers as MonacoEditorCommandHandlersType } from './monaco-command.js';

disableJSDOM();

describe('MonacoEditorService & MonacoEditorCommandHandlers active widget resolution', () => {
    let MonacoEditorService: typeof MonacoEditorServiceType;
    let MonacoEditorCommandHandlers: typeof MonacoEditorCommandHandlersType;

    before(async () => {
        disableJSDOM = enableJSDOM();
        StandaloneServices.get(IInstantiationService);
        ({ MonacoEditorService } = await import('./monaco-editor-service.js'));
        ({ MonacoEditorCommandHandlers } = await import('./monaco-command.js'));
    });

    after(() => {
        disableJSDOM();
    });

    it('should ask ActiveMonacoEditorContribution first when currentWidget is not an EditorWidget', () => {
        const contributionEditor = { getId: () => 'multi-diff-card' } as unknown as ICodeEditor;
        const service = Object.create(MonacoEditorService.prototype) as MonacoEditorServiceType;
        Object.assign(service, {
            shell: { currentWidget: new Widget() },
            editors: { currentEditor: Object.create(EditorWidget.prototype) },
            activeMonacoEditorContribution: {
                getContributions: () => [{ getActiveEditor: () => contributionEditor }]
            }
        });

        expect(service.getActiveCodeEditor()).to.equal(contributionEditor);
    });

    it('should only enable editor-widget revert commands when an EditorWidget is current', () => {
        const handlers = Object.create(MonacoEditorCommandHandlers.prototype) as MonacoEditorCommandHandlersType;
        const plainEditor = { getControl: () => ({}) };
        const plainWidget = Object.assign(Object.create(EditorWidget.prototype), { editor: plainEditor });
        const nonEditorWidget = new Widget();
        const shell: { currentWidget?: Widget } = { currentWidget: nonEditorWidget };

        Object.assign(handlers, {
            shell,
            getActiveEditor: () => ({ widget: plainWidget, editor: plainEditor })
        });

        const revertHandler = (handlers as unknown as {
            newRevertActiveEditorHandler(): { isEnabled?: () => boolean };
        }).newRevertActiveEditorHandler();
        expect(revertHandler.isEnabled?.()).to.be.false;

        shell.currentWidget = plainWidget;
        expect(revertHandler.isEnabled?.()).to.be.true;
    });
});
