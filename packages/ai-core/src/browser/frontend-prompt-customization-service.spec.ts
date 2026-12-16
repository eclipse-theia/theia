// *****************************************************************************
// Copyright (C) 2025 EclipseSource and others.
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

import 'reflect-metadata';

import { expect } from 'chai';
import { dump } from 'js-yaml';
import URI from '@theia/core/lib/common/uri';
import { FileChange, FileChangesEvent, FileChangeType } from '@theia/filesystem/lib/common/files';
import { parseTemplateWithMetadata, ParsedTemplate } from './prompttemplate-parser.js';
import {
    CustomizationSource, DefaultPromptFragmentCustomizationService, CUSTOM_AGENTS_DIRECTORY, CUSTOM_AGENT_FILE_NAME
} from './frontend-prompt-customization-service.js';

disableJSDOM();

describe('Prompt Template Parser', () => {

    describe('YAML Front Matter Parsing', () => {
        it('extracts YAML front matter correctly', () => {
            const fileContent = `---
isCommand: true
commandName: hello
commandDescription: Say hello
commandArgumentHint: <name>
commandAgents:
  - Universal
  - Agent2
---
Template content here`;

            const result: ParsedTemplate = parseTemplateWithMetadata(fileContent);

            expect(result.template).to.equal('Template content here');
            expect(result.metadata).to.not.be.undefined;
            expect(result.metadata?.isCommand).to.be.true;
            expect(result.metadata?.commandName).to.equal('hello');
            expect(result.metadata?.commandDescription).to.equal('Say hello');
            expect(result.metadata?.commandArgumentHint).to.equal('<name>');
            expect(result.metadata?.commandAgents).to.deep.equal(['Universal', 'Agent2']);
        });

        it('returns template without front matter when none exists', () => {
            const fileContent = 'Just a regular template';

            const result: ParsedTemplate = parseTemplateWithMetadata(fileContent);

            expect(result.template).to.equal('Just a regular template');
            expect(result.metadata).to.be.undefined;
        });

        it('handles missing front matter gracefully', () => {
            const fileContent = `---
This is not valid YAML front matter
Template content`;

            const result: ParsedTemplate = parseTemplateWithMetadata(fileContent);

            // Should return content as-is when front matter is invalid
            expect(result.template).to.equal(fileContent);
        });

        it('handles invalid YAML gracefully', () => {
            const fileContent = `---
isCommand: true
commandName: [unclosed array
---
Template content`;

            const result: ParsedTemplate = parseTemplateWithMetadata(fileContent);

            // Should return template without metadata on parse error
            expect(result.template).to.equal(fileContent);
            expect(result.metadata).to.be.undefined;
        });

        it('validates command metadata types', () => {
            const fileContent = `---
isCommand: "true"
commandName: 123
commandDescription: valid
commandArgumentHint: <arg>
commandAgents: "not-an-array"
---
Template`;

            const result: ParsedTemplate = parseTemplateWithMetadata(fileContent);

            expect(result.template).to.equal('Template');
            expect(result.metadata?.isCommand).to.be.undefined; // Wrong type
            expect(result.metadata?.commandName).to.be.undefined; // Wrong type
            expect(result.metadata?.commandDescription).to.equal('valid');
            expect(result.metadata?.commandArgumentHint).to.equal('<arg>');
            expect(result.metadata?.commandAgents).to.be.undefined; // Wrong type
        });

        it('filters commandAgents to strings only', () => {
            const fileContent = `---
commandAgents:
  - ValidAgent
  - 123
  - AnotherValid
  - true
  - LastValid
---
Template`;

            const result: ParsedTemplate = parseTemplateWithMetadata(fileContent);

            expect(result.metadata?.commandAgents).to.deep.equal(['ValidAgent', 'AnotherValid', 'LastValid']);
        });

        it('handles partial metadata fields', () => {
            const fileContent = `---
isCommand: true
commandName: test
---
Template content`;

            const result: ParsedTemplate = parseTemplateWithMetadata(fileContent);

            expect(result.template).to.equal('Template content');
            expect(result.metadata?.isCommand).to.be.true;
            expect(result.metadata?.commandName).to.equal('test');
            expect(result.metadata?.commandDescription).to.be.undefined;
            expect(result.metadata?.commandArgumentHint).to.be.undefined;
            expect(result.metadata?.commandAgents).to.be.undefined;
        });

        it('preserves template content with special characters', () => {
            const fileContent = `---
isCommand: true
---
Template with $ARGUMENTS and {{variable}} and ~{function}`;

            const result: ParsedTemplate = parseTemplateWithMetadata(fileContent);

            expect(result.template).to.equal('Template with $ARGUMENTS and {{variable}} and ~{function}');
            expect(result.metadata?.isCommand).to.be.true;
        });

        it('extracts name and description from front matter', () => {
            const fileContent = `---
name: My Fragment
description: A helpful description of this fragment
---
Template content`;

            const result: ParsedTemplate = parseTemplateWithMetadata(fileContent);

            expect(result.template).to.equal('Template content');
            expect(result.metadata?.name).to.equal('My Fragment');
            expect(result.metadata?.description).to.equal('A helpful description of this fragment');
        });

        it('extracts name and description alongside command metadata', () => {
            const fileContent = `---
name: App Tester
description: Delegate testing to AppTester
isCommand: true
commandName: apptester
---
Template content`;

            const result: ParsedTemplate = parseTemplateWithMetadata(fileContent);

            expect(result.metadata?.name).to.equal('App Tester');
            expect(result.metadata?.description).to.equal('Delegate testing to AppTester');
            expect(result.metadata?.isCommand).to.be.true;
            expect(result.metadata?.commandName).to.equal('apptester');
        });

        it('handles missing name and description gracefully', () => {
            const fileContent = `---
isCommand: true
---
Template content`;

            const result: ParsedTemplate = parseTemplateWithMetadata(fileContent);

            expect(result.metadata?.name).to.be.undefined;
            expect(result.metadata?.description).to.be.undefined;
            expect(result.metadata?.isCommand).to.be.true;
        });

        it('rejects non-string name and description', () => {
            const fileContent = `---
name: 42
description: true
---
Template`;

            const result: ParsedTemplate = parseTemplateWithMetadata(fileContent);

            expect(result.metadata?.name).to.be.undefined;
            expect(result.metadata?.description).to.be.undefined;
        });
    });

    describe('DefaultPromptFragmentCustomizationService - addTemplate conflict resolution', () => {
        before(() => disableJSDOM = enableJSDOM());
        after(() => disableJSDOM());

        interface FragmentEntry {
            id: string;
            template: string;
            sourceUri: string;
            sourceUris: string[];
            priority: number;
            origin: CustomizationSource;
            customizationId: string;
        }

        /**
         * Test subclass that exposes the protected `addTemplate` and `provenanceLabel`
         * methods so we can unit-test conflict resolution without mocking the filesystem.
         */
        class TestableCustomizationService extends DefaultPromptFragmentCustomizationService {
            // Prevent @postConstruct from running (it touches preferences)
            protected override init(): void { }

            /** Configure fake workspace roots so provenanceLabel can resolve them. */
            setRoots(rootUris: string[]): void {
                const roots = rootUris.map(r => new URI(r));
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (this as any).workspaceService = {
                    getWorkspaceRootUri(uri: URI): URI | undefined {
                        return roots.find(root => uri.toString().startsWith(root.toString()));
                    }
                };
            }

            public testAddTemplate(
                active: Map<string, FragmentEntry>,
                id: string,
                template: string,
                sourceUri: string,
                all: Map<string, FragmentEntry>,
                priority: number,
                origin: CustomizationSource
            ): void {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (this as any).addTemplate(active, id, template, sourceUri, all, priority, origin);
            }

            public testProvenanceLabel(sourceUri: string): string {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                return (this as any).provenanceLabel(sourceUri);
            }

            public useSourceMaps(active: Map<string, FragmentEntry>, all: Map<string, FragmentEntry>): void {
                Object.assign(this, { activeCustomizations: active, allCustomizations: all });
            }
        }

        let service: TestableCustomizationService;
        let activeMap: Map<string, FragmentEntry>;
        let allMap: Map<string, FragmentEntry>;

        beforeEach(() => {
            service = new TestableCustomizationService();
            service.setRoots([
                'file:///rootA',
                'file:///rootB',
                'file:///rootC',
                'file:///home/user/my-project'
            ]);
            activeMap = new Map();
            allMap = new Map();
        });

        it('adds a fragment when no conflict exists', () => {
            const uri = 'file:///rootA/.prompts/project-info.prompttemplate';
            service.testAddTemplate(
                activeMap, 'project-info', 'Content A', uri, allMap, 2, CustomizationSource.FOLDER
            );

            expect(activeMap.has('project-info')).to.be.true;
            expect(activeMap.get('project-info')!.template).to.equal('Content A');
            expect(activeMap.get('project-info')!.sourceUris).to.deep.equal([uri]);
        });

        it('higher priority replaces lower priority', () => {
            service.testAddTemplate(
                activeMap, 'project-info', 'Low priority',
                'file:///rootA/.prompts/project-info.prompttemplate', allMap, 1, CustomizationSource.CUSTOMIZED
            );
            service.testAddTemplate(
                activeMap, 'project-info', 'High priority',
                'file:///rootB/.prompts/project-info.prompttemplate', allMap, 2, CustomizationSource.FOLDER
            );

            expect(activeMap.get('project-info')!.template).to.equal('High priority');
        });

        it('same source URI updates in place', () => {
            const uri = 'file:///rootA/.prompts/project-info.prompttemplate';
            service.testAddTemplate(activeMap, 'project-info', 'Original', uri, allMap, 2, CustomizationSource.FOLDER);
            service.testAddTemplate(activeMap, 'project-info', 'Updated', uri, allMap, 2, CustomizationSource.FOLDER);

            expect(activeMap.get('project-info')!.template).to.equal('Updated');
            expect(activeMap.get('project-info')!.sourceUris).to.deep.equal([uri]);
        });

        it('equal priority from different sources concatenates with provenance labels', () => {
            service.testAddTemplate(
                activeMap, 'project-info', 'Content A',
                'file:///rootA/.prompts/project-info.prompttemplate', allMap, 2, CustomizationSource.FOLDER
            );
            service.testAddTemplate(
                activeMap, 'project-info', 'Content B',
                'file:///rootB/.prompts/project-info.prompttemplate', allMap, 2, CustomizationSource.FOLDER
            );

            const entry = activeMap.get('project-info')!;
            expect(entry.sourceUris).to.have.lengthOf(2);
            expect(entry.template).to.contain('Content A');
            expect(entry.template).to.contain('Content B');
            expect(entry.template).to.contain('### rootA');
            expect(entry.template).to.contain('### rootB');
        });

        it('three-way merge concatenates all sources in order', () => {
            service.testAddTemplate(
                activeMap, 'project-info', 'Content A',
                'file:///rootA/.prompts/project-info.prompttemplate', allMap, 2, CustomizationSource.FOLDER
            );
            service.testAddTemplate(
                activeMap, 'project-info', 'Content B',
                'file:///rootB/.prompts/project-info.prompttemplate', allMap, 2, CustomizationSource.FOLDER
            );
            service.testAddTemplate(
                activeMap, 'project-info', 'Content C',
                'file:///rootC/.prompts/project-info.prompttemplate', allMap, 2, CustomizationSource.FOLDER
            );

            const entry = activeMap.get('project-info')!;
            expect(entry.sourceUris).to.have.lengthOf(3);
            expect(entry.template).to.contain('### rootA');
            expect(entry.template).to.contain('### rootB');
            expect(entry.template).to.contain('### rootC');
            // Verify ordering: A before B before C
            const idxA = entry.template.indexOf('Content A');
            const idxB = entry.template.indexOf('Content B');
            const idxC = entry.template.indexOf('Content C');
            expect(idxA).to.be.lessThan(idxB);
            expect(idxB).to.be.lessThan(idxC);
        });

        it('reports every source and marks all equal-priority merged sources active', () => {
            service.testAddTemplate(activeMap, 'project-info', 'Shared instructions',
                'file:///config/project-info.prompttemplate', allMap, 1, CustomizationSource.CUSTOMIZED);
            service.testAddTemplate(activeMap, 'project-info', 'Root A instructions',
                'file:///rootA/.prompts/project-info.prompttemplate', allMap, 2, CustomizationSource.FOLDER);
            service.testAddTemplate(activeMap, 'project-info', 'Root B instructions',
                'file:///rootB/.prompts/project-info.prompttemplate', allMap, 2, CustomizationSource.FOLDER);
            service.testAddTemplate(activeMap, 'other-fragment', 'Unrelated',
                'file:///config/other.prompttemplate', allMap, 1, CustomizationSource.CUSTOMIZED);
            service.useSourceMaps(activeMap, allMap);

            expect(service.getPromptFragmentCustomizationSources('project-info').map(source => ({
                path: source.uri.path.toString(), template: source.template, active: source.active
            }))).to.deep.equal([
                { path: '/config/project-info.prompttemplate', template: 'Shared instructions', active: false },
                { path: '/rootA/.prompts/project-info.prompttemplate', template: 'Root A instructions', active: true },
                { path: '/rootB/.prompts/project-info.prompttemplate', template: 'Root B instructions', active: true }
            ]);
        });

        it('provenanceLabel extracts grandparent directory name from URI', () => {
            // For "file:///home/user/my-project/.prompts/foo.prompttemplate"
            // parent is ".prompts", grandparent is "my-project"
            const label = service.testProvenanceLabel(
                'file:///home/user/my-project/.prompts/foo.prompttemplate'
            );
            expect(label).to.equal('my-project');
        });

        it('provenanceLabel falls back to parent if grandparent is empty', () => {
            expect(service.testProvenanceLabel('file:///.prompts/foo.prompttemplate'))
                .to.equal('.prompts');
        });

        it('merged entry preserves primary sourceUri for backwards compatibility', () => {
            const uriA = 'file:///rootA/.prompts/project-info.prompttemplate';
            const uriB = 'file:///rootB/.prompts/project-info.prompttemplate';
            service.testAddTemplate(activeMap, 'project-info', 'Content A', uriA, allMap, 2, CustomizationSource.FOLDER);
            service.testAddTemplate(activeMap, 'project-info', 'Content B', uriB, allMap, 2, CustomizationSource.FOLDER);

            const entry = activeMap.get('project-info')!;
            // Primary sourceUri should be the first one added
            expect(entry.sourceUri).to.equal(uriA);
            // All sources tracked
            expect(entry.sourceUris).to.deep.equal([uriA, uriB]);
        });

        it('all map tracks each source independently', () => {
            const uriA = 'file:///rootA/.prompts/project-info.prompttemplate';
            const uriB = 'file:///rootB/.prompts/project-info.prompttemplate';
            service.testAddTemplate(activeMap, 'project-info', 'Content A', uriA, allMap, 2, CustomizationSource.FOLDER);
            service.testAddTemplate(activeMap, 'project-info', 'Content B', uriB, allMap, 2, CustomizationSource.FOLDER);

            // allCustomizations is keyed by sourceUri, so both should be present
            expect(allMap.has(uriA)).to.be.true;
            expect(allMap.has(uriB)).to.be.true;
            expect(allMap.get(uriA)!.template).to.equal('Content A');
            expect(allMap.get(uriB)!.template).to.equal('Content B');
        });
    });
});

