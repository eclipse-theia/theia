// *****************************************************************************
// Copyright (C) 2026 STMicroelectronics and others.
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
import { Disposable } from '@theia/core/lib/common/disposable';
import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
import { FileStat } from '@theia/filesystem/lib/common/files';
import type { WorkspaceService } from './workspace-service.js';
import type { WorkspaceStartupSkeletonStorageKeyProvider } from './workspace-startup-skeleton-storage-key-provider.js';

describe('WorkspaceStartupSkeletonStorageKeyProvider', () => {

    let disableJSDOM: () => void;
    let ProviderClass: typeof WorkspaceStartupSkeletonStorageKeyProvider;
    /** A workspace service that changes its workspace as the real one does, without its backend and its roots. */
    let createWorkspaceService: () => { service: WorkspaceService, setWorkspace(workspace: FileStat | undefined): Promise<void> };
    let workspaceService: WorkspaceService;
    let setWorkspace: (workspace: FileStat | undefined) => Promise<void>;
    let provider: WorkspaceStartupSkeletonStorageKeyProvider;

    before(async () => {
        // the shell's and the workspace service's modules need the DOM when they are loaded
        disableJSDOM = enableJSDOM();
        ({ WorkspaceStartupSkeletonStorageKeyProvider: ProviderClass } = await import('./workspace-startup-skeleton-storage-key-provider.js'));
        const { WorkspaceService: WorkspaceServiceClass } = await import('./workspace-service.js');
        class TestWorkspaceService extends WorkspaceServiceClass {
            override setWorkspace(workspace: FileStat | undefined): Promise<void> {
                return super.setWorkspace(workspace);
            }
            protected override updateTitle(): void { }
            protected override async updateWorkspace(): Promise<void> { }
        }
        createWorkspaceService = () => {
            const service = Object.assign(new TestWorkspaceService(), {
                fileService: { watch: () => Disposable.NULL },
                server: { setMostRecentlyUsedWorkspace: async () => { } }
            });
            return { service, setWorkspace: workspace => service.setWorkspace(workspace) };
        };
    });

    after(() => {
        disableJSDOM();
    });

    beforeEach(() => {
        window.location.hash = '';
        ({ service: workspaceService, setWorkspace } = createWorkspaceService());
        provider = new ProviderClass();
        Object.assign(provider, { workspaceService });
        (provider as unknown as { init(): void }).init();
    });

    /** The key that the generated page reads for the current URL. */
    function storageKeyOfUrl(): string {
        return `theia.startupSkeleton${window.location.hash && ':'}${window.location.hash}`;
    }

    it('gives the key of the location that the workspace moved to, before the URL names it', async () => {
        window.location.hash = '/workspace/a';
        expect(provider.getStorageKey()).to.equal('theia.startupSkeleton:#/workspace/a');
        const atEvent: { hash: string, key: string }[] = [];
        workspaceService.onWorkspaceLocationChanged(() => atEvent.push({ hash: window.location.hash, key: provider.getStorageKey() }));

        // as adding a folder to a single-folder workspace or "Save Workspace As" do
        await setWorkspace(FileStat.file('file:///workspace/b.theia-workspace'));

        // the service fires the event before it sets the hash
        expect(atEvent).to.deep.equal([{ hash: '#/workspace/a', key: 'theia.startupSkeleton:#/workspace/b.theia-workspace' }]);
        expect(window.location.hash).to.equal('#/workspace/b.theia-workspace');
        expect(provider.getStorageKey()).to.equal('theia.startupSkeleton:#/workspace/b.theia-workspace');
    });

    it('gives the key that the page reads for the URL that the service sets', async () => {
        window.location.hash = '/workspace/a';
        provider.getStorageKey();

        for (const uri of [
            'file:///home/user/my%20project/a%23b%25c%3Fd/%C3%BCber.theia-workspace',
            'file:///c%3A/Users/user/project.code-workspace',
            'file://server/share/project.theia-workspace',
            // the workspace of a collaboration session that the window joins
            'collaboration:///session'
        ]) {
            await setWorkspace(FileStat.file(uri));
            expect(window.location.hash, uri).not.to.equal('');
            expect(provider.getStorageKey(), uri).to.equal(storageKeyOfUrl());
        }
    });

    it('keeps the key when the URL changes without a move of the workspace', () => {
        window.location.hash = '/workspace/a';
        expect(provider.getStorageKey()).to.equal('theia.startupSkeleton:#/workspace/a');

        // opening another workspace in the same window sets the hash before it reloads
        window.location.hash = '/workspace/b';

        expect(provider.getStorageKey()).to.equal('theia.startupSkeleton:#/workspace/a');
    });

    it('takes the key from the URL when it is first asked for one', async () => {
        // the workspace service reports the location of its workspace while it starts
        await setWorkspace(FileStat.file('file:///workspace/a.theia-workspace'));
        // the URL names what the window shows, whatever the service reported
        window.location.hash = '/workspace/b';

        expect(provider.getStorageKey()).to.equal('theia.startupSkeleton:#/workspace/b');
    });

});
