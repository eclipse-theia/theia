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

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
const disableJSDOM = enableJSDOM();
// xterm.js (pulled in transitively via plugin-ext from VSXExtensionsModel) calls
// HTMLCanvasElement.prototype.getContext at module-load time. JSDOM's default impl
// throws 'Not implemented' without the optional `canvas` package; replace it with a
// no-op so the module graph evaluates. The tests below never render xterm itself.
const canvasProto = (globalThis as { HTMLCanvasElement?: { prototype: { getContext?: unknown } } }).HTMLCanvasElement?.prototype;
if (canvasProto) {
    canvasProto.getContext = () => undefined;
}
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }

import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { Emitter, ILogger } from '@theia/core';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { FuzzySearch } from '@theia/core/lib/common/fuzzy-search';
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { TreeElement } from '@theia/core/lib/browser/source-tree';
import { VSXExtensionsModel } from './vsx-extensions-model.js';
import { VSXExtensionsSearchModel } from './vsx-extensions-search-model.js';
import { VSXExtensionsSource, VSXExtensionsSourceOptions } from './vsx-extensions-source.js';
import { ExtensionsSourceContribution, SearchResult } from './extensions-source-contribution.js';

after(() => disableJSDOM());

/**
 * Minimal contribution stub: yields a fixed set of search results. The element is
 * tagged with `id` so we can assert ordering after the fuzzy ranker has run.
 */
class StubContribution implements ExtensionsSourceContribution {
    readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange = this.onDidChangeEmitter.event;
    constructor(
        readonly type: string,
        readonly displayName: string,
        readonly searchToken: string,
        private readonly results: SearchResult[],
        readonly priority = 0
    ) { }
    resolveSearchResults(): Iterable<SearchResult> {
        return this.results;
    }
}

/** Minimal contribution stub for the section modes (installed / built-in / recommended). */
class StubSectionContribution implements ExtensionsSourceContribution {
    readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange = this.onDidChangeEmitter.event;
    constructor(
        readonly type: string,
        readonly displayName: string,
        readonly searchToken: string,
        private readonly installed: () => Promise<Iterable<TreeElement>>,
        readonly priority = 0
    ) { }
    resolveInstalled(): Promise<Iterable<TreeElement>> {
        return this.installed();
    }
}

interface TaggedElement extends TreeElement {
    readonly id: string;
}

function makeElement(id: string): TaggedElement {
    return { id, render: () => undefined };
}

function makeResult(id: string, searchableText: string): SearchResult {
    const element: TaggedElement = { id, render: () => undefined };
    return { element, searchableText };
}

class StubPreferenceService {
    public verifiedOnly: boolean = false;
    get<T>(key: string, defaultValue?: T): T | undefined {
        if (key === 'extensions.onlyShowVerifiedExtensions') {
            return this.verifiedOnly as unknown as T;
        }
        return defaultValue;
    }
}

function buildSource(contributions: ExtensionsSourceContribution[], query: string, sectionId = VSXExtensionsSourceOptions.SEARCH_RESULT): VSXExtensionsSource {
    const container = new Container();
    container.bind(ILogger).toConstantValue(new MockLogger());
    container.bind(VSXExtensionsSourceOptions).toConstantValue({ id: sectionId });
    container.bind(VSXExtensionsModel).toConstantValue({
        onDidChange: new Emitter<void>().event
    } as unknown as VSXExtensionsModel);
    const provider: ContributionProvider<ExtensionsSourceContribution> = { getContributions: () => contributions };
    container.bind(ContributionProvider).toConstantValue(provider).whenTargetNamed(ExtensionsSourceContribution);
    container.bind(VSXExtensionsSearchModel).toSelf().inSingletonScope();
    container.bind(PreferenceService).toConstantValue(new StubPreferenceService() as unknown as PreferenceService);
    container.bind(FuzzySearch).toSelf().inSingletonScope();
    container.bind(VSXExtensionsSource).toSelf().inSingletonScope();
    container.get(VSXExtensionsSearchModel).query = query;
    return container.get(VSXExtensionsSource);
}