interface FakeFileStat {
    resource: URI;
    isFile: boolean;
    isDirectory: boolean;
    children?: FakeFileStat[];
}

/**
 * Minimal in-memory {@link FileService} covering the operations the custom-agent tests use
 * (exists/read/resolve). Files are keyed by their URI string; directories are implied by the
 * paths of the files they contain.
 */
class FakeFileService {
    readonly files = new Map<string, string>();

    write(uri: URI, content: string): void {
        this.files.set(uri.toString(), content);
    }

    protected childrenOf(dirUriStr: string): FakeFileStat[] {
        const prefix = dirUriStr.endsWith('/') ? dirUriStr : dirUriStr + '/';
        const isDirectoryByName = new Map<string, boolean>();
        for (const key of this.files.keys()) {
            if (!key.startsWith(prefix)) {
                continue;
            }
            const rest = key.substring(prefix.length);
            const slash = rest.indexOf('/');
            if (slash === -1) {
                if (!isDirectoryByName.has(rest)) {
                    isDirectoryByName.set(rest, false);
                }
            } else {
                isDirectoryByName.set(rest.substring(0, slash), true);
            }
        }
        return Array.from(isDirectoryByName.entries()).map(([name, isDirectory]) => ({
            resource: new URI(prefix + name),
            isFile: !isDirectory,
            isDirectory
        }));
    }

