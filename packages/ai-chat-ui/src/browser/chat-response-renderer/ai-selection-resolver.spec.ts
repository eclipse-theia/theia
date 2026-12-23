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
import { RecursivePartial, URI } from '@theia/core';
import { Resource } from '@theia/core/lib/common/resource';
import { EditorWidget, Range } from '@theia/editor/lib/browser';
import { StandaloneServices } from '@theia/monaco-editor-core/esm/vs/editor/standalone/browser/standaloneServices.js';
import { IInstantiationService } from '@theia/monaco-editor-core/esm/vs/platform/instantiation/common/instantiation.js';
import { MonacoEditorModel } from '@theia/monaco/lib/browser/monaco-editor-model';
import { MonacoToProtocolConverter } from '@theia/monaco/lib/browser/monaco-to-protocol-converter';
import { ProtocolToMonacoConverter } from '@theia/monaco/lib/browser/protocol-to-monaco-converter';
import { GitHubSelectionResolver } from './ai-selection-resolver.js';

disableJSDOM();

describe('GitHubSelectionResolver', () => {

    const fileUri = new URI('file:///workspace/test.txt');
    let model: MonacoEditorModel;

    before(async () => {
        disableJSDOM = enableJSDOM();
        StandaloneServices.get(IInstantiationService);
        const resource: Resource = {
            uri: fileUri,
            readContents: async () => 'abc\ndef long line test\nghi',
            dispose: () => { }
        };
        model = new MonacoEditorModel(resource, new MonacoToProtocolConverter(), new ProtocolToMonacoConverter());
        await model.load();
    });

    after(() => {
        model.dispose();
        disableJSDOM();
    });

    function resolve(fragment: string): Promise<RecursivePartial<Range> | undefined> {
        const widget = { editor: { document: model } } as unknown as EditorWidget;
        return new GitHubSelectionResolver().resolveSelection(widget, {}, fileUri.withFragment(fragment));
    }

    it('selects up to the end of the end line if the end has no column', async () => {
        expect(await resolve('L2-L2')).to.deep.equal({ start: { line: 1, character: 0 }, end: { line: 1, character: 18 } });
        expect(await resolve('L1-L3')).to.deep.equal({ start: { line: 0, character: 0 }, end: { line: 2, character: 3 } });
    });

    it('selects the first line if it is the end line', async () => {
        expect(await resolve('L1-L1')).to.deep.equal({ start: { line: 0, character: 0 }, end: { line: 0, character: 3 } });
    });

    it('selects up to the end of the document if the end line is outside of it', async () => {
        for (const fragment of ['L2-L4', 'L2-L100']) {
            const selection = await resolve(fragment);
            expect(model.toValidRange(selection as Range), fragment).to.deep.equal({ start: { line: 1, character: 0 }, end: { line: 2, character: 3 } });
        }
    });

    it('keeps the given columns', async () => {
        expect(await resolve('L1C2-L2C4')).to.deep.equal({ start: { line: 0, character: 1 }, end: { line: 1, character: 3 } });
    });

    it('has no end if only a start line is given', async () => {
        expect(await resolve('L2')).to.deep.equal({ start: { line: 1, character: 0 }, end: { line: undefined, character: undefined } });
    });

    it('ignores a URI without a location', async () => {
        expect(await resolve('')).to.equal(undefined);
        expect(await resolve('section')).to.equal(undefined);
    });
});
