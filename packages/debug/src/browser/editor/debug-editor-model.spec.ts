// *****************************************************************************
// Copyright (C) 2026 ultradevx and others.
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
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }

import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { ContextMenuRenderer } from '@theia/core/lib/browser';
import { Disposable } from '@theia/core/lib/common/disposable';
import URI from '@theia/core/lib/common/uri';
import * as monaco from '@theia/monaco-editor-core';
import { BreakpointManager } from '../breakpoint/breakpoint-manager.js';
import { SourceBreakpoint } from '../breakpoint/breakpoint-marker.js';
import { DebugSessionManager } from '../debug-session-manager.js';
import { DebugBreakpointWidget } from './debug-breakpoint-widget.js';
import { DebugEditor } from './debug-editor.js';
import { DebugEditorModel } from './debug-editor-model.js';
import { DebugExceptionWidget } from './debug-exception-widget.js';
import { DebugHoverWidget } from './debug-hover-widget.js';
import { DebugInlineValueDecorator } from './debug-inline-value-decorator.js';

disableJSDOM();

describe('DebugEditorModel', () => {

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    const uri = new URI('file:///workspace/test.js');
    let textModel: monaco.editor.ITextModel;
    let breakpoints: BreakpointManager;
    let editorModels: DebugEditorModel[];

    beforeEach(() => {
        textModel = monaco.editor.createModel(Array.from({ length: 10 }, (_, i) => `line${i + 1}();`).join('\n'));
        breakpoints = new BreakpointManager();
        editorModels = [createEditorModel()];
    });

    afterEach(() => {
        editorModels.forEach(editorModel => editorModel.dispose());
        textModel.dispose();
    });

    function createEditorModel(): DebugEditorModel {
        const listen = () => Disposable.NULL;
        const control = {
            getModel: () => textModel,
            deltaDecorations: (oldDecorations: string[], newDecorations: monaco.editor.IModelDeltaDecoration[]) => textModel.deltaDecorations(oldDecorations, newDecorations),
            removeDecorations: () => { },
            setDecorationsByType: () => { },
            onMouseDown: listen, onMouseMove: listen, onMouseLeave: listen, onKeyDown: listen, onDidChangeModelContent: listen, onDidChangeModel: listen
        };
        const container = new Container();
        container.bind(DebugEditor).toConstantValue({ getControl: () => control, getResourceUri: () => uri, onDidResize: listen } as unknown as DebugEditor);
        container.bind(BreakpointManager).toConstantValue(breakpoints);
        container.bind(DebugSessionManager).toConstantValue({ onDidChange: listen, isCurrentEditorFrame: () => false } as unknown as DebugSessionManager);
        for (const widget of [DebugHoverWidget, DebugBreakpointWidget, DebugExceptionWidget]) {
            container.bind<unknown>(widget).toConstantValue({ dispose: () => { } });
        }
        container.bind<unknown>(ContextMenuRenderer).toConstantValue({});
        container.bind<unknown>(DebugInlineValueDecorator).toConstantValue({});
        container.bind(DebugEditorModel).toSelf();
        return container.get(DebugEditorModel);
    }

    function addBreakpoint(line: number, condition?: string): void {
        breakpoints.addBreakpoint(SourceBreakpoint.create(uri, { line, condition }));
    }

    function edit(range: monaco.IRange, text: string): void {
        textModel.pushStackElement();
        // eslint-disable-next-line no-null/no-null
        textModel.pushEditOperations(null, [{ range, text }], () => null);
        textModel.pushStackElement();
    }

    function insertLineAfter(line: number): void {
        const column = textModel.getLineMaxColumn(line);
        edit(new monaco.Range(line, column, line, column), '\n');
    }

    function joinWithNextLine(line: number): void {
        edit(new monaco.Range(line, textModel.getLineMaxColumn(line), line + 1, 1), '');
    }

    function lines(): (number | undefined)[] {
        return breakpoints.getBreakpoints(uri).map(breakpoint => breakpoint.origin.raw.line);
    }

    it('should move a breakpoint back when the edit that moved it is undone', async () => {
        addBreakpoint(5);

        insertLineAfter(2);
        expect(lines()).to.deep.equal([6]);

        await textModel.undo();
        expect(lines()).to.deep.equal([5]);

        await textModel.redo();
        expect(lines()).to.deep.equal([6]);

        await textModel.undo();
        expect(lines()).to.deep.equal([5]);
    });

    it('should move a breakpoint back when the inserted line is deleted', () => {
        addBreakpoint(5);

        insertLineAfter(2);
        joinWithNextLine(2);

        expect(lines()).to.deep.equal([5]);
    });

    it('should keep one of two breakpoints that an edit merges onto one line and restore the other one on undo', async () => {
        addBreakpoint(5);
        addBreakpoint(6, 'x > 1');
        addBreakpoint(8);

        joinWithNextLine(5);
        expect(lines()).to.deep.equal([5, 7]);

        await textModel.undo();
        expect(lines()).to.deep.equal([5, 6, 8]);
        expect(breakpoints.getLineBreakpoints(uri, 6)[0].condition).to.equal('x > 1');
    });

    it('should move breakpoints of a file that is open in two editors', async () => {
        editorModels.push(createEditorModel());
        addBreakpoint(5);

        insertLineAfter(2);
        expect(lines()).to.deep.equal([6]);

        await textModel.undo();
        expect(lines()).to.deep.equal([5]);
    });
});