    async exists(uri: URI): Promise<boolean> {
        const key = uri.toString();
        return this.files.has(key) || this.childrenOf(key).length > 0;
    }

    async read(uri: URI): Promise<{ value: string }> {
        const key = uri.toString();
        if (!this.files.has(key)) {
            throw new Error('ENOENT: ' + key);
        }
        return { value: this.files.get(key)! };
    }

    /** URIs whose writes or moves fail, to simulate I/O errors. */
    readonly failing = new Set<string>();

    async writeFile(uri: URI, content: { toString(): string }): Promise<void> {
        const key = uri.toString();
        if (this.failing.has(key)) {
            throw new Error('EACCES: ' + key);
        }
        this.files.set(key, content.toString());
    }

    async move(source: URI, target: URI, options?: { overwrite?: boolean }): Promise<void> {
        const sourceKey = source.toString();
        const targetKey = target.toString();
        if (this.failing.has(sourceKey) || !this.files.has(sourceKey)) {
            throw new Error('EACCES: ' + sourceKey);
        }
        if (this.files.has(targetKey) && !options?.overwrite) {
            throw new Error('EEXIST: ' + targetKey);
        }
        this.files.set(targetKey, this.files.get(sourceKey)!);
        this.files.delete(sourceKey);
    }

    async resolve(uri: URI): Promise<FakeFileStat> {
        const key = uri.toString();
        if (this.files.has(key)) {
            return { resource: uri, isFile: true, isDirectory: false };
        }
        const children = this.childrenOf(key);
        if (children.length === 0) {
            throw new Error('ENOENT: ' + key);
        }
        return { resource: uri, isFile: false, isDirectory: true, children };
    }
}

