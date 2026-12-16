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

import { ToolRequest } from '@theia/ai-core';
import { expect } from 'chai';
import { condenseArguments, extractJsonStringField, getToolArgumentsLabel } from './toolcall-utils.js';

describe('extractJsonStringField', () => {
    describe('complete JSON', () => {
        it('should extract a string field from valid JSON', () => {
            const result = extractJsonStringField('{"path": "src/index.ts", "content": "hello"}', 'path');
            expect(result).to.equal('src/index.ts');
        });

        it('should extract a different field from valid JSON', () => {
            const result = extractJsonStringField('{"agentId": "coder", "prompt": "fix the bug"}', 'prompt');
            expect(result).to.equal('fix the bug');
        });

        it('should return undefined when field is not present in valid JSON', () => {
            const result = extractJsonStringField('{"name": "test"}', 'path');
            expect(result).to.be.undefined;
        });

        it('should return undefined when field value is not a string', () => {
            const result = extractJsonStringField('{"count": 42}', 'count');
            expect(result).to.be.undefined;
        });
    });

    describe('incomplete JSON (streaming)', () => {
        it('should extract field from JSON missing closing brace', () => {
            const result = extractJsonStringField('{"path": "src/index.ts"', 'path');
            expect(result).to.equal('src/index.ts');
        });

        it('should extract field from JSON with missing closing quote on value', () => {
            const result = extractJsonStringField('{"path": "src/index.ts', 'path');
            expect(result).to.equal('src/index.ts');
        });

        it('should extract partial value mid-stream', () => {
            const result = extractJsonStringField('{"command": "git st', 'command');
            expect(result).to.equal('git st');
        });

        it('should return empty string when only the key and opening quote are present', () => {
            const result = extractJsonStringField('{"path": "', 'path');
            expect(result).to.equal('');
        });

        it('should handle JSON without spaces around colon', () => {
            const result = extractJsonStringField('{"path":"src/utils.ts', 'path');
            expect(result).to.equal('src/utils.ts');
        });

        it('should extract first field when additional fields follow incomplete', () => {
            const result = extractJsonStringField('{"path": "src/index.ts", "content": "hel', 'path');
            expect(result).to.equal('src/index.ts');
        });

        it('should extract the second field from partial JSON', () => {
            const result = extractJsonStringField('{"agentId": "coder", "prompt": "fix the b', 'prompt');
            expect(result).to.equal('fix the b');
        });
    });

    describe('edge cases', () => {
        it('should return undefined for undefined input', () => {
            const result = extractJsonStringField(undefined, 'path');
            expect(result).to.be.undefined;
        });

        it('should return undefined for empty string input', () => {
            const result = extractJsonStringField('', 'path');
            expect(result).to.be.undefined;
        });

        it('should return undefined when field is not present in partial JSON', () => {
            const result = extractJsonStringField('{"other": "value', 'path');
            expect(result).to.be.undefined;
        });

        it('should return undefined for completely malformed input', () => {
            const result = extractJsonStringField('{path: value}', 'path');
            expect(result).to.be.undefined;
        });

        it('should return undefined for partial key only', () => {
            const result = extractJsonStringField('{"pat', 'path');
            expect(result).to.be.undefined;
        });

        it('should handle escaped quotes in complete JSON', () => {
            // With complete JSON, JSON.parse handles escapes correctly
            const result = extractJsonStringField('{"cmd": "echo \\"hello\\""}', 'cmd');
            expect(result).to.equal('echo "hello"');
        });

        it('should unescape escaped quotes in partial JSON', () => {
            const result = extractJsonStringField('{"cmd": "echo \\"hello', 'cmd');
            expect(result).to.equal('echo "hello');
        });
    });

    describe('parse/scan boundary', () => {
        it('should unescape via JSON.parse when complete JSON has trailing whitespace', () => {
            const result = extractJsonStringField('{"cmd": "echo \\"hello\\""}\n', 'cmd');
            expect(result).to.equal('echo "hello"');
        });

        it('should extract by scanning when JSON ends with a brace but is still incomplete', () => {
            const result = extractJsonStringField('{"path": "src/index.ts", "meta": {"x": "y"}', 'path');
            expect(result).to.equal('src/index.ts');
        });

        it('should return undefined for a complete array without the field', () => {
            const result = extractJsonStringField('[{"path": "src/index.ts"}]', 'other');
            expect(result).to.be.undefined;
        });

        it('should return undefined for an incomplete array, which has no top-level field', () => {
            const result = extractJsonStringField('[{"path": "src/index.ts"', 'path');
            expect(result).to.be.undefined;
        });
    });

    describe('top-level fields only (streaming)', () => {
        it('should ignore a matching key inside a nested object', () => {
            const result = extractJsonStringField('{"meta": {"path": "inner.ts"}, "path": "outer.ts', 'path');
            expect(result).to.equal('outer.ts');
        });

        it('should ignore a matching key inside a nested array of objects', () => {
            const result = extractJsonStringField('{"edits": [{"path": "inner.ts"}], "path": "outer.ts', 'path');
            expect(result).to.equal('outer.ts');
        });

        it('should ignore a matching key inside a string value', () => {
            const result = extractJsonStringField('{"content": "{\\"path\\": \\"inner.ts\\"}", "path": "outer.ts', 'path');
            expect(result).to.equal('outer.ts');
        });

        it('should return undefined when the field only occurs nested', () => {
            const result = extractJsonStringField('{"meta": {"path": "inner.ts"}, "content": "abc', 'path');
            expect(result).to.be.undefined;
        });

        it('should return undefined while a nested object is still streaming', () => {
            const result = extractJsonStringField('{"meta": {"path": "inner.ts', 'path');
            expect(result).to.be.undefined;
        });

        it('should return undefined when the top-level field is not a string', () => {
            const result = extractJsonStringField('{"path": 42, "content": "abc', 'path');
            expect(result).to.be.undefined;
        });

        it('should extract a field that follows a non-string top-level value', () => {
            const result = extractJsonStringField('{"line": 42, "path": "src/index.ts', 'path');
            expect(result).to.equal('src/index.ts');
        });

        it('should extract a field that follows a nested object', () => {
            const result = extractJsonStringField('{"meta": {"a": {"b": "c"}}, "path": "src/index.ts', 'path');
            expect(result).to.equal('src/index.ts');
        });

        it('should not match a key whose name merely ends with the field name', () => {
            const result = extractJsonStringField('{"filepath": "wrong.ts", "path": "right.ts', 'path');
            expect(result).to.equal('right.ts');
        });
    });

    describe('escapes in streaming values', () => {
        it('should not end the value at an escaped quote', () => {
            const result = extractJsonStringField('{"path": "a\\"b", "other": "x', 'path');
            expect(result).to.equal('a"b');
        });

        it('should unescape backslashes in a streaming Windows path', () => {
            const result = extractJsonStringField('{"path": "C:\\\\Users\\\\me', 'path');
            expect(result).to.equal('C:\\Users\\me');
        });

        it('should drop a trailing incomplete escape', () => {
            const result = extractJsonStringField('{"path": "a\\', 'path');
            expect(result).to.equal('a');
        });

        it('should drop a trailing incomplete unicode escape', () => {
            const result = extractJsonStringField('{"path": "a\\u00', 'path');
            expect(result).to.equal('a');
        });

        it('should keep a completed escaped backslash at the end of a streaming value', () => {
            const result = extractJsonStringField('{"path": "a\\\\', 'path');
            expect(result).to.equal('a\\');
        });

        it('should keep literal text that looks like an escape', () => {
            const result = extractJsonStringField('{"path": "a\\\\u0041', 'path');
            expect(result).to.equal('a\\u0041');
        });
    });

    describe('large streaming payloads', () => {
        it('should extract a field that follows a very large content value', () => {
            const content = 'x'.repeat(1_000_000);
            const result = extractJsonStringField(`{"content": "${content}", "path": "src/index.ts`, 'path');
            expect(result).to.equal('src/index.ts');
        });
    });

});

