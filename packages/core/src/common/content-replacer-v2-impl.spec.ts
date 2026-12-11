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
// *****************************************************************************

import { expect } from 'chai';
import { ContentReplacerV2Impl } from './content-replacer-v2-impl.js';
import { Replacement } from './content-replacer.js';

describe('ContentReplacerV2Impl', () => {
    let contentReplacer: ContentReplacerV2Impl;

    before(() => {
        contentReplacer = new ContentReplacerV2Impl();
    });

    // All original V1 test cases for backward compatibility
    describe('V1 compatibility tests', () => {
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

        it('should replace all occurrences when multiple is true', () => {
            const originalContent = 'Repeat Repeat Repeat';
            const replacements: Replacement[] = [
                { oldContent: 'Repeat', newContent: 'Once', multiple: true }
            ];
            const expectedContent = 'Once Once Once';
            const result = contentReplacer.applyReplacements(originalContent, replacements);
            expect(result.updatedContent).to.equal(expectedContent);
            expect(result.errors).to.be.empty;
        });

        it('should return an error when multiple is false and multiple occurrences are found', () => {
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

    // New V2 feature tests
    describe('V2 enhanced features', () => {
        describe('Line ending normalization', () => {
            it('should match content with different line endings (CRLF vs LF)', () => {
                const originalContent = 'Line one\r\nLine two\r\nLine three';
                const replacements: Replacement[] = [
                    { oldContent: 'Line one\nLine two', newContent: 'Modified lines' }
                ];
                const expectedContent = 'Modified lines\r\nLine three';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should preserve original line endings when replacing', () => {
                const originalContent = 'Line one\r\nLine two\r\nLine three';
                const replacements: Replacement[] = [
                    { oldContent: 'Line two', newContent: 'New line\nWith LF' }
                ];
                const expectedContent = 'Line one\r\nNew line\r\nWith LF\r\nLine three';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should handle mixed line endings', () => {
                const originalContent = 'Line one\nLine two\r\nLine three\rLine four';
                const replacements: Replacement[] = [
                    { oldContent: 'Line two\nLine three', newContent: 'Replaced content' }
                ];
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.errors).to.be.empty;
                expect(result.updatedContent).to.include('Replaced content');
            });
        });

        describe('Carriage return line endings', () => {
            it('should find a single line trimmed match in a file with CR line endings', () => {
                const originalContent = 'x\r    foo()\ry';
                const replacements: Replacement[] = [
                    { oldContent: 'foo()  ', newContent: 'bar()' }
                ];
                const expectedContent = 'x\r    bar()\ry';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should find a fuzzy match in a file with CR line endings', () => {
                const originalContent = 'if x:\r    a\r    b\r';
                const replacements: Replacement[] = [
                    { oldContent: 'a\nb', newContent: 'a\nc' }
                ];
                const expectedContent = 'if x:\r    a\r    c\r';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should find a fuzzy match at the last line of a file with CR line endings', () => {
                const originalContent = 'z\r    a\r    b';
                const replacements: Replacement[] = [
                    { oldContent: 'a\nb', newContent: 'c' }
                ];
                const expectedContent = 'z\r    c';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });
        });

        describe('Multi-line fuzzy matching', () => {
            it('should match multi-line content with different indentation', () => {
                const originalContent = '    function test() {\n        console.log("hello");\n        return true;\n    }';
                const replacements: Replacement[] = [
                    {
                        oldContent: 'function test() {\nconsole.log("hello");\nreturn true;\n}',
                        newContent: 'function test() {\n    console.log("modified");\n    return false;\n}'
                    }
                ];
                const expectedContent = '    function test() {\n        console.log("modified");\n        return false;\n    }';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should match content with extra whitespace between lines', () => {
                const originalContent = 'function test() {\n    \n    console.log("hello");\n    \n}';
                const replacements: Replacement[] = [
                    {
                        oldContent: 'function test() {\nconsole.log("hello");\n}',
                        newContent: 'function modified() {\n    console.log("world");\n}'
                    }
                ];
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.errors).to.be.empty;
                expect(result.updatedContent).to.include('function modified()');
                expect(result.updatedContent).to.include('console.log("world")');
            });

            it('should match content with trailing whitespace on lines', () => {
                const originalContent = 'const x = 1;   \nconst y = 2;  \n';
                const replacements: Replacement[] = [
                    {
                        oldContent: 'const x = 1;\nconst y = 2;',
                        newContent: 'const a = 3;\nconst b = 4;'
                    }
                ];
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.errors).to.be.empty;
                expect(result.updatedContent).to.include('const a = 3;');
                expect(result.updatedContent).to.include('const b = 4;');
            });
        });

        describe('Indentation preservation', () => {
            it('should preserve indentation when replacing single line', () => {
                const originalContent = '    const x = 1;\n    const y = 2;';
                const replacements: Replacement[] = [
                    { oldContent: 'const x = 1;', newContent: 'const a = 3;' }
                ];
                const expectedContent = '    const a = 3;\n    const y = 2;';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should preserve relative indentation in multi-line replacements', () => {
                const originalContent = '    if (condition) {\n        doSomething();\n    }';
                const replacements: Replacement[] = [
                    {
                        oldContent: 'if (condition) {\n    doSomething();\n}',
                        newContent: 'if (newCondition) {\n    doFirst();\n    doSecond();\n}'
                    }
                ];
                const expectedContent = '    if (newCondition) {\n        doFirst();\n        doSecond();\n    }';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should handle tabs and spaces correctly', () => {
                const originalContent = '\tfunction test() {\n\t\tconsole.log("hello");\n\t}';
                const replacements: Replacement[] = [
                    {
                        oldContent: 'function test() {\n    console.log("hello");\n}',
                        newContent: 'function modified() {\n    console.log("world");\n}'
                    }
                ];
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.errors).to.be.empty;
                expect(result.updatedContent).to.match(/^\tfunction modified/);
                expect(result.updatedContent).to.include('\t\tconsole.log("world")');
            });

            it('should insert newContent unchanged for an exact match that starts at a deeper line', () => {
                const originalContent = 'def f(a,\n      b):\n    return a\n';
                const replacements: Replacement[] = [
                    { oldContent: '      b):\n    return a\n', newContent: '      b):\n    """Doc."""\n    return a\n' }
                ];
                const expectedContent = 'def f(a,\n      b):\n    """Doc."""\n    return a\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should keep lines shallower than the first line of an exact match', () => {
                const originalContent = 'class A:\n    def m(self):\n        return 1\n';
                const replacements: Replacement[] = [
                    { oldContent: '        return 1\n', newContent: '        return 1\n\n\ndef g():\n    pass\n' }
                ];
                const expectedContent = 'class A:\n    def m(self):\n        return 1\n\n\ndef g():\n    pass\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should keep trailing whitespace of an exact match replacement', () => {
                const originalContent = 's = """\nab  \n"""\n';
                const replacements: Replacement[] = [
                    { oldContent: 'ab  \n', newContent: 'ab  \ncd  \n' }
                ];
                const expectedContent = 's = """\nab  \ncd  \n"""\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should not convert spaces to tabs for an exact match in a tab-indented file', () => {
                const originalContent = '\tfoo()\n';
                const replacements: Replacement[] = [
                    { oldContent: '\tfoo()\n', newContent: '\tfoo(\n\t    x)\n' }
                ];
                const expectedContent = '\tfoo(\n\t    x)\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should insert newContent unchanged apart from line endings for a normalized line ending match', () => {
                const originalContent = 'class A:\r\n    def m(self):\r\n        return 1\r\n';
                const replacements: Replacement[] = [
                    { oldContent: '        return 1\n', newContent: '        return 1\n\ndef g():\n    pass\n' }
                ];
                const expectedContent = 'class A:\r\n    def m(self):\r\n        return 1\r\n\r\ndef g():\r\n    pass\r\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should keep lines shallower than the first line of an exact match when replacing multiple occurrences', () => {
                const originalContent = 'if a:\n    x()\nif b:\n    x()\n';
                const replacements: Replacement[] = [
                    { oldContent: '    x()\n', newContent: '    x()\ny()\n', multiple: true }
                ];
                const expectedContent = 'if a:\n    x()\ny()\nif b:\n    x()\ny()\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should not indent an exact match replacement whose first line is shallower than oldContent', () => {
                const originalContent = 'if x:\n    foo()\n';
                const replacements: Replacement[] = [
                    { oldContent: '    foo()\n', newContent: 'if y:\n    bar()\nbaz()\n' }
                ];
                const expectedContent = 'if x:\nif y:\n    bar()\nbaz()\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should not indent an exact match replacement that unwraps an indented block', () => {
                const originalContent = 'def f():\n    if x:\n        foo()\n    bar()\n';
                const replacements: Replacement[] = [
                    { oldContent: '    if x:\n        foo()\n', newContent: '    foo()\n' }
                ];
                const expectedContent = 'def f():\n    foo()\n    bar()\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should not indent an exact match replacement that unwraps a block at column 0', () => {
                const originalContent = 'if x:\n    a()\n    b()\nc()\n';
                const replacements: Replacement[] = [
                    { oldContent: 'if x:\n    a()\n    b()\n', newContent: 'a()\nb()\n' }
                ];
                const expectedContent = 'a()\nb()\nc()\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should not indent an exact match replacement that unwraps a try block', () => {
                const originalContent = 'function f() {\n    try {\n        go();\n    } catch {}\n}\n';
                const replacements: Replacement[] = [
                    { oldContent: '    try {\n        go();\n    } catch {}\n', newContent: '    go();\n' }
                ];
                const expectedContent = 'function f() {\n    go();\n}\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should not indent an exact match replacement that leaves out the deeper first lines of oldContent', () => {
                const originalContent = 'class A:\n    def m(self):\n        x = 1\n        print(x)\n\ndef g():\n    pass\n';
                const replacements: Replacement[] = [
                    { oldContent: '        print(x)\n\ndef g():\n', newContent: '\ndef g():\n' }
                ];
                const expectedContent = 'class A:\n    def m(self):\n        x = 1\n\ndef g():\n    pass\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should not indent an exact match replacement whose first line is new and as deep as the shallowest line of oldContent', () => {
                const originalContent = 'def f():\n    if x:\n        a()\n    return y\n';
                const replacements: Replacement[] = [
                    { oldContent: '        a()\n    return y\n', newContent: '    return z\n' }
                ];
                const expectedContent = 'def f():\n    if x:\n    return z\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should clear whitespace-only lines that are not in oldContent', () => {
                const originalContent = 'if x:\n    foo()\n    \n    bar()\n';
                const replacements: Replacement[] = [
                    { oldContent: '    foo()\n    \n    bar()\n', newContent: '    foo()\n    \n    bar()\n        \n    baz()\n' }
                ];
                const expectedContent = 'if x:\n    foo()\n    \n    bar()\n\n    baz()\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should re-indent an exact match that starts inside the indentation of a line', () => {
                const originalContent = 'if x:\n    foo()\n';
                const replacements: Replacement[] = [
                    { oldContent: '  foo()', newContent: '  foo()\n  bar()' }
                ];
                const expectedContent = 'if x:\n    foo()\n    bar()\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should re-indent an unindented exact match that starts after the indentation of a line', () => {
                const originalContent = 'if x:\n    foo()\n';
                const replacements: Replacement[] = [
                    { oldContent: 'foo()\n', newContent: 'foo()\nbar()\n' }
                ];
                const expectedContent = 'if x:\n    foo()\n    bar()\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should re-indent a normalized line ending match that starts inside the indentation of a line', () => {
                const originalContent = 'if x:\r\n    foo()\r\n';
                const replacements: Replacement[] = [
                    { oldContent: '  foo()\n', newContent: '  foo()\n  bar()\n' }
                ];
                const expectedContent = 'if x:\r\n    foo()\r\n    bar()\r\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should indent the lines added after an exact match that starts after the indentation of a line', () => {
                const originalContent = 'a:\n  b:\n      parent: Const\n      in: x\n';
                const replacements: Replacement[] = [
                    { oldContent: 'parent: Const', newContent: 'parent: Const\nremark: added' }
                ];
                const expectedContent = 'a:\n  b:\n      parent: Const\n      remark: added\n      in: x\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should keep the relative indentation of the lines added after an exact match that starts after the indentation of a line', () => {
                const originalContent = 'x:\n    key: 1\n';
                const replacements: Replacement[] = [
                    { oldContent: 'key: 1', newContent: 'key: 1\nobj:\n  inner: 2' }
                ];
                const expectedContent = 'x:\n    key: 1\n    obj:\n      inner: 2\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should keep lines added after an exact match that are already indented like the line of the match', () => {
                const originalContent = 'x:\n    key: 1\n';
                const replacements: Replacement[] = [
                    { oldContent: 'key: 1', newContent: 'key: 1\n    other: 2' }
                ];
                const expectedContent = 'x:\n    key: 1\n    other: 2\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should keep a dedenting line added after a single-line exact match if a line after it is as deep as the line of the match', () => {
                const originalContent = 'class A:\n    x = 1\n';
                const replacements: Replacement[] = [
                    { oldContent: 'x = 1', newContent: 'x = 1\n\ndef g():\n    pass' }
                ];
                const expectedContent = 'class A:\n    x = 1\n\ndef g():\n    pass\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should keep a dedenting line added after a single-line exact match if a line before it is indented like the line of the match', () => {
                const originalContent = 'class A:\n    x = 1\n';
                const replacements: Replacement[] = [
                    { oldContent: 'x = 1', newContent: 'x = 1\n    y = 2\n\ndef g():\n    pass' }
                ];
                const expectedContent = 'class A:\n    x = 1\n    y = 2\n\ndef g():\n    pass\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should keep a closing brace and the lines added after a single-line exact match that starts after the indentation of a line', () => {
                const originalContent = 'class A {\n    m() {\n        foo();\n    }\n}\n';
                const replacements: Replacement[] = [
                    { oldContent: 'foo();', newContent: 'foo();\n    }\n\n    n() {\n        bar();' }
                ];
                const expectedContent = 'class A {\n    m() {\n        foo();\n    }\n\n    n() {\n        bar();\n    }\n}\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should keep lines added after a single-line exact match if one of them is as deep as the line of the match, even if they are written relative to it', () => {
                const originalContent = 'root:\n  actor: X\n';
                const replacements: Replacement[] = [
                    { oldContent: 'actor: X', newContent: 'actor: X\nin:\n  a: 1' }
                ];
                const expectedContent = 'root:\n  actor: X\nin:\n  a: 1\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should indent each exact match that starts after the indentation of a line by the indentation of its line', () => {
                const originalContent = 'a:\n  k: v\n  b:\n      k: v\n';
                const replacements: Replacement[] = [
                    { oldContent: 'k: v', newContent: 'k: v\nz: 1', multiple: true }
                ];
                const expectedContent = 'a:\n  k: v\n  z: 1\n  b:\n      k: v\n      z: 1\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should indent the lines added after an exact match in a file with CRLF line endings', () => {
                const originalContent = 'a:\r\n    k: v\r\n';
                const replacements: Replacement[] = [
                    { oldContent: 'k: v', newContent: 'k: v\nz: 1' }
                ];
                const expectedContent = 'a:\r\n    k: v\r\n    z: 1\r\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should keep dedenting lines of an exact match whose first line starts after the indentation of a line', () => {
                const originalContent = 'def f():\n    return 1\n\ndef g():\n    pass\n';
                const replacements: Replacement[] = [
                    { oldContent: 'return 1\n\ndef g():', newContent: 'return 2\n\ndef g():' }
                ];
                const expectedContent = 'def f():\n    return 2\n\ndef g():\n    pass\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should keep a closing brace of an exact match whose first line starts after the indentation of a line', () => {
                const originalContent = 'class A {\n    m() {\n        foo();\n    }\n}\n';
                const replacements: Replacement[] = [
                    { oldContent: 'foo();\n    }', newContent: 'foo();\n        bar();\n    }' }
                ];
                const expectedContent = 'class A {\n    m() {\n        foo();\n        bar();\n    }\n}\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should keep the following lines of a multi-line exact match that starts after the indentation of a line', () => {
                const originalContent = 'class A:\n    def m(self):\n        return 1\n';
                const replacements: Replacement[] = [
                    { oldContent: 'def m(self):\n        return 1\n', newContent: 'def m(self):\n        return 2\n\ndef g():\n    pass\n' }
                ];
                const expectedContent = 'class A:\n    def m(self):\n        return 2\n\ndef g():\n    pass\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should keep whitespace other than spaces and tabs before an exact match', () => {
                const originalContent = 'a\n\u00a0\u00a0foo()\n\ffoo2()\n';
                const replacements: Replacement[] = [
                    { oldContent: 'foo()', newContent: 'bar()' }, { oldContent: 'foo2()', newContent: 'bar2()' }
                ];
                const expectedContent = 'a\n\u00a0\u00a0bar()\n\fbar2()\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should not extend an exact match to the line start over the end of the previous match', () => {
                const originalContent = 'x\n    x\n    ';
                const replacements: Replacement[] = [
                    { oldContent: 'x\n  ', newContent: 'Z\n  ', multiple: true }
                ];
                const expectedContent = 'Z\n    Z\n    ';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should not extend a whitespace-only exact match to the line start', () => {
                const originalContent = 'a  b\n  c';
                const replacements: Replacement[] = [
                    { oldContent: ' ', newContent: '_', multiple: true }
                ];
                const expectedContent = 'a__b\n__c';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should insert newContent unchanged for an exact match that starts after code on its line', () => {
                const originalContent = '    call(arg1);\n';
                const replacements: Replacement[] = [
                    { oldContent: 'arg1);', newContent: 'arg1,\narg2);' }
                ];
                const expectedContent = '    call(arg1,\narg2);\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should adjust the indentation of a single line trimmed match', () => {
                const originalContent = 'if x:\n    foo()\n';
                const replacements: Replacement[] = [
                    { oldContent: '\tfoo()', newContent: '\tfoo()\n\tif y:\n\t\tbar()' }
                ];
                const expectedContent = 'if x:\n    foo()\n    if y:\n        bar()\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should shift lines shallower than the first line of a fuzzy match by the indentation difference', () => {
                const originalContent = 'class A:\n    def m(self):\n        if x:\n            return 1\n        return 2\n';
                const replacements: Replacement[] = [
                    { oldContent: '    return 1\nreturn 2', newContent: '    return 1\nreturn 3' }
                ];
                const expectedContent = 'class A:\n    def m(self):\n        if x:\n            return 1\n        return 3\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should stop at column 0 when shifting a fuzzy match to the left', () => {
                const originalContent = 'x = 1\nif y:\n    z()\n';
                const replacements: Replacement[] = [
                    { oldContent: '    x = 1\n    if y:\n        z()', newContent: '  x = 2\n    if y:\n        z()' }
                ];
                const expectedContent = 'x = 2\nif y:\n    z()\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should keep trailing whitespace of a fuzzy match replacement', () => {
                const originalContent = '    a()\n    b()\n';
                const replacements: Replacement[] = [
                    { oldContent: 'a()\nb()', newContent: 'a()  \nc()' }
                ];
                const expectedContent = '    a()  \n    c()\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });
        });

        describe('Error handling improvements', () => {
            it('should truncate long content in error messages', () => {
                const longContent = 'a'.repeat(200);
                const originalContent = 'Some content';
                const replacements: Replacement[] = [
                    { oldContent: longContent, newContent: 'replacement' }
                ];
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.errors.length).to.equal(1);
                expect(result.errors[0].length).to.be.lessThan(250); // Error message should be truncated
                expect(result.errors[0]).to.include('...');
            });
        });

        describe('Complex scenarios', () => {
            it('should handle multiple replacements with different matching strategies', () => {
                const originalContent = 'Line 1\r\n    Line 2    \nLine 3\nExact match here';
                const replacements: Replacement[] = [
                    { oldContent: 'Line 1\nLine 2', newContent: 'Modified 1-2' }, // Line ending normalization
                    { oldContent: 'Line 3', newContent: 'Modified 3' }, // Trimmed match
                    { oldContent: 'Exact match here', newContent: 'Exact replaced' } // Exact match
                ];
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.errors).to.be.empty;
                expect(result.updatedContent).to.include('Modified 1-2');
                expect(result.updatedContent).to.include('Modified 3');
                expect(result.updatedContent).to.include('Exact replaced');
            });

            it('should handle code blocks with varying indentation', () => {
                const originalContent = `
class MyClass {
    constructor() {
        this.value = 42;
    }
    
    getValue() {
        return this.value;
    }
}`;
                const replacements: Replacement[] = [
                    {
                        oldContent: `getValue() {
return this.value;
}`,
                        newContent: `getValue() {
    console.log('Getting value');
    return this.value;
}`
                    }
                ];
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.errors).to.be.empty;
                expect(result.updatedContent).to.include("console.log('Getting value')");
                // Check that indentation is preserved
                expect(result.updatedContent).to.match(/    getValue\(\) \{[\r\n\s]*console\.log/);
            });

            it('should handle empty lines in multi-line matches', () => {
                const originalContent = 'function test() {\n\n    return true;\n\n}';
                const replacements: Replacement[] = [
                    {
                        oldContent: 'function test() {\n\nreturn true;\n\n}',
                        newContent: 'function test() {\n    return false;\n}'
                    }
                ];
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.errors).to.be.empty;
                expect(result.updatedContent).to.include('return false');
            });
        });

        describe('Multiple occurrences with fuzzy matching', () => {
            it('should handle multiple occurrences with fuzzy matching when multiple is true', () => {
                const originalContent = '    item1\n\n    item2\n\n    item1';
                const replacements: Replacement[] = [
                    { oldContent: 'item1', newContent: 'replaced', multiple: true }
                ];
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.errors).to.be.empty;
                expect(result.updatedContent.match(/replaced/g)).to.have.length(2);
            });

            it('should not replace overlapping fuzzy matches', () => {
                const originalContent = 'x\nx\nx\n';
                const replacements: Replacement[] = [
                    { oldContent: ' x\n x', newContent: 'y', multiple: true }
                ];
                const expectedContent = 'y\nx\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should report overlapping fuzzy matches as multiple occurrences', () => {
                const originalContent = 'x\nx\nx\n';
                const replacements: Replacement[] = [
                    { oldContent: ' x\n x', newContent: 'y' }
                ];
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(originalContent);
                expect(result.errors.some(err => err.includes('Multiple occurrences found'))).to.be.true;
            });

            it('should replace adjacent fuzzy matches when multiple is true', () => {
                const originalContent = 'x\nx\nx\nx\n';
                const replacements: Replacement[] = [
                    { oldContent: ' x\n x', newContent: 'y', multiple: true }
                ];
                const expectedContent = 'y\ny\n';
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(expectedContent);
                expect(result.errors).to.be.empty;
            });

            it('should detect multiple fuzzy matches and error when multiple is false', () => {
                const originalContent = '    function a() {}\n\n    function a() {}';
                const replacements: Replacement[] = [
                    { oldContent: 'function a() {}', newContent: 'function b() {}', multiple: false }
                ];
                const result = contentReplacer.applyReplacements(originalContent, replacements);
                expect(result.updatedContent).to.equal(originalContent);
                expect(result.errors.some(err => err.includes('Multiple occurrences found'))).to.be.true;
            });
        });
    });
});