describe('DefaultPromptFragmentCustomizationService - custom agent scopes', () => {
    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    /** Test subclass: skip @postConstruct and pin the global templates directory. */
    class AgentScopeTestService extends DefaultPromptFragmentCustomizationService {
        globalDir = new URI('file:///global/prompt-templates');
        protected override init(): void { }
        protected override getTemplatesDirectoryURI(): Promise<URI> {
            return Promise.resolve(this.globalDir);
        }
        setCustomAgentDirs(paths: string[]): void {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (this as any).customAgentDirs = new Set(paths);
        }
        setAdditionalTemplateDirs(paths: string[]): void {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (this as any).additionalTemplateDirs = new Set(paths);
        }
    }

    const agentMd = (scope: URI, id: string): URI => scope.resolve(CUSTOM_AGENTS_DIRECTORY).resolve(id).resolve(CUSTOM_AGENT_FILE_NAME);
    const agentFile = (name: string, description: string): string =>
        `---\nname: ${name}\ndescription: ${description}\ndefaultLLM: default/universal\n---\n${name} prompt`;

    let fileService: FakeFileService;
    let service: AgentScopeTestService;
    let warnings: string[];

    beforeEach(() => {
        fileService = new FakeFileService();
        service = new AgentScopeTestService();
        warnings = [];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (service as any).fileService = fileService;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (service as any).logger = { debug(): void { }, info(): void { }, warn(message: string): void { warnings.push(message); }, error(): void { } };
    });

    it('lists the built-in .agents scope first and the global directory last', async () => {
        service.setCustomAgentDirs(['/ws/.agents']);
        service.setAdditionalTemplateDirs(['/ws/templates']);

        const locations = await service.getCustomAgentsLocations();

        expect(locations.map(l => l.uri.toString())).to.deep.equal([
            'file:///ws/.agents/agents', 'file:///ws/templates/agents', 'file:///global/prompt-templates/agents'
        ]);
    });

    it('discovers custom agents stored under the .agents directory', async () => {
        service.setCustomAgentDirs(['/ws/.agents']);
        fileService.write(agentMd(new URI('file:///ws/.agents'), 'foo'), agentFile('Foo', 'Foo agent'));

        const agents = await service.getCustomAgents();

        expect(agents.map(a => a.id)).to.deep.equal(['foo']);
        expect(agents[0].name).to.equal('Foo');
    });

    it('prefers an agent in .agents over one with the same id in .prompts', async () => {
        service.setCustomAgentDirs(['/ws/.agents', '/ws/.prompts']);
        fileService.write(agentMd(new URI('file:///ws/.agents'), 'shared'), agentFile('FromAgents', 'agents version'));
        fileService.write(agentMd(new URI('file:///ws/.prompts'), 'shared'), agentFile('FromPrompts', 'prompts version'));

        const agents = await service.getCustomAgents();

        expect(agents).to.have.lengthOf(1);
        expect(agents[0].description).to.equal('agents version');
    });

    describe('deprecated .prompts scope', () => {
        const prompts = new URI('file:///ws/.prompts');
        const deprecationWarnings = (): string[] => warnings.filter(w => w.includes('deprecated'));

        it('still loads agents stored under .prompts', async () => {
            service.setCustomAgentDirs(['/ws/.agents', '/ws/.prompts']);
            fileService.write(agentMd(prompts, 'old'), agentFile('Old', 'Old agent'));

            const agents = await service.getCustomAgents();

            expect(agents.map(a => a.id)).to.deep.equal(['old']);
        });

        it('warns once per .prompts scope that contains agents', async () => {
            service.setCustomAgentDirs(['/a/.agents', '/a/.prompts', '/b/.agents', '/b/.prompts']);
            fileService.write(agentMd(new URI('file:///a/.prompts'), 'one'), agentFile('One', 'first'));
            fileService.write(agentMd(new URI('file:///a/.prompts'), 'two'), agentFile('Two', 'second'));
            fileService.write(agentMd(new URI('file:///b/.prompts'), 'three'), agentFile('Three', 'third'));

            await service.getCustomAgents();
            await service.getCustomAgents();

            expect(deprecationWarnings()).to.have.lengthOf(2);
            expect(deprecationWarnings()[0]).to.include('file:///a/.prompts/agents').and.to.include('.agents/agents');
            expect(deprecationWarnings()[1]).to.include('file:///b/.prompts/agents');
        });

        it('warns once when custom agents are loaded concurrently', async () => {
            service.setCustomAgentDirs(['/ws/.agents', '/ws/.prompts']);
            fileService.write(agentMd(prompts, 'old'), agentFile('Old', 'Old agent'));

            await Promise.all([service.getCustomAgents(), service.getCustomAgents()]);

            expect(deprecationWarnings()).to.have.lengthOf(1);
        });

        it('warns even if every .prompts agent is shadowed by one in .agents', async () => {
            service.setCustomAgentDirs(['/ws/.agents', '/ws/.prompts']);
            fileService.write(agentMd(new URI('file:///ws/.agents'), 'shared'), agentFile('FromAgents', 'agents version'));
            fileService.write(agentMd(prompts, 'shared'), agentFile('FromPrompts', 'prompts version'));

            await service.getCustomAgents();

            expect(deprecationWarnings()).to.have.lengthOf(1);
        });

        it('does not warn when .prompts holds no agents', async () => {
            service.setCustomAgentDirs(['/ws/.agents', '/ws/.prompts']);
            fileService.write(agentMd(new URI('file:///ws/.agents'), 'foo'), agentFile('Foo', 'Foo agent'));
            fileService.write(new URI('file:///ws/.prompts/other.prompttemplate'), 'not an agent');

            await service.getCustomAgents();

            expect(deprecationWarnings()).to.be.empty;
        });

        it('does not offer .prompts as a creation location, even when it holds agents', async () => {
            service.setCustomAgentDirs(['/ws/.agents', '/ws/.prompts']);
            // The workspace prompt-templates directory defaults to `.prompts` as well.
            service.setAdditionalTemplateDirs(['/ws/.prompts']);
            fileService.write(agentMd(prompts, 'old'), agentFile('Old', 'Old agent'));

            const locations = await service.getCustomAgentsLocations();

            expect(locations.map(l => l.uri.toString())).to.deep.equal([
                'file:///ws/.agents/agents', 'file:///global/prompt-templates/agents'
            ]);
        });
    });

    describe('legacy customAgents.yml', () => {
        const legacyAgents = [{ id: 'legacy', name: 'Legacy', description: 'Legacy agent', prompt: 'Legacy prompt', defaultLLM: 'default/universal' }];

        it('does not load agents defined only in a customAgents.yml', async () => {
            service.setCustomAgentDirs(['/ws/.agents']);
            fileService.write(new URI('file:///ws/.agents/customAgents.yml'), dump(legacyAgents));
            fileService.write(agentMd(new URI('file:///ws/.agents'), 'foo'), agentFile('Foo', 'Foo agent'));

            const agents = await service.getCustomAgents();

            expect(agents.map(a => a.id)).to.deep.equal(['foo']);
        });

        it('warns once per customAgents.yml and writes nothing', async () => {
            service.setCustomAgentDirs(['/ws/.agents', '/ws/.prompts']);
            fileService.write(new URI('file:///ws/.agents/customAgents.yml'), dump(legacyAgents));
            fileService.write(new URI('file:///ws/.prompts/customAgents.yml'), dump(legacyAgents));
            const filesBefore = new Map(fileService.files);

            await service.getCustomAgents();
            await service.getCustomAgents();

            const legacyWarnings = warnings.filter(w => w.includes('customAgents.yml'));
            expect(legacyWarnings).to.have.lengthOf(2);
            expect(legacyWarnings[0]).to.include('file:///ws/.agents/customAgents.yml');
            expect(legacyWarnings[1]).to.include('file:///ws/.prompts/customAgents.yml');
            expect(legacyWarnings[0]).to.include('no longer supported');
            expect(fileService.files).to.deep.equal(filesBefore);
        });

        it('warns once when custom agents are loaded concurrently', async () => {
            service.setCustomAgentDirs(['/ws/.agents']);
            fileService.write(new URI('file:///ws/.agents/customAgents.yml'), dump(legacyAgents));

            await Promise.all([service.getCustomAgents(), service.getCustomAgents()]);

            expect(warnings.filter(w => w.includes('customAgents.yml'))).to.have.lengthOf(1);
        });
    });
});