describe('condenseArguments', () => {

    it('returns undefined for empty object', () => {
        expect(condenseArguments('{}')).to.be.undefined;
    });

    it('returns undefined for whitespace-only string', () => {
        expect(condenseArguments('   ')).to.be.undefined;
    });

    it('returns undefined for empty string', () => {
        expect(condenseArguments('')).to.be.undefined;
    });

    it('returns the raw string (possibly truncated) for invalid JSON', () => {
        expect(condenseArguments('not valid json')).to.equal('not valid json');
        expect(condenseArguments('{invalid}')).to.equal('{invalid}');
    });

    it('returns the raw string without attempting JSON.parse while an arguments object is still streaming', () => {
        const originalParse = JSON.parse;
        let parseCalls = 0;
        JSON.parse = ((text: string, reviver?: Parameters<typeof originalParse>[1]) => {
            parseCalls++;
            return originalParse(text, reviver);
        }) as typeof JSON.parse;
        try {
            const streaming = '{"path": "src/index.ts", "content": "partial';
            expect(condenseArguments(streaming)).to.equal(streaming);
            expect(parseCalls).to.equal(0);
        } finally {
            JSON.parse = originalParse;
        }
    });

    it('condenses single string parameter as value only', () => {
        const result = condenseArguments('{"query": "search term"}');
        expect(result).to.equal('search term');
    });

    it('shows all key-value pairs for multiple parameters', () => {
        const result = condenseArguments('{"query": "search term", "limit": 10}');
        expect(result).to.equal('query: search term, limit: 10');
    });

    it('truncates long path value at 30 chars', () => {
        const longPath = '/very/long/file/path/to/something.ts';
        const result = condenseArguments(`{"path": "${longPath}"}`);
        expect(result).to.equal('/very/long/file/path/to/someth\u2026');
    });

    it('shows all key-value pairs for multiple parameters', () => {
        const result = condenseArguments('{"path": "/some/path", "mode": "read"}');
        expect(result).to.equal('path: /some/path, mode: read');
    });

    it('shows {\u2026} for single nested object param', () => {
        const result = condenseArguments('{"config": {"nested": true}}');
        expect(result).to.equal('{\u2026}');
    });

    it('renders primitive array values inline for single array param', () => {
        const result = condenseArguments('{"items": [1, 2, 3]}');
        expect(result).to.equal('1, 2, 3');
    });

    it('still shows [\u2026] for arrays containing objects', () => {
        const result = condenseArguments('{"items": [{"a": 1}, {"b": 2}]}');
        expect(result).to.equal('[\u2026]');
    });

    it('shows number value only for single param', () => {
        const result = condenseArguments('{"count": 42}');
        expect(result).to.equal('42');
    });

    it('shows boolean value only for single param', () => {
        const result = condenseArguments('{"enabled": true}');
        expect(result).to.equal('true');
    });

    it('shows null value only for single param', () => {
        const result = condenseArguments('{"value": null}');
        expect(result).to.equal('null');
    });

    it('shows all key-value pairs for multiple mixed parameters', () => {
        const result = condenseArguments('{"config": {"nested": true}, "debug": true}');
        expect(result).to.equal('config: {\u2026}, debug: true');
    });

    it('shows all key-value pairs for multiple short parameters', () => {
        const result = condenseArguments('{"a": "1", "b": "2"}');
        expect(result).to.equal('a: 1, b: 2');
    });

    it('truncates total output exceeding 80 chars with \u2026', () => {
        const veryLongPath = '/this/is/a/very/long/path/that/exceeds/eighty/characters/total/length/somefile.ts';
        const result = condenseArguments(`{"path": "${veryLongPath}"}`);
        expect(result).to.not.be.undefined;
        expect(result!.length).to.be.at.most(81);
        expect(result!.endsWith('\u2026')).to.be.true;
    });

    it('truncates string values longer than 30 chars', () => {
        const longValue = 'abcdefghijklmnopqrstuvwxyz12345678';
        const result = condenseArguments(`{"key": "${longValue}"}`);
        expect(result).to.equal('abcdefghijklmnopqrstuvwxyz1234\u2026');
    });

    it('handles top-level array', () => {
        const result = condenseArguments('[1, 2, 3]');
        expect(result).to.equal('[1,2,3]');
    });

    it('handles top-level string', () => {
        const result = condenseArguments('"hello"');
        expect(result).to.equal('"hello"');
    });

    it('handles top-level number', () => {
        const result = condenseArguments('42');
        expect(result).to.equal('42');
    });

    it('truncates long top-level array', () => {
        const longArray = JSON.stringify(Array(50).fill('item'));
        const result = condenseArguments(longArray);
        expect(result).to.not.be.undefined;
        expect(result!.length).to.be.at.most(81);
        expect(result!.endsWith('\u2026')).to.be.true;
    });

});

