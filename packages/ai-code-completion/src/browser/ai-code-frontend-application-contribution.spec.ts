// *****************************************************************************
// Copyright (C) 2026 Tisya Gupta and others.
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

import { UNTITLED_SCHEME } from '@theia/core';
import { expect } from 'chai';
import * as sinon from 'sinon';
import * as monaco from '@theia/monaco-editor-core';
import { CancellationTokenSource, editor, languages, Position, Uri } from '@theia/monaco-editor-core/esm/vs/editor/editor.api.js';
import { AIFrontendApplicationContribution } from './ai-code-frontend-application-contribution.js';
import {
    PREF_AI_INLINE_COMPLETION_AUTOMATIC_ENABLE,
    PREF_AI_INLINE_COMPLETION_EXCLUDED_EXTENSIONS
} from '../common/ai-code-completion-preference.js';

disableJSDOM();

class TestableAIFrontendApplicationContribution extends AIFrontendApplicationContribution {
    invokeHandleInlineCompletions(): ReturnType<AIFrontendApplicationContribution['handleInlineCompletions']> {
        return this.handleInlineCompletions();
    }
}

describe('AIFrontendApplicationContribution', () => {
    let contribution: TestableAIFrontendApplicationContribution;
    let registerStub: sinon.SinonStub;
    let provideInlineCompletionsStub: sinon.SinonStub;
    let registeredSelector: monaco.languages.LanguageSelector | undefined;
    let registeredProvider: monaco.languages.InlineCompletionsProvider | undefined;
    let excludedExtensions: string[];

    const explicitContext: languages.InlineCompletionContext = {
        triggerKind: languages.InlineCompletionTriggerKind.Explicit,
        selectedSuggestionInfo: undefined,
        includeInlineEdits: false,
        includeInlineCompletions: true,
        requestIssuedDateTime: Date.now(),
        earliestShownDateTime: Date.now()
    };

    const createModel = (uri: Uri): editor.ITextModel => ({
        uri,
        getValueInRange: () => '',
        getLineCount: () => 1,
        getLineMaxColumn: () => 1
    } as unknown as editor.ITextModel);

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    beforeEach(() => {
        registeredSelector = undefined;
        registeredProvider = undefined;
        excludedExtensions = [];

        registerStub = sinon.stub(monaco.languages, 'registerInlineCompletionsProvider').callsFake(
            (selector: monaco.languages.LanguageSelector, provider: monaco.languages.InlineCompletionsProvider) => {
                registeredSelector = selector;
                registeredProvider = provider;
                return { dispose: sinon.stub() };
            }
        );

        provideInlineCompletionsStub = sinon.stub().resolves({
            items: [{ insertText: 'print("hello")' }]
        });

        contribution = new TestableAIFrontendApplicationContribution();
        Object.assign(contribution, {
            activationService: { canRun: true },
            preferenceService: {
                get: (key: string, defaultValue: unknown) => {
                    if (key === PREF_AI_INLINE_COMPLETION_AUTOMATIC_ENABLE) {
                        return true;
                    }
                    if (key === PREF_AI_INLINE_COMPLETION_EXCLUDED_EXTENSIONS) {
                        return excludedExtensions;
                    }
                    return defaultValue;
                }
            },
            inlineCodeCompletionProvider: {
                provideInlineCompletions: provideInlineCompletionsStub
            },
            logger: { error: sinon.stub() }
        });
    });

    afterEach(() => {
        sinon.restore();
    });

    it('registers inline completions for file, untitled, and notebook cell schemes', () => {
        contribution.invokeHandleInlineCompletions();

        expect(registerStub.calledOnce).to.be.true;
        expect(registeredSelector).to.deep.equal([
            { scheme: 'file' },
            { scheme: UNTITLED_SCHEME },
            { scheme: 'vscode-notebook-cell' }
        ]);
    });

    it('provides inline completions for notebook cell and untitled models', async () => {
        contribution.invokeHandleInlineCompletions();

        const cellModel = createModel(Uri.parse('vscode-notebook-cell:///workspace/notebook.ipynb#W0sZmlsZQ%3D%3D'));
        const untitledModel = createModel(Uri.parse('untitled:Untitled-1'));
        const tokenSource = new CancellationTokenSource();

        const cellResult = await registeredProvider!.provideInlineCompletions(
            cellModel, new Position(1, 1), explicitContext, tokenSource.token
        );
        const untitledResult = await registeredProvider!.provideInlineCompletions(
            untitledModel, new Position(1, 1), explicitContext, tokenSource.token
        );

        expect(provideInlineCompletionsStub.callCount).to.equal(2);
        expect(cellResult?.items).to.have.lengthOf(1);
        expect(untitledResult?.items).to.have.lengthOf(1);
    });

    it('excludes notebook cell URIs when their notebook extension is excluded', async () => {
        excludedExtensions = ['.ipynb'];
        contribution.invokeHandleInlineCompletions();

        const cellModel = createModel(Uri.parse('vscode-notebook-cell:///workspace/notebook.ipynb#W0sZmlsZQ%3D%3D'));
        const tokenSource = new CancellationTokenSource();

        const result = await registeredProvider!.provideInlineCompletions(
            cellModel, new Position(1, 1), explicitContext, tokenSource.token
        );

        expect(provideInlineCompletionsStub.called).to.be.false;
        expect(result?.items).to.deep.equal([]);
    });
});