describe('DefaultPromptFragmentCustomizationService - custom agent change detection', () => {
    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    class ChangeDetectionTestService extends DefaultPromptFragmentCustomizationService {
        protected override init(): void { }
        isAgentChange(path: string): boolean {
            return this.isCustomAgentChange(path);
        }
    }

    let service: ChangeDetectionTestService;
    beforeEach(() => { service = new ChangeDetectionTestService(); });

    it('detects deletion of the whole agents directory', () => {
        expect(service.isAgentChange('file:///ws/.agents/agents')).to.be.true;
    });

    it('detects changes to an agent.md inside the agents directory', () => {
        expect(service.isAgentChange('file:///ws/.agents/agents/foo/agent.md')).to.be.true;
    });

    it('detects changes to a legacy customAgents.yml', () => {
        expect(service.isAgentChange('file:///ws/.prompts/customAgents.yml')).to.be.true;
    });

    it('ignores the scope directory itself', () => {
        expect(service.isAgentChange('file:///ws/.agents')).to.be.false;
    });

    it('ignores unrelated files such as skills', () => {
        expect(service.isAgentChange('file:///ws/.agents/skills/foo/SKILL.md')).to.be.false;
    });
});

describe('DefaultPromptFragmentCustomizationService - editing custom agent prompts', () => {
    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    /** Test subclass: skip @postConstruct, pin the scopes and load agent-folder customizations on demand. */
    class EditTestService extends DefaultPromptFragmentCustomizationService {
        protected override init(): void { }
        protected override getTemplatesDirectoryURI(): Promise<URI> {
            return Promise.resolve(new URI('file:///global/prompt-templates'));
        }
        setCustomAgentDirs(paths: string[]): void {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (this as any).customAgentDirs = new Set(paths);
        }
        async loadAgentFolderCustomizations(scope: URI): Promise<void> {
            await this.processCustomAgentFolders(this.activeCustomizations, new Set(), this.allCustomizations, scope, 2, CustomizationSource.FOLDER);
        }
    }

    const agents = new URI('file:///ws/.agents');
    const prompts = new URI('file:///ws/.prompts');
    const agentFolder = (scope: URI, id: string): URI => scope.resolve(CUSTOM_AGENTS_DIRECTORY).resolve(id);
    const agentFile = (name: string): string => `---\nname: ${name}\ndescription: ${name} agent\ndefaultLLM: default/universal\n---\n${name} prompt`;

    let fileService: FakeFileService;
    let service: EditTestService;
    let opened: string[];
    let inMemory: string[];

    beforeEach(() => {
        fileService = new FakeFileService();
        service = new EditTestService();
        opened = [];
        inMemory = [];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const internals = service as any;
        internals.fileService = fileService;
        internals.logger = { debug(): void { }, info(): void { }, warn(): void { }, error(): void { } };
        internals.openerService = {
            getOpener: async () => ({ open: async (uri: URI) => { opened.push(uri.toString()); } })
        };
        internals.inMemoryResources = {
            resolve: (uri: URI) => { throw new Error('not found: ' + uri.toString()); },
            add: (uri: URI) => { inMemory.push(uri.toString()); return { dispose(): void { } }; }
        };
        service.setCustomAgentDirs(['/ws/.agents', '/ws/.prompts']);
        fileService.write(agentFolder(agents, 'foo').resolve(CUSTOM_AGENT_FILE_NAME), agentFile('Foo'));
    });

    it('opens agent.md when the agent prompt has no override', async () => {
        await service.createBuiltInPromptFragmentCustomization('foo_prompt', 'Foo prompt');

        expect(opened).to.deep.equal([agentFolder(agents, 'foo').resolve(CUSTOM_AGENT_FILE_NAME).toString()]);
        expect(inMemory).to.be.empty;
    });

    it('opens agent.md from every edit entry point', async () => {
        await service.createPromptFragmentCustomization('foo_prompt', 'Foo prompt');
        await service.editBuiltInPromptFragmentCustomization('foo_prompt', 'Foo prompt');
        await service.editPromptFragmentCustomization('foo_prompt', 'unknown-customization');

        const agentMdUri = agentFolder(agents, 'foo').resolve(CUSTOM_AGENT_FILE_NAME).toString();
        expect(opened).to.deep.equal([agentMdUri, agentMdUri, agentMdUri]);
        expect(inMemory).to.be.empty;
    });

    it('opens an existing prompt.prompttemplate override', async () => {
        const override = agentFolder(agents, 'foo').resolve('prompt.prompttemplate');
        fileService.write(override, 'overridden');

        await service.createBuiltInPromptFragmentCustomization('foo_prompt', 'Foo prompt');

        expect(opened).to.deep.equal([override.toString()]);
        expect(inMemory).to.be.empty;
    });

    it('opens an existing <name>_prompt.prompttemplate override', async () => {
        const override = agentFolder(agents, 'foo').resolve('Foo_prompt.prompttemplate');
        fileService.write(override, 'overridden');

        await service.createBuiltInPromptFragmentCustomization('foo_prompt', 'Foo prompt');

        expect(opened).to.deep.equal([override.toString()]);
    });

    it('keeps opening agent.md under the id-derived prompt id after the agent is renamed', async () => {
        fileService.write(agentFolder(agents, 'foo').resolve(CUSTOM_AGENT_FILE_NAME), agentFile('Renamed'));

        await service.createBuiltInPromptFragmentCustomization('foo_prompt', 'Renamed prompt');

        expect(opened).to.deep.equal([agentFolder(agents, 'foo').resolve(CUSTOM_AGENT_FILE_NAME).toString()]);
        expect(inMemory).to.be.empty;
    });

    it('opens the <name>_prompt.prompttemplate override of the current name after a rename', async () => {
        fileService.write(agentFolder(agents, 'foo').resolve(CUSTOM_AGENT_FILE_NAME), agentFile('Renamed'));
        const override = agentFolder(agents, 'foo').resolve('Renamed_prompt.prompttemplate');
        fileService.write(override, 'overridden');

        await service.createBuiltInPromptFragmentCustomization('foo_prompt', 'Renamed prompt');

        expect(opened).to.deep.equal([override.toString()]);
    });

    it('opens the agent.md of the agent in effect when a lower-precedence scope has the same id', async () => {
        fileService.write(agentFolder(prompts, 'foo').resolve(CUSTOM_AGENT_FILE_NAME), agentFile('Foo'));

        await service.createBuiltInPromptFragmentCustomization('foo_prompt', 'Foo prompt');

        expect(opened).to.deep.equal([agentFolder(agents, 'foo').resolve(CUSTOM_AGENT_FILE_NAME).toString()]);
    });

    it('keeps opening an in-memory template for prompts that do not belong to a custom agent', async () => {
        await service.createBuiltInPromptFragmentCustomization('coder-system', 'built-in prompt');

        const expected = 'file:///global/prompt-templates/coder-system.prompttemplate';
        expect(inMemory).to.deep.equal([expected]);
        expect(opened).to.deep.equal([expected]);
    });

    it('opens the file of a prompt variant', async () => {
        const variant = agentFolder(agents, 'foo').resolve('concise.prompttemplate');
        fileService.write(variant, 'concise prompt');
        await service.loadAgentFolderCustomizations(agents);
        const [customization] = service.getAllCustomizations('concise');

        await service.editPromptFragmentCustomization('concise', customization.customizationId);

        expect(opened).to.deep.equal([variant.toString()]);
    });

    describe('openCustomAgentFile', () => {
        it('opens and returns the agent.md of the agent in effect', async () => {
            fileService.write(agentFolder(prompts, 'foo').resolve(CUSTOM_AGENT_FILE_NAME), agentFile('Foo'));
            const expected = agentFolder(agents, 'foo').resolve(CUSTOM_AGENT_FILE_NAME).toString();

            const uri = await service.openCustomAgentFile('foo');

            expect(uri?.toString()).to.equal(expected);
            expect(opened).to.deep.equal([expected]);
        });

        it('returns undefined and opens nothing for an unknown agent', async () => {
            const uri = await service.openCustomAgentFile('unknown');

            expect(uri).to.be.undefined;
            expect(opened).to.be.empty;
        });
    });
});

