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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';

let disableJSDOM = enableJSDOM();

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import { ToolCallChatResponseContent } from '@theia/ai-chat/lib/common';
import { ToolConfirmationMode } from '@theia/ai-chat/lib/common/chat-tool-preferences';
import { ToolConfirmationManager } from '@theia/ai-chat/lib/browser/chat-tool-preference-bindings';
import { ToolInvocationRegistry } from '@theia/ai-core';
import { HoverRequest, HoverService, KeybindingRegistry, OpenerService } from '@theia/core/lib/browser';
import { ReactNode } from '@theia/core/shared/react';
import { flushSync } from '@theia/core/shared/react-dom';
import { createRoot, Root } from '@theia/core/shared/react-dom/client';
import { ResponseNode } from '../chat-tree-view/index.js';
import { ToolCallPartRenderer } from './toolcall-part-renderer.js';
import { formatArgsForTooltip } from './toolcall-utils.js';

disableJSDOM();

describe('formatArgsForTooltip', () => {

    it('renders short single-line args as inline code', () => {
        const args = JSON.stringify({ path: 'test.ts' });
        const result = formatArgsForTooltip(args);
        expect(result.value).to.contain('**path:** `test.ts`');
        expect(result.value).to.not.contain('```');
    });

    it('renders long single-line string as inline code (no newlines)', () => {
        const longPath = 'src/browser/chat-response-renderer/toolcall-utils.ts';
        const args = JSON.stringify({ path: longPath });
        const result = formatArgsForTooltip(args);
        expect(result.value).to.contain(`**path:** \`${longPath}\``);
        expect(result.value).to.not.contain('```');
    });

    it('renders multi-line string as code block', () => {
        const multiLine = 'line one\nline two\nline three';
        const args = JSON.stringify({ content: multiLine });
        const result = formatArgsForTooltip(args);
        expect(result.value).to.contain('**content:**');
        expect(result.value).to.contain('```\n');
        expect(result.value).to.contain(multiLine);
    });

    it('renders JSON object value as code block (serialization produces newlines)', () => {
        const args = JSON.stringify({ config: { nested: true, key: 'value' } });
        const result = formatArgsForTooltip(args);
        expect(result.value).to.contain('**config:**');
        expect(result.value).to.contain('```');
    });

    it('renders array value as code block (serialization produces newlines)', () => {
        const bigArray = Array.from({ length: 5 }, (_, i) => i);
        const args = JSON.stringify({ data: bigArray });
        const result = formatArgsForTooltip(args);
        expect(result.value).to.contain('**data:**');
        expect(result.value).to.contain('```');
    });

    it('renders simple non-string values as inline code (no code blocks)', () => {
        const args = '{"count": 42, "enabled": true, "value": null}';
        const result = formatArgsForTooltip(args);
        expect(result.value).to.contain('**count:** `42`');
        expect(result.value).to.contain('**enabled:** `true`');
        expect(result.value).to.contain('**value:** `null`');
        expect(result.value).to.not.contain('```');
    });

    it('renders mixed single-line and multi-line values correctly', () => {
        const args = JSON.stringify({ path: 'test.ts', content: 'line1\nline2' });
        const result = formatArgsForTooltip(args);
        expect(result.value).to.contain('**path:** `test.ts`');
        expect(result.value).to.contain('**content:**');
        expect(result.value).to.contain('```');
    });

    it('falls back to code block for short unparseable JSON', () => {
        const invalidJson = 'not json at all';
        const result = formatArgsForTooltip(invalidJson);
        expect(result.value).to.contain('```');
        expect(result.value).to.contain('not json at all');
    });

    it('falls back to code block for multi-line unparseable JSON', () => {
        const invalidJson = 'not json\nat all';
        const result = formatArgsForTooltip(invalidJson);
        expect(result.value).to.contain('```');
        expect(result.value).to.contain(invalidJson);
    });

    it('handles top-level non-object parsed value as code block', () => {
        const longString = '"a string that is longer than fifty characters total and keeps going"';
        expect(longString.length).to.be.greaterThan(50);
        const result = formatArgsForTooltip(longString);
        expect(result.value).to.contain('```');
        expect(result.value).to.contain('a string that is longer than fifty characters total and keeps going');
    });

    it('handles top-level array as code block (serialization produces newlines)', () => {
        const args = JSON.stringify([1, 2, 3]);
        const result = formatArgsForTooltip(args);
        expect(result.value).to.contain('```');
    });

    it('separates top-level entries with horizontal rules', () => {
        const args = JSON.stringify({ path: 'test.ts', enabled: true });
        const result = formatArgsForTooltip(args);
        expect(result.value).to.contain('---');
    });

    it('renders primitive array as JSON code block', () => {
        const args = JSON.stringify({ tags: ['a', 'b', 'c'] });
        const result = formatArgsForTooltip(args);
        expect(result.value).to.contain('**tags:**');
        expect(result.value).to.contain('```');
        expect(result.value).to.contain('"a"');
        expect(result.value).to.contain('"b"');
    });

    it('expands array of objects with string values into sections', () => {
        const args = JSON.stringify({
            replacements: [
                { oldContent: 'line one\nline two', newContent: 'line three\nline four' }
            ]
        });
        const result = formatArgsForTooltip(args);
        expect(result.value).to.contain('**oldContent:**');
        expect(result.value).to.contain('**newContent:**');
        expect(result.value).to.contain('line one\nline two');
        expect(result.value).to.contain('line three\nline four');
    });

    it('renders short strings as code blocks inside array items', () => {
        const args = JSON.stringify({
            replacements: [
                { oldContent: '// 2024', newContent: '// 2025' }
            ]
        });
        const result = formatArgsForTooltip(args);
        expect(result.value).to.contain('**oldContent:**');
        expect(result.value).to.contain('**newContent:**');
        expect(result.value).to.contain('// 2024');
        expect(result.value).to.contain('// 2025');
        // Both values should be in code blocks, not inline code
        const codeBlockCount = (result.value.match(/```/g) || []).length;
        expect(codeBlockCount).to.be.greaterThanOrEqual(4); // 2 code blocks = 4 fences
    });

    it('numbers array items when there are multiple', () => {
        const args = JSON.stringify({
            replacements: [
                { old: 'aaa\nbbb', new: 'ccc\nddd' },
                { old: 'eee\nfff', new: 'ggg\nhhh' }
            ]
        });
        const result = formatArgsForTooltip(args);
        expect(result.value).to.contain('\\[0\\]');
        expect(result.value).to.contain('\\[1\\]');
    });

});

/**
 * Test-only subclass that exposes the protected `renderResult` method and
 * accepts a minimal `OpenerService` stub. `renderResult` only references the
 * opener service indirectly through `<MarkdownRender>`, and the React tree is
 * never mounted in these unit tests, so an empty stub is sufficient.
 */
class TestableToolCallPartRenderer extends ToolCallPartRenderer {
    constructor() {
        super();
        this.openerService = {} as OpenerService;
    }
    callRenderResult(response: ToolCallChatResponseContent): ReactNode {
        return this.renderResult(response);
    }
}

interface RenderedNode {
    type: string;
    props: { children?: unknown; className?: string };
}

describe('ToolCallPartRenderer.renderResult', () => {

    function renderResult(result: unknown): RenderedNode | undefined {
        const renderer = new TestableToolCallPartRenderer();
        const response = { kind: 'toolCall', result } as unknown as ToolCallChatResponseContent;
        return renderer.callRenderResult(response) as RenderedNode | undefined;
    }

    it('returns undefined for an undefined result', () => {
        expect(renderResult(undefined)).to.be.undefined;
    });

    it('returns undefined for an empty-string result (falsy after tryParse)', () => {
        expect(renderResult('')).to.be.undefined;
    });

    it('renders primitive numeric result via <pre>{String(result)}</pre>', () => {
        const node = renderResult(42)!;
        expect(node.type).to.equal('pre');
        expect(node.props.children).to.equal('42');
    });

    it('renders unparseable string result via <pre>{String(result)}</pre>', () => {
        const node = renderResult('not json at all')!;
        expect(node.type).to.equal('pre');
        expect(node.props.children).to.equal('not json at all');
    });

    it('renders proper ToolCallContent (array) via the response-content branch', () => {
        const node = renderResult({ content: [{ type: 'text', text: 'hello' }] })!;
        expect(node.type).to.equal('div');
        expect(node.props.className).to.equal('theia-toolCall-response-content');
    });

    it('renders ToolCallContent that arrived as a JSON string via the response-content branch', () => {
        const node = renderResult(JSON.stringify({ content: [{ type: 'text', text: 'hello' }] }))!;
        expect(node.type).to.equal('div');
        expect(node.props.className).to.equal('theia-toolCall-response-content');
    });

    // Regression: an object whose `content` field is not an array must not crash.
    // This is the exact shape produced by `getWorkspaceFileList` (after multi-root
    // support landed in v1.72.0) when a workspace entry happens to be literally
    // named "content" (e.g. Hugo sites).
    it('falls back to <pre>JSON</pre> when result has a non-array "content" key (regression)', () => {
        const result = {
            '.devcontainer': 'directory',
            'config.yaml': 'file',
            'content': 'directory',
            'go.mod': 'file'
        };
        const node = renderResult(result)!;
        expect(node.type).to.equal('pre');
        expect(node.props.children).to.equal(JSON.stringify(result, undefined, 2));
    });

    it('falls back to <pre>JSON</pre> when content is a string (regression)', () => {
        const result = { content: 'directory' };
        const node = renderResult(result)!;
        expect(node.type).to.equal('pre');
        expect(node.props.children).to.equal(JSON.stringify(result, undefined, 2));
    });

    it('falls back to <pre>JSON</pre> when content is an object (regression)', () => {
        const result = { content: { nested: true } };
        const node = renderResult(result)!;
        expect(node.type).to.equal('pre');
        expect(node.props.children).to.equal(JSON.stringify(result, undefined, 2));
    });

    it('falls back to <pre>JSON</pre> when content is a number (regression)', () => {
        const result = { content: 42 };
        const node = renderResult(result)!;
        expect(node.type).to.equal('pre');
        expect(node.props.children).to.equal(JSON.stringify(result, undefined, 2));
    });

    it('falls back to <pre>JSON</pre> for JSON-string result whose parsed object has a non-array content key (regression)', () => {
        // Byte-for-byte shape persisted by getWorkspaceFileList for a Hugo workspace.
        const raw = '{".devcontainer":"directory","config.yaml":"file","content":"directory","go.mod":"file"}';
        const node = renderResult(raw)!;
        expect(node.type).to.equal('pre');
        // The fallback stringifies the *parsed* object, not the original string.
        expect(node.props.children).to.equal(JSON.stringify(JSON.parse(raw), undefined, 2));
    });

    it('falls back to <pre>JSON</pre> for plain objects without a content key', () => {
        const result = { files: [] };
        const node = renderResult(result)!;
        expect(node.type).to.equal('pre');
        expect(node.props.children).to.equal(JSON.stringify(result, undefined, 2));
    });

    it('falls back to <pre>JSON</pre> for top-level array results', () => {
        const result = [{ file: 'a', matches: [] }];
        const node = renderResult(result)!;
        expect(node.type).to.equal('pre');
        expect(node.props.children).to.equal(JSON.stringify(result, undefined, 2));
    });

});

describe('ToolCallPartRenderer arguments tooltip', () => {
    let container: HTMLElement;
    let root: Root;
    let requests: HoverRequest[];

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    beforeEach(() => {
        requests = [];
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        root.unmount();
        document.body.removeChild(container);
    });

    it('anchors the tooltip of a finished call to the inline label, not the full-width summary', () => {
        const renderer = new ToolCallPartRenderer();
        Object.assign(renderer, {
            hoverService: { requestHover: (request: HoverRequest) => requests.push(request) } as unknown as HoverService,
            openerService: {} as OpenerService,
            toolInvocationRegistry: { getFunction: () => undefined } as unknown as ToolInvocationRegistry,
            toolConfirmationManager: { getConfirmationMode: () => ToolConfirmationMode.ALWAYS_ALLOW } as unknown as ToolConfirmationManager,
            keybindingRegistry: { getKeybindingsForCommand: () => [] } as unknown as KeybindingRegistry
        });
        const response = {
            kind: 'toolCall',
            name: 'searchInWorkspace',
            arguments: JSON.stringify({ query: 'hover', useRegExp: false, fileExtensions: ['ts'] }),
            finished: true,
            confirm: () => { }
        } as unknown as ToolCallChatResponseContent;
        const parentNode = { sessionId: 'session', response: { isCanceled: false } } as unknown as ResponseNode;
        flushSync(() => root.render(renderer.render(response, parentNode)));
        const summary = container.querySelector('summary')!;

        container.querySelector('.theia-toolCall-args-label')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));

        expect(requests).to.have.lengthOf(1);
        const target = requests[0].target;
        expect(target).to.not.equal(summary);
        expect(target.tagName).to.equal('SPAN');
        expect(target.parentElement).to.equal(summary);
        expect(target.textContent).to.contain('searchInWorkspace');
    });

});
