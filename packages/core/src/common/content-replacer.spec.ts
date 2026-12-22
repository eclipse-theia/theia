// *****************************************************************************
// Copyright (C) 2025 EclipseSource GmbH.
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
// **

import { expect } from 'chai';
import { ContentReplacerV1Impl, Replacement } from './content-replacer.js';

describe('ContentReplacerV1Impl', () => {
    let contentReplacer: ContentReplacerV1Impl;

    before(() => {
        contentReplacer = new ContentReplacerV1Impl();
    });

    it('should replace content when oldContent matches exactly', () => {
        const originalContent = 'Hello World!';
        const replacements: Replacement[] = [
            { oldContent: 'World', newContent: 'Universe' }
        ];
        const expectedContent = 'Hello Universe!';
        const result = contentReplacer.applyReplacements(originalContent, replacements);
        expect(result.updatedContent).to.equal(expectedContent);
        expect(result.errors).to.be.empty;
    });

    it('should replace content when oldContent matches after trimming lines', () => {
        const originalContent = 'Line one\n   Line two   \nLine three';
        const replacements: Replacement[] = [
            { oldContent: 'Line two', newContent: 'Second Line' }
        ];
        const expectedContent = 'Line one\n   Second Line   \nLine three';
        const result = contentReplacer.applyReplacements(originalContent, replacements);
        expect(result.updatedContent).to.equal(expectedContent);
        expect(result.errors).to.be.empty;
    });
    it('should replace a line when only a whitespace-trimmed match exists', () => {
        // oldContent itself does not occur verbatim; only its trimmed form
        // matches the trimmed line, so the fallback must replace the line.
        const originalContent = 'Line one\nindented\nLine three';
        const replacements: Replacement[] = [
            { oldContent: 'indented ', newContent: 'REPLACED' }
        ];
        const result = contentReplacer.applyReplacements(originalContent, replacements);
        expect(result.updatedContent).to.equal('Line one\nREPLACED\nLine three');
        expect(result.errors).to.be.empty;
    });

    it('should replace all lines when only whitespace-trimmed matches exist and multiple is true', () => {
        const originalContent = '  indented\n    indented\n';
        const replacements: Replacement[] = [
            { oldContent: 'indented ', newContent: 'REPLACED', multiple: true }
        ];
        const result = contentReplacer.applyReplacements(originalContent, replacements);
        expect(result.updatedContent).to.equal('REPLACED\nREPLACED\n');
        expect(result.errors).to.be.empty;
    });

    it('should return an error when only whitespace-trimmed matches exist and multiple is false', () => {
        const originalContent = '  indented\n    indented\n';
        const replacements: Replacement[] = [
            { oldContent: 'indented ', newContent: 'REPLACED' }
        ];
        const result = contentReplacer.applyReplacements(originalContent, replacements);
        expect(result.updatedContent).to.equal(originalContent);
        expect(result.errors).to.have.lengthOf(1);
    });

    it('should return an error when oldContent is not found', () => {
        const originalContent = 'Sample content';
        const replacements: Replacement[] = [
            { oldContent: 'Nonexistent', newContent: 'Replacement' }
        ];
        const result = contentReplacer.applyReplacements(originalContent, replacements);
        expect(result.updatedContent).to.equal(originalContent);
        expect(result.errors).to.include('Content to replace not found: "Nonexistent"');
    });

    it('should return an error when oldContent has multiple occurrences', () => {
        const originalContent = 'Repeat Repeat Repeat';
        const replacements: Replacement[] = [
            { oldContent: 'Repeat', newContent: 'Once' }
        ];
        const result = contentReplacer.applyReplacements(originalContent, replacements);
        expect(result.updatedContent).to.equal(originalContent);
        expect(result.errors.some(candidate => candidate.startsWith('Multiple occurrences found for: "Repeat"'))).to.be.true;
        expect(result.errors).to.include('Multiple occurrences found for: "Repeat". Set \'multiple\' to true if multiple occurrences of the oldContent ' +
            'are expected to be replaced at once.');
    });

    it('should prepend newContent when oldContent is an empty string', () => {
        const originalContent = 'Existing content';
        const replacements: Replacement[] = [
            { oldContent: '', newContent: 'Prepended content\n' }
        ];
        const expectedContent = 'Prepended content\nExisting content';
        const result = contentReplacer.applyReplacements(originalContent, replacements);
        expect(result.updatedContent).to.equal(expectedContent);
        expect(result.errors).to.be.empty;
    });

    it('should handle multiple replacements correctly', () => {
        const originalContent = 'Foo Bar Baz';
        const replacements: Replacement[] = [
            { oldContent: 'Foo', newContent: 'FooModified' },
            { oldContent: 'Bar', newContent: 'BarModified' },
            { oldContent: 'Baz', newContent: 'BazModified' }
        ];
        const expectedContent = 'FooModified BarModified BazModified';
        const result = contentReplacer.applyReplacements(originalContent, replacements);
        expect(result.updatedContent).to.equal(expectedContent);
        expect(result.errors).to.be.empty;
    });

    it('should replace all occurrences when mutiple is true', () => {
        const originalContent = 'Repeat Repeat Repeat';
        const replacements: Replacement[] = [
            { oldContent: 'Repeat', newContent: 'Once', multiple: true }
        ];
        const expectedContent = 'Once Once Once';
        const result = contentReplacer.applyReplacements(originalContent, replacements);
        expect(result.updatedContent).to.equal(expectedContent);
        expect(result.errors).to.be.empty;
    });

    it('should return an error when mutiple is false and multiple occurrences are found', () => {
        const originalContent = 'Repeat Repeat Repeat';
        const replacements: Replacement[] = [
            { oldContent: 'Repeat', newContent: 'Once', multiple: false }
        ];
        const result = contentReplacer.applyReplacements(originalContent, replacements);
        expect(result.updatedContent).to.equal(originalContent);
        expect(result.errors.some(candidate => candidate.startsWith('Multiple occurrences found for: "Repeat"'))).to.be.true;
    });

    it('should return an error when conflicting replacements for the same oldContent are provided', () => {
        const originalContent = 'Conflict test content';
        const replacements: Replacement[] = [
            { oldContent: 'test', newContent: 'test1' },
            { oldContent: 'test', newContent: 'test2' }
        ];
        const result = contentReplacer.applyReplacements(originalContent, replacements);
        expect(result.updatedContent).to.equal(originalContent);
        expect(result.errors).to.include('Conflicting replacement values for: "test"');
    });
});
