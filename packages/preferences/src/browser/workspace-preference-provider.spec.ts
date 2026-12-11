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
import { Emitter, PreferenceProviderProvider, PreferenceScope, URI } from '@theia/core/lib/common';
import { MockPreferenceProvider } from '@theia/core/lib/browser/preferences/test';
import { FileStat } from '@theia/filesystem/lib/common/files';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { WorkspaceFilePreferenceProviderFactory } from './workspace-file-preference-provider.js';
import { WorkspacePreferenceProvider } from './workspace-preference-provider.js';

disableJSDOM();

type WorkspaceServiceStub = Pick<WorkspaceService, 'workspace' | 'isMultiRootWorkspaceOpened' | 'ready' | 'onWorkspaceLocationChanged'>;

describe('WorkspacePreferenceProvider', () => {

    it('reads the workspace file once a single folder becomes a workspace file', async () => {
        const onWorkspaceLocationChanged = new Emitter<FileStat | undefined>();
        const workspace = {
            workspace: { resource: new URI('file:///folder'), isDirectory: true } as FileStat | undefined,
            isMultiRootWorkspaceOpened: false,
            ready: Promise.resolve(),
            onWorkspaceLocationChanged: onWorkspaceLocationChanged.event
        };
        const folderSettings = new MockPreferenceProvider(PreferenceScope.Folder);
        folderSettings.prefs['window.title'] = 'folder';
        folderSettings.markReady();
        const workspaceFile = new MockPreferenceProvider(PreferenceScope.Workspace);
        workspaceFile.prefs['window.title'] = 'workspace file';
        workspaceFile.markReady();
        const container = new Container();
        container.bind<WorkspaceServiceStub>(WorkspaceService).toConstantValue(workspace);
        container.bind<PreferenceProviderProvider>(PreferenceProviderProvider).toConstantValue(scope => scope === PreferenceScope.Folder ? folderSettings : undefined);
        container.bind(WorkspaceFilePreferenceProviderFactory).toConstantValue((() => workspaceFile) as unknown as WorkspaceFilePreferenceProviderFactory);
        container.bind(WorkspacePreferenceProvider).toSelf().inSingletonScope();
        const provider = container.get(WorkspacePreferenceProvider);
        await provider.ready;

        expect(provider.get('window.title')).to.equal('folder');

        workspace.workspace = { resource: new URI('file:///folder.theia-workspace'), isDirectory: false } as FileStat;
        workspace.isMultiRootWorkspaceOpened = true;
        onWorkspaceLocationChanged.fire(workspace.workspace);

        expect(provider.get('window.title')).to.equal('workspace file');
    });
});