describe('getToolArgumentsLabel', () => {

    function toolRequest(getArgumentsShortLabel: ToolRequest['getArgumentsShortLabel']): ToolRequest {
        return { id: 'tool', name: 'tool', parameters: { type: 'object', properties: {} }, handler: async () => '', getArgumentsShortLabel };
    }

    it('returns undefined for empty arguments', () => {
        expect(getToolArgumentsLabel(undefined)).to.be.undefined;
        expect(getToolArgumentsLabel(' ')).to.be.undefined;
        expect(getToolArgumentsLabel('{}', toolRequest(() => ({ label: 'label', hasMore: false })))).to.be.undefined;
    });

    it('uses the short label of the tool and marks that there are more arguments', () => {
        expect(getToolArgumentsLabel('{"file": "a.ts"}', toolRequest(() => ({ label: 'a.ts', hasMore: false })))).to.equal('a.ts');
        expect(getToolArgumentsLabel('{"file": "a.ts", "line": 3}', toolRequest(() => ({ label: 'a.ts', hasMore: true })))).to.equal('a.ts …');
    });

    it('condenses the arguments without a short label or if the short label fails', () => {
        expect(getToolArgumentsLabel('{"file": "a.ts"}')).to.equal('a.ts');
        expect(getToolArgumentsLabel('{"file": "a.ts"}', toolRequest(() => undefined))).to.equal('a.ts');
        expect(getToolArgumentsLabel('{"file": "a.ts"}', toolRequest(() => { throw new Error('incomplete'); }))).to.equal('a.ts');
    });
});
