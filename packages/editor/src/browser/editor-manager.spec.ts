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
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }

import { expect } from 'chai';
import { RecursivePartial } from '@theia/core/lib/common';
import { EditorManager } from './editor-manager.js';
import { EditorWidget } from './editor-widget.js';
import { Position, Range } from './editor.js';

disableJSDOM();

class TestEditorManager extends EditorManager {
    override getSelection(widget: EditorWidget, selection: RecursivePartial<Range>): Range | Position | undefined {
        return super.getSelection(widget, selection);
    }
}

describe('EditorManager', () => {

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    describe('#getSelection', () => {

        const lines = ['first', 'second line', ''];
        const widget = {
            editor: {
                document: {
                    // like a Monaco text model: 1-based line number and column
                    getLineMaxColumn: (lineNumber: number) => {
                        if (lineNumber < 1 || lineNumber > lines.length) {
                            throw new Error('Illegal value for lineNumber');
                        }
                        return lines[lineNumber - 1].length + 1;
                    }
                }
            }
        } as unknown as EditorWidget;
        const manager = new TestEditorManager();

        it('should select the beginning of the first line if the selection has no character', () => {
            expect(manager.getSelection(widget, { start: { line: 0 } })).to.deep.equal({ line: 0, character: 0 });
        });

        it('should select the beginning of another line if the selection has no character', () => {
            expect(manager.getSelection(widget, { start: { line: 1 } })).to.deep.equal({ line: 1, character: 0 });
        });

        it('should end a range at the beginning of its last line if the end has no character', () => {
            expect(manager.getSelection(widget, { start: { line: 0 }, end: { line: 1 } })).to.deep.equal({
                start: { line: 0, character: 0 },
                end: { line: 1, character: 0 }
            });
        });

        it('should keep the character of the end of a range', () => {
            expect(manager.getSelection(widget, { start: { line: 0 }, end: { line: 1, character: 4 } })).to.deep.equal({
                start: { line: 0, character: 0 },
                end: { line: 1, character: 4 }
            });
        });
    });
});