describe('VSXExtensionsSource.collectSearchResults', () => {

    it('passes hits through unranked when the query is empty', async () => {
        const contribution = new StubContribution('extension', 'Extensions', '@extensions', [
            makeResult('a', 'alpha'),
            makeResult('b', 'beta')
        ]);
        const source = buildSource([contribution], '');

        const elements = [...(await source.getElements())] as TaggedElement[];

        expect(elements.map(e => e.id)).to.deep.equal(['a', 'b']);
    });

    it('passes hits through unranked when there is only one result, regardless of query', async () => {
        const contribution = new StubContribution('extension', 'Extensions', '@extensions', [
            makeResult('only', 'unrelated text')
        ]);
        const source = buildSource([contribution], 'something');

        const elements = [...(await source.getElements())] as TaggedElement[];

        expect(elements.map(e => e.id)).to.deep.equal(['only']);
    });

    it('re-ranks hits from multiple contributions globally so the best match for the query surfaces first', async () => {
        // First contribution exposes a weak match for "git"; second contribution exposes
        // a much better match. Without global ranking the weak match would win simply
        // because it came from the earlier contribution.
        const weak = new StubContribution('extension', 'Extensions', '@extensions', [
            makeResult('weakly-related', 'configuration tool that integrates with git pipelines')
        ]);
        const strong = new StubContribution('mcp-server', 'MCP Servers', '@mcp', [
            makeResult('strong-match', 'git')
        ], 100);
        const source = buildSource([weak, strong], 'git');

        const elements = [...(await source.getElements())] as TaggedElement[];

        expect(elements[0].id).to.equal('strong-match');
    });

    it('drops hits whose searchableText does not match the query at all', async () => {
        const contribution = new StubContribution('extension', 'Extensions', '@extensions', [
            makeResult('matches', 'git client'),
            makeResult('nope', 'totally unrelated content')
        ]);
        const source = buildSource([contribution], 'git');

        const elements = [...(await source.getElements())] as TaggedElement[];

        expect(elements.map(e => e.id)).to.deep.equal(['matches']);
    });

    it('filters search results down to the contributions whose @-tokens appear in the query, ignoring the tokens themselves as search text', async () => {
        // `@mcp` in the query restricts results to the MCP contribution; the token itself must
        // not be treated as search text (otherwise the MCP entry's text wouldn't match it).
        const extensions = new StubContribution('extension', 'Extensions', '@extensions', [
            makeResult('ext-1', 'a great extension')
        ]);
        const mcp = new StubContribution('mcp-server', 'MCP Servers', '@mcp', [
            makeResult('mcp-1', 'a useful mcp server')
        ], 100);

        const source = buildSource([extensions, mcp], '@mcp');

        const elements = [...(await source.getElements())] as TaggedElement[];

        expect(elements.map(e => e.id)).to.deep.equal(['mcp-1']);
    });

    it('keeps the hits of the other contributions when one rejects', async () => {
        const failing = new StubContribution('extension', 'Extensions', '@extensions', []);
        failing.resolveSearchResults = () => { throw new Error('registry unreachable'); };
        const working = new StubContribution('mcp-server', 'MCP Servers', '@mcp', [
            makeResult('mcp-1', 'alpha')
        ], 100);

        const source = buildSource([failing, working], '');

        const elements = [...(await source.getElements())] as TaggedElement[];

        expect(elements.map(e => e.id)).to.deep.equal(['mcp-1']);
    });

    it('composes @-tokens, including multiple type tokens', async () => {
        const extensions = new StubContribution('extension', 'Extensions', '@extensions', [
            makeResult('ext-1', 'ext alpha')
        ]);
        const mcp = new StubContribution('mcp-server', 'MCP Servers', '@mcp', [
            makeResult('mcp-1', 'mcp alpha')
        ], 100);
        const skill = new StubContribution('skill', 'Skills', '@skills', [
            makeResult('skill-1', 'skill alpha')
        ], 200);

        const source = buildSource([extensions, mcp, skill], '@mcp @skills');

        const elements = [...(await source.getElements())] as TaggedElement[];

        expect(elements.map(e => e.id).sort()).to.deep.equal(['mcp-1', 'skill-1']);
    });
});

describe('VSXExtensionsSource section entries', () => {

    it('keeps the entries of the other contributions when one rejects', async () => {
        const failing = new StubSectionContribution('extension', 'Extensions', '@extensions', () => Promise.reject(new Error('registry unreachable')));
        const working = new StubSectionContribution('mcp-server', 'MCP Servers', '@mcp', async () => [makeElement('mcp-1')], 100);

        const source = buildSource([failing, working], '', VSXExtensionsSourceOptions.INSTALLED);

        const elements = [...(await source.getElements())] as TaggedElement[];

        expect(elements.map(e => e.id)).to.deep.equal(['mcp-1']);
    });

    it('resolves the contributions concurrently, in priority order', async () => {
        let markSecondStarted: () => void = () => { };
        const secondStarted = new Promise<void>(resolve => { markSecondStarted = resolve; });
        // The first contribution only completes once the second one has started, so this test times
        // out if the section resolves its contributions one after the other.
        const first = new StubSectionContribution('extension', 'Extensions', '@extensions', async () => {
            await secondStarted;
            return [makeElement('first')];
        });
        const second = new StubSectionContribution('mcp-server', 'MCP Servers', '@mcp', async () => {
            markSecondStarted();
            return [makeElement('second')];
        }, 100);

        const source = buildSource([first, second], '', VSXExtensionsSourceOptions.INSTALLED);

        const elements = [...(await source.getElements())] as TaggedElement[];

        expect(elements.map(e => e.id)).to.deep.equal(['first', 'second']);
    });

    it('resolves the outdated section from resolveOutdated', async () => {
        const outdated: ExtensionsSourceContribution = {
            type: 'extension',
            displayName: 'Extensions',
            searchToken: '@extensions',
            onDidChange: new Emitter<void>().event,
            resolveOutdated: () => [makeElement('a.b')]
        };

        const source = buildSource([outdated], '', VSXExtensionsSourceOptions.OUTDATED);

        const elements = [...(await source.getElements())] as TaggedElement[];

        expect(VSXExtensionsSourceOptions.OUTDATED).to.equal('outdated');
        expect(elements.map(e => e.id)).to.deep.equal(['a.b']);
    });

    it('skips contributions without resolveOutdated', async () => {
        const withoutOutdated = new StubSectionContribution('mcp-server', 'MCP Servers', '@mcp', async () => [makeElement('installed-only')]);
        const outdated: ExtensionsSourceContribution = {
            type: 'extension',
            displayName: 'Extensions',
            searchToken: '@extensions',
            onDidChange: new Emitter<void>().event,
            resolveOutdated: () => [makeElement('a.b')]
        };

        const source = buildSource([withoutOutdated, outdated], '', VSXExtensionsSourceOptions.OUTDATED);

        const elements = [...(await source.getElements())] as TaggedElement[];

        expect(elements.map(e => e.id)).to.deep.equal(['a.b']);
    });
});
