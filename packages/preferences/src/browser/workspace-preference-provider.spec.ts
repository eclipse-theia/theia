// *****************************************************************************
// Copyright (C) 2026 JuliaHub and others.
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
const disableJSDOM = enableJSDOM();

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { Emitter, PreferenceLanguageOverrideService, PreferenceProviderDataChange, PreferenceProviderProvider, PreferenceScope, URI } from '@theia/core/lib/common';
import { JSONObject } from '@theia/core/shared/@lumino/coreutils';
import { MockPreferenceProvider } from '@theia/core/lib/browser/preferences/test';
import { FileStat } from '@theia/filesystem/lib/common/files';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { WorkspaceFilePreferenceProvider, WorkspaceFilePreferenceProviderFactory } from './workspace-file-preference-provider.js';
import { WorkspacePreferenceProvider } from './workspace-preference-provider.js';

disableJSDOM();

type WorkspaceServiceStub = Pick<WorkspaceService, 'workspace' | 'isMultiRootWorkspaceOpened' | 'ready' | 'onWorkspaceLocationChanged'>;

/** Like a real workspace file, it has no values until it has loaded. */
class TestWorkspaceFile extends WorkspaceFilePreferenceProvider {
    protected loaded = false;
    constructor(protected readonly values: JSONObject, protected readonly uri: string) {
        super();
    }
    override getPreferences(): JSONObject {
        return this.loaded ? this.values : {};
    }
    protected override getUri(): URI {
        return new URI(this.uri);
    }
    override getDomain(): string[] {
        return [this.uri];
    }
    markReady(): void {
        this.loaded = true;
        this._ready.resolve();
    }
}

describe('WorkspacePreferenceProvider', () => {

    const isWorkspaceFile = (uri: string): boolean => uri.endsWith('.theia-workspace');
    const fileStat = (uri: string): FileStat => ({ resource: new URI(uri), isDirectory: !isWorkspaceFile(uri) } as FileStat);

    /** `settings` holds the values of each folder and workspace file; a workspace file listed in `notReady` stays loading. */
    function createProvider(workspaceUri: string, settings: Record<string, JSONObject>, options: { ready?: Promise<void>, notReady?: string[] } = {}): {
        provider: WorkspacePreferenceProvider, createdFor: string[], files: Map<string, TestWorkspaceFile>, setWorkspace(uri: string): void
    } {
        const onWorkspaceLocationChanged = new Emitter<FileStat | undefined>();
        const workspace = {
            workspace: fileStat(workspaceUri) as FileStat | undefined,
            get isMultiRootWorkspaceOpened(): boolean { return !!this.workspace && !this.workspace.isDirectory; },
            ready: options.ready ?? Promise.resolve(),
            onWorkspaceLocationChanged: onWorkspaceLocationChanged.event
        };
        const folderSettings = new MockPreferenceProvider(PreferenceScope.Folder);
        Object.assign(folderSettings.prefs, settings[workspaceUri]);
        folderSettings.markReady();
        const createdFor: string[] = [];
        const files = new Map<string, TestWorkspaceFile>();
        const container = new Container();
        container.bind<WorkspaceServiceStub>(WorkspaceService).toConstantValue(workspace);
        container.bind<PreferenceProviderProvider>(PreferenceProviderProvider).toConstantValue(scope => scope === PreferenceScope.Folder ? folderSettings : undefined);
        container.bind(WorkspaceFilePreferenceProviderFactory).toConstantValue(({ workspaceUri: fileUri }: { workspaceUri: URI }): WorkspaceFilePreferenceProvider => {
            const uri = fileUri.toString();
            createdFor.push(uri);
            const file = new TestWorkspaceFile(settings[uri] ?? {}, uri);
            if (!options.notReady?.includes(uri)) {
                file.markReady();
            }
            files.set(uri, file);
            return file;
        });
        container.bind(PreferenceLanguageOverrideService).toConstantValue(new PreferenceLanguageOverrideService());
        container.bind(WorkspacePreferenceProvider).toSelf().inSingletonScope();
        return {
            provider: container.get(WorkspacePreferenceProvider), createdFor, files,
            setWorkspace: uri => {
                workspace.workspace = fileStat(uri);
                onWorkspaceLocationChanged.fire(workspace.workspace);
            }
        };
    }

    function recordChanges(provider: WorkspacePreferenceProvider): string[] {
        const changes: string[] = [];
        provider.onDidPreferencesChanged(event => changes.push(...event.map(({ preferenceName, overrideIdentifier, oldValue, newValue, scope }: PreferenceProviderDataChange) =>
            `${overrideIdentifier ? `[${overrideIdentifier}].` : ''}${preferenceName}@${PreferenceScope[scope]}: ${oldValue} -> ${newValue}`)));
        return changes;
    }

    const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve));

    it('reads the workspace file once a single folder becomes a workspace file', async () => {
        const { provider, setWorkspace } = createProvider('file:///folder', {
            'file:///folder': { 'window.title': 'folder' },
            'file:///folder.theia-workspace': { 'window.title': 'workspace file' }
        });
        await provider.ready;
        expect(provider.get('window.title')).to.equal('folder');

        setWorkspace('file:///folder.theia-workspace');

        expect(provider.get('window.title')).to.equal('workspace file');
    });

    it('reports the values of the previous workspace file that the new one lacks as removed', async () => {
        const { provider, setWorkspace } = createProvider('file:///untitled.theia-workspace', {
            'file:///untitled.theia-workspace': { 'editor.fontSize': 20, '[json].editor.tabSize': 2, 'window.title': 'untitled' },
            'file:///saved.theia-workspace': { 'window.title': 'saved' }
        });
        await provider.ready;
        const changes = recordChanges(provider);

        setWorkspace('file:///saved.theia-workspace');
        await settle();

        expect(changes).to.deep.equal(['editor.fontSize@Workspace: 20 -> undefined', '[json].editor.tabSize@Workspace: 2 -> undefined']);
    });

    it('compares with the workspace file that is current once it is ready, not with one replaced while loading', async () => {
        const { provider, files, setWorkspace } = createProvider('file:///a.theia-workspace', {
            'file:///a.theia-workspace': { kept: 1, dropped: 2 },
            'file:///c.theia-workspace': { kept: 1 }
        }, { notReady: ['file:///b.theia-workspace', 'file:///c.theia-workspace'] });
        await provider.ready;
        const changes = recordChanges(provider);

        setWorkspace('file:///b.theia-workspace');
        setWorkspace('file:///c.theia-workspace');
        files.get('file:///b.theia-workspace')!.markReady();
        await settle();
        files.get('file:///c.theia-workspace')!.markReady();
        await settle();

        expect(changes).to.deep.equal(['dropped@Workspace: 2 -> undefined']);
    });

    it('creates no delegate for a location change before the workspace service is ready', async () => {
        let resolveReady: () => void = () => { };
        const ready = new Promise<void>(resolve => resolveReady = resolve);
        const { provider, createdFor, setWorkspace } = createProvider('file:///saved.theia-workspace', {}, { ready });

        setWorkspace('file:///saved.theia-workspace');
        expect(createdFor).to.be.empty;

        resolveReady();
        await provider.ready;
        expect(createdFor).to.deep.equal(['file:///saved.theia-workspace']);
    });
});