describe('DefaultPromptFragmentCustomizationService - custom agent prompt overrides', () => {
    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    /** Test subclass: skip @postConstruct, pin the scopes and load agent-folder customizations on demand. */
    class OverrideTestService extends DefaultPromptFragmentCustomizationService {
        protected override init(): void { }
        protected override getTemplatesDirectoryURI(): Promise<URI> {
            return Promise.resolve(new URI('file:///global/prompt-templates'));
        }
        setCustomAgentDirs(paths: string[]): void {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (this as any).customAgentDirs = new Set(paths);
        }
        async loadAgentFolderCustomizations(scope: URI): Promise<void> {
            await this.processCustomAgentFolders(this.activeCustomizations, this.trackedTemplateURIs, this.allCustomizations, scope, 2, CustomizationSource.FOLDER);
        }
        async fireFileChanges(scope: URI, changes: FileChange[]): Promise<void> {
            await this.handleTemplateDirectoryChanges(new FileChangesEvent(changes), scope, 2, CustomizationSource.FOLDER, true);
        }
        addLooseTemplate(uri: URI, fragmentId: string): void {
            this.addTemplate(this.activeCustomizations, fragmentId, 'loose', uri.toString(), this.allCustomizations, 1, CustomizationSource.CUSTOMIZED);
        }
    }

    const agents = new URI('file:///ws/.agents');
    const prompts = new URI('file:///ws/.prompts');
    const agentFolder = (scope: URI, id: string): URI => scope.resolve(CUSTOM_AGENTS_DIRECTORY).resolve(id);
    const header = (name: string): string => `---\nname: ${name}\ndescription: ${name} agent # kept verbatim\ndefaultLLM: default/universal\n---\n`;
    const agentFile = (name: string): string => `${header(name)}${name} prompt\n`;
    const fooFolder = agentFolder(agents, 'foo');
    const fooMd = fooFolder.resolve(CUSTOM_AGENT_FILE_NAME);

    let fileService: FakeFileService;
    let service: OverrideTestService;
    let warnings: string[];

    beforeEach(() => {
        fileService = new FakeFileService();
        service = new OverrideTestService();
        warnings = [];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const internals = service as any;
        internals.fileService = fileService;
        internals.logger = { debug(): void { }, info(): void { }, warn(message: string): void { warnings.push(message); }, error(): void { } };
        service.setCustomAgentDirs(['/ws/.agents', '/ws/.prompts']);
        fileService.write(fooMd, agentFile('Foo'));
    });

    describe('detection', () => {
        it('does not return either override as a prompt variant, but keeps other sibling templates', async () => {
            fileService.write(fooFolder.resolve('prompt.prompttemplate'), 'override one');
            fileService.write(fooFolder.resolve('Foo_prompt.prompttemplate'), 'override two');
            fileService.write(fooFolder.resolve('concise.prompttemplate'), 'concise prompt');

            const [agent] = await service.getCustomAgents();

            expect(agent.promptVariants?.map(v => v.id)).to.deep.equal(['concise']);
        });

        for (const filename of ['prompt.prompttemplate', 'Foo_prompt.prompttemplate']) {
            it(`keeps applying ${filename} over the agent prompt until merged`, async () => {
                fileService.write(fooFolder.resolve(filename), '---\ndescription: override\n---\noverridden prompt');

                await service.loadAgentFolderCustomizations(agents);

                expect(service.getActivePromptFragmentCustomization('foo_prompt')?.template).to.equal('overridden prompt');
            });

            it(`reports pending overrides for ${filename}`, async () => {
                fileService.write(fooFolder.resolve(filename), 'overridden');

                expect(await service.hasPendingCustomAgentPromptOverrides()).to.be.true;
            });
        }

        it('applies <name>_prompt.prompttemplate of the current name to the id-derived prompt id', async () => {
            fileService.write(fooMd, agentFile('Renamed'));
            fileService.write(fooFolder.resolve('Renamed_prompt.prompttemplate'), 'overridden prompt');

            await service.loadAgentFolderCustomizations(agents);

            expect(service.getActivePromptFragmentCustomization('foo_prompt')?.template).to.equal('overridden prompt');
            expect(service.getActivePromptFragmentCustomization('Renamed_prompt')).to.be.undefined;
            expect(await service.hasPendingCustomAgentPromptOverrides()).to.be.true;
        });

        it('keeps the prompt variants when the agent is renamed', async () => {
            fileService.write(fooFolder.resolve('concise.prompttemplate'), 'concise prompt');
            fileService.write(fooMd, agentFile('Renamed'));

            const [agent] = await service.getCustomAgents();

            expect(agent.id).to.equal('foo');
            expect(agent.promptVariants?.map(v => v.id)).to.deep.equal(['concise']);
        });

        it('reports no pending overrides without override files', async () => {
            fileService.write(fooFolder.resolve('concise.prompttemplate'), 'concise prompt');

            expect(await service.hasPendingCustomAgentPromptOverrides()).to.be.false;
        });

        it('does not treat a template named after another agent as an override', async () => {
            fileService.write(fooFolder.resolve('Bar_prompt.prompttemplate'), 'variant');

            expect(await service.hasPendingCustomAgentPromptOverrides()).to.be.false;
        });

        it('reports overrides in a lower-precedence scope', async () => {
            fileService.write(agentFolder(prompts, 'old').resolve(CUSTOM_AGENT_FILE_NAME), agentFile('Old'));
            fileService.write(agentFolder(prompts, 'old').resolve('prompt.prompttemplate'), 'overridden');

            expect(await service.hasPendingCustomAgentPromptOverrides()).to.be.true;
        });
    });

    describe('name-based templates outside the agent folder', () => {
        const globalDir = new URI('file:///global/prompt-templates');
        const nameBasedWarnings = (): string[] => warnings.filter(w => w.includes('no longer applies'));

        it('warns once per loose <name>_prompt template that no longer applies after the prompt id change', async () => {
            service.addLooseTemplate(globalDir.resolve('Foo_prompt.prompttemplate'), 'Foo_prompt');
            service.addLooseTemplate(globalDir.resolve('Foo_prompt_terse.prompttemplate'), 'Foo_prompt_terse');

            await service.getCustomAgents();
            await service.getCustomAgents();

            expect(nameBasedWarnings()).to.have.lengthOf(2);
            expect(nameBasedWarnings()[0]).to.include(globalDir.resolve('Foo_prompt.prompttemplate').toString()).and.include('foo_prompt');
        });

        it('does not warn about templates inside the agent folder', async () => {
            fileService.write(fooFolder.resolve('Foo_prompt_terse.prompttemplate'), 'terse');
            await service.loadAgentFolderCustomizations(agents);

            await service.getCustomAgents();

            expect(nameBasedWarnings()).to.be.empty;
        });

        it('does not warn when the agent name equals its id, since the template still applies', async () => {
            fileService.write(fooMd, agentFile('foo'));
            service.addLooseTemplate(globalDir.resolve('foo_prompt.prompttemplate'), 'foo_prompt');

            await service.getCustomAgents();

            expect(nameBasedWarnings()).to.be.empty;
        });

        it('does not warn about templates of other agents', async () => {
            service.addLooseTemplate(globalDir.resolve('Bar_prompt.prompttemplate'), 'Bar_prompt');

            await service.getCustomAgents();

            expect(nameBasedWarnings()).to.be.empty;
        });
    });

    describe('live updates', () => {
        let changedFragmentIds: string[];

        beforeEach(() => {
            changedFragmentIds = [];
            service.onDidChangePromptFragmentCustomization(ids => changedFragmentIds.push(...ids));
        });

        it('turns the <old name>_prompt override into a variant when the agent is renamed', async () => {
            fileService.write(fooFolder.resolve('Foo_prompt.prompttemplate'), 'overridden prompt');
            await service.loadAgentFolderCustomizations(agents);

            fileService.write(fooMd, agentFile('Renamed'));
            await service.fireFileChanges(agents, [{ resource: fooMd, type: FileChangeType.UPDATED }]);

            expect(service.getActivePromptFragmentCustomization('foo_prompt')).to.be.undefined;
            expect(service.getActivePromptFragmentCustomization('Foo_prompt')?.template).to.equal('overridden prompt');
            expect(changedFragmentIds).to.include.members(['foo_prompt', 'Foo_prompt']);
        });

        it('turns a variant into the override when the agent is renamed to match it', async () => {
            fileService.write(fooFolder.resolve('Bar_prompt.prompttemplate'), 'bar prompt');
            await service.loadAgentFolderCustomizations(agents);

            fileService.write(fooMd, agentFile('Bar'));
            await service.fireFileChanges(agents, [{ resource: fooMd, type: FileChangeType.UPDATED }]);

            expect(service.getActivePromptFragmentCustomization('foo_prompt')?.template).to.equal('bar prompt');
            expect(service.getActivePromptFragmentCustomization('Bar_prompt')).to.be.undefined;
        });

        it('applies prompt.prompttemplate once the agent file is added', async () => {
            fileService.files.delete(fooMd.toString());
            fileService.write(fooFolder.resolve('prompt.prompttemplate'), 'overridden prompt');
            await service.loadAgentFolderCustomizations(agents);
            expect(service.getActivePromptFragmentCustomization('foo_prompt')).to.be.undefined;

            fileService.write(fooMd, agentFile('Foo'));
            await service.fireFileChanges(agents, [{ resource: fooMd, type: FileChangeType.ADDED }]);

            expect(service.getActivePromptFragmentCustomization('foo_prompt')?.template).to.equal('overridden prompt');
        });

        it('keeps the variants of an unchanged agent when its agent.md is saved', async () => {
            fileService.write(fooFolder.resolve('concise.prompttemplate'), 'concise prompt');
            await service.loadAgentFolderCustomizations(agents);

            await service.fireFileChanges(agents, [{ resource: fooMd, type: FileChangeType.UPDATED }]);

            expect(service.getActivePromptFragmentCustomization('concise')?.template).to.equal('concise prompt');
            expect(changedFragmentIds).to.deep.equal([]);
        });
    });

    describe('merge', () => {
        for (const filename of ['prompt.prompttemplate', 'Foo_prompt.prompttemplate']) {
            it(`replaces the body with ${filename}, keeps the header and backs the override up`, async () => {
                const override = fooFolder.resolve(filename);
                const overrideContent = '---\ndescription: override metadata\n---\nmerged prompt\nsecond line';
                fileService.write(override, overrideContent);

                const report = await service.mergeCustomAgentPromptOverrides();

                expect(fileService.files.get(fooMd.toString())).to.equal(`${header('Foo')}merged prompt\nsecond line\n`);
                expect(fileService.files.has(override.toString())).to.be.false;
                expect(fileService.files.get(override.toString() + '.bak')).to.equal(overrideContent);
                expect(report).to.deep.equal({ merged: 1, failed: 0 });
            });
        }

        it('reports no pending overrides after merging, and ignores the .bak file', async () => {
            fileService.write(fooFolder.resolve('prompt.prompttemplate'), 'merged prompt');

            await service.mergeCustomAgentPromptOverrides();

            expect(await service.hasPendingCustomAgentPromptOverrides()).to.be.false;
            const [agent] = await service.getCustomAgents();
            expect(agent.prompt).to.equal('merged prompt');
            expect(agent.promptVariants).to.be.undefined;
            await service.loadAgentFolderCustomizations(agents);
            expect(service.getActivePromptFragmentCustomization('foo_prompt')).to.be.undefined;
        });

        it('counts a failure and changes nothing when an agent has both overrides, since both apply', async () => {
            fileService.write(fooFolder.resolve('prompt.prompttemplate'), 'one');
            fileService.write(fooFolder.resolve('Foo_prompt.prompttemplate'), 'two');
            const filesBefore = new Map(fileService.files);

            const report = await service.mergeCustomAgentPromptOverrides();

            expect(report).to.deep.equal({ merged: 0, failed: 1 });
            expect(fileService.files).to.deep.equal(filesBefore);
            expect(warnings.some(w => w.includes('prompt.prompttemplate') && w.includes('Foo_prompt.prompttemplate'))).to.be.true;
        });

        it('keeps the line endings of a CRLF agent.md', async () => {
            fileService.write(fooMd, header('Foo').replace(/\n/g, '\r\n') + 'Foo prompt\r\n');
            fileService.write(fooFolder.resolve('prompt.prompttemplate'), 'line one\nline two');

            await service.mergeCustomAgentPromptOverrides();

            expect(fileService.files.get(fooMd.toString())).to.equal(header('Foo').replace(/\n/g, '\r\n') + 'line one\r\nline two\r\n');
        });

        it('does not resolve an agent name containing a slash as a path', async () => {
            fileService.write(fooMd, agentFile('sub/Foo'));
            fileService.write(fooFolder.resolve('sub').resolve('Foo_prompt.prompttemplate'), 'not an override');

            expect(await service.hasPendingCustomAgentPromptOverrides()).to.be.false;
        });

        it('sums up the merges of all scopes', async () => {
            fileService.write(fooFolder.resolve('prompt.prompttemplate'), 'foo override');
            fileService.write(agentFolder(prompts, 'old').resolve(CUSTOM_AGENT_FILE_NAME), agentFile('Old'));
            fileService.write(agentFolder(prompts, 'old').resolve('Old_prompt.prompttemplate'), 'old override');
            fileService.write(agentFolder(prompts, 'clean').resolve(CUSTOM_AGENT_FILE_NAME), agentFile('Clean'));

            const report = await service.mergeCustomAgentPromptOverrides();

            expect(report).to.deep.equal({ merged: 2, failed: 0 });
        });

        it('reports nothing merged or failed when nothing is pending', async () => {
            expect(await service.mergeCustomAgentPromptOverrides()).to.deep.equal({ merged: 0, failed: 0 });
        });

        it('counts a failure and changes nothing for the override of a shadowed agent, which applies to the agent in effect', async () => {
            const shadowed = agentFolder(prompts, 'foo');
            fileService.write(shadowed.resolve(CUSTOM_AGENT_FILE_NAME), agentFile('Foo'));
            fileService.write(shadowed.resolve('prompt.prompttemplate'), 'leaked override');
            const filesBefore = new Map(fileService.files);

            expect(await service.hasPendingCustomAgentPromptOverrides()).to.be.false;
            const report = await service.mergeCustomAgentPromptOverrides();

            expect(report).to.deep.equal({ merged: 0, failed: 1 });
            expect(fileService.files).to.deep.equal(filesBefore);
            expect(warnings.some(w => w.includes(shadowed.toString()) && w.includes(fooFolder.toString()))).to.be.true;
        });

        it('counts a failed write, leaves the override in place and goes on with other agents', async () => {
            const override = fooFolder.resolve('prompt.prompttemplate');
            fileService.write(override, 'foo override');
            fileService.write(agentFolder(agents, 'bar').resolve(CUSTOM_AGENT_FILE_NAME), agentFile('Bar'));
            fileService.write(agentFolder(agents, 'bar').resolve('prompt.prompttemplate'), 'bar override');
            fileService.failing.add(fooMd.toString());

            const report = await service.mergeCustomAgentPromptOverrides();

            expect(report).to.deep.equal({ merged: 1, failed: 1 });
            expect(fileService.files.get(fooMd.toString())).to.equal(agentFile('Foo'));
            expect(fileService.files.get(override.toString())).to.equal('foo override');
            expect(fileService.files.has(override.toString() + '.bak')).to.be.false;
            expect(warnings.some(w => w.includes(override.toString()))).to.be.true;
        });

        it('restores agent.md and counts a failure when the override cannot be renamed', async () => {
            const override = fooFolder.resolve('prompt.prompttemplate');
            fileService.write(override, 'foo override');
            fileService.failing.add(override.toString());

            const report = await service.mergeCustomAgentPromptOverrides();

            expect(report).to.deep.equal({ merged: 0, failed: 1 });
            expect(fileService.files.get(fooMd.toString())).to.equal(agentFile('Foo'));
            expect(fileService.files.get(override.toString())).to.equal('foo override');
        });

        it('counts a failure and writes nothing when a backup already exists', async () => {
            const override = fooFolder.resolve('prompt.prompttemplate');
            fileService.write(override, 'new override');
            fileService.write(fooFolder.resolve('prompt.prompttemplate.bak'), 'older backup');

            const report = await service.mergeCustomAgentPromptOverrides();

            expect(report).to.deep.equal({ merged: 0, failed: 1 });
            expect(fileService.files.get(fooMd.toString())).to.equal(agentFile('Foo'));
            expect(fileService.files.get(override.toString())).to.equal('new override');
            expect(fileService.files.get(fooFolder.resolve('prompt.prompttemplate.bak').toString())).to.equal('older backup');
        });
    });
});
