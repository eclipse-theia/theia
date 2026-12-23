// *****************************************************************************
// Copyright (C) 2018 Ericsson and others.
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

import { expect } from 'chai';
import * as sinon from 'sinon';
import { Container } from '@theia/core/shared/inversify';
import { Event } from '@theia/core/lib/common/event';
import { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import { DefaultUriLabelProviderContribution, DidChangeLabelEvent } from '@theia/core/lib/browser/label-provider';
import { WorkspaceUriLabelProviderContribution } from './workspace-uri-contribution.js';
import URI from '@theia/core/lib/common/uri';
import { WorkspaceVariableContribution } from './workspace-variable-contribution.js';
import { WorkspaceService } from './workspace-service.js';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { FileStat } from '@theia/filesystem/lib/common/files';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { MockEnvVariablesServerImpl } from '@theia/core/lib/browser/test/mock-env-variables-server';
import { FileUri } from '@theia/core/lib/node';
import { OS } from '@theia/core/lib/common/os';
import * as temp from 'temp';

after(() => disableJSDOM());

let container: Container;
let labelProvider: WorkspaceUriLabelProviderContribution;
let roots: FileStat[];
let workspaceService: WorkspaceService;
/** Changes the roots, as `WorkspaceService.updateRoots` does, which resets their names. */
const setRoots = (newRoots: FileStat[]): void => {
    roots = newRoots;
    workspaceService['rootNamesCache'] = undefined;
};
beforeEach(() => {
    roots = [FileStat.dir('file:///workspace')];

    container = new Container();
    container.bind(ApplicationShell).toConstantValue({
        onDidChangeCurrentWidget: () => undefined,
        widgets: []
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
    container.bind(WidgetManager).toConstantValue({
        onDidCreateWidget: Event.None
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
    workspaceService = new WorkspaceService();
    workspaceService.tryGetRoots = () => roots;
    container.bind(WorkspaceService).toConstantValue(workspaceService);
    container.bind(WorkspaceVariableContribution).toSelf().inSingletonScope();
    container.bind(WorkspaceUriLabelProviderContribution).toSelf().inSingletonScope();
    container.bind(FileService).toConstantValue({} as FileService);
    container.bind(EnvVariablesServer).toConstantValue(new MockEnvVariablesServerImpl(FileUri.create(temp.track().mkdirSync())));
    labelProvider = container.get(WorkspaceUriLabelProviderContribution);
});

afterEach(() => {
    roots = undefined!;
    labelProvider = undefined!;
    container = undefined!;
});

describe('WorkspaceUriLabelProviderContribution class', () => {
    const stubs: sinon.SinonStub[] = [];

    afterEach(() => {
        stubs.forEach(s => s.restore());
        stubs.length = 0;
    });

    describe('canHandle()', () => {
        it('should return 0 if the passed in argument is not a FileStat or URI with the "file" scheme', () => {
            expect(labelProvider.canHandle(new URI('user-storage:settings.json'))).eq(0);
            expect(labelProvider.canHandle({ uri: 'file:///home/settings.json' })).eq(0);
        });

        it('should return 10 if the passed in argument is a FileStat or URI with the "file" scheme', () => {
            expect(labelProvider.canHandle(new URI('file:///home/settings.json'))).eq(10);
            expect(labelProvider.canHandle(FileStat.file('file:///home/settings.json'))).eq(10);
        });
    });

    describe('getIcon()', () => {
        it('should return folder icon from the FileStat of a folder', async () => {
            expect(labelProvider.getIcon(FileStat.dir('file:///home/'))).eq(labelProvider.defaultFolderIcon);
        });

        it('should return file icon from a non-folder FileStat', async () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            stubs.push(sinon.stub(DefaultUriLabelProviderContribution.prototype, <any>'getFileIcon').returns(undefined));
            expect(labelProvider.getIcon(FileStat.file('file:///home/test'))).eq(labelProvider.defaultFileIcon);
        });

        it('should return folder icon from a folder FileStat', async () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            stubs.push(sinon.stub(DefaultUriLabelProviderContribution.prototype, <any>'getFileIcon').returns(undefined));
            expect(labelProvider.getIcon(FileStat.dir('file:///home/test'))).eq(labelProvider.defaultFolderIcon);
        });

        it('should return file icon from a file FileStat', async () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            stubs.push(sinon.stub(DefaultUriLabelProviderContribution.prototype, <any>'getFileIcon').returns(undefined));
            expect(labelProvider.getIcon(FileStat.file('file:///home/test'))).eq(labelProvider.defaultFileIcon);
        });

        it('should return what getFileIcon() returns from a URI or non-folder FileStat, if getFileIcon() does not return null or undefined', async () => {
            const ret = 'TestString';
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            stubs.push(sinon.stub(DefaultUriLabelProviderContribution.prototype, <any>'getFileIcon').returns(ret));
            expect(labelProvider.getIcon(new URI('file:///home/test'))).eq(ret);
            expect(labelProvider.getIcon(FileStat.file('file:///home/test'))).eq(ret);
        });

        it('should return the default folder icon for a URI or file stat that corresponds to a workspace root', () => {
            expect(labelProvider.getIcon(new URI('file:///workspace'))).eq(labelProvider.defaultFolderIcon);
            expect(labelProvider.getIcon(FileStat.dir('file:///workspace'))).eq(labelProvider.defaultFolderIcon);
        });
    });

    describe('getName()', () => {
        it('should return the display name of a file from its URI', () => {
            const file = new URI('file:///workspace-2/jacques.doc');
            const name = labelProvider.getName(file);
            expect(name).eq('jacques.doc');
        });

        it('should return the display name of a file from its FileStat', () => {
            const file: FileStat = FileStat.file('file:///workspace-2/jacques.doc');
            const name = labelProvider.getName(file);
            expect(name).eq('jacques.doc');
        });

        it('should return the folder name of a workspace root', () => {
            setRoots([FileStat.dir('file:///home/alice/app'), FileStat.dir('file:///home/bob/lib')]);
            expect(labelProvider.getName(FileStat.dir('file:///home/alice/app'))).eq('app');
        });

        it('should return the unique names of workspace roots sharing a folder name', () => {
            setRoots([FileStat.dir('file:///home/alice/app'), FileStat.dir('file:///home/bob/app')]);
            expect(labelProvider.getName(FileStat.dir('file:///home/alice/app'))).eq('alice/app');
            expect(labelProvider.getName(new URI('file:///home/bob/app'))).eq('bob/app');
        });

        it('should return the folder name of a folder that shares its name with a workspace root', () => {
            setRoots([FileStat.dir('file:///home/alice/app'), FileStat.dir('file:///home/bob/app')]);
            expect(labelProvider.getName(FileStat.dir('file:///home/alice/app/app'))).eq('app');
        });

        it('should notify a change of the name of a workspace root when a root sharing its folder name is added', () => {
            setRoots([FileStat.dir('file:///home/alice/app'), FileStat.dir('file:///home/other')]);
            workspaceService['onWorkspaceChangeEmitter'].fire(roots);
            const events: DidChangeLabelEvent[] = [];
            labelProvider.onDidChange(event => events.push(event));
            setRoots([...roots, FileStat.dir('file:///home/bob/app')]);
            workspaceService['onWorkspaceChangeEmitter'].fire(roots);
            expect(events.some(event => event.affects(new URI('file:///home/alice/app')))).to.be.true;
            expect(events.some(event => event.affects(FileStat.dir('file:///home/alice/app')))).to.be.true;
            expect(events.some(event => event.affects(new URI('file:///home/other')))).to.be.false;
            expect(labelProvider.getName(new URI('file:///home/alice/app'))).eq('alice/app');
        });

        it('should not return the name given to a workspace root in the workspace file', () => {
            // The name is only shown where the folder is referred to as a root, e.g. not when browsing its parent in a file dialog.
            setRoots([FileStat.dir('file:///home/alice/app'), FileStat.dir('file:///home/bob/lib')]);
            sinon.stub(workspaceService, 'getConfiguredRootName').callsFake(uri => uri.isEqual(new URI('file:///home/alice/app')) ? 'My App' : undefined);
            expect(labelProvider.getName(new URI('file:///home/alice/app'))).eq('app');
            expect(labelProvider.getName(FileStat.dir('file:///home/alice/app'))).eq('app');
        });

        it('should notify a change of the labels of a workspace root and its files when the root is given a name in the workspace file', () => {
            setRoots([FileStat.dir('file:///home/alice/app'), FileStat.dir('file:///home/bob/lib')]);
            workspaceService['onWorkspaceChangeEmitter'].fire(roots);
            const events: DidChangeLabelEvent[] = [];
            labelProvider.onDidChange(event => events.push(event));
            sinon.stub(workspaceService, 'getConfiguredRootName').callsFake(uri => uri.isEqual(new URI('file:///home/alice/app')) ? 'My App' : undefined);
            workspaceService['onWorkspaceChangeEmitter'].fire(roots);
            expect(events.some(event => event.affects(new URI('file:///home/alice/app')))).to.be.true;
            expect(events.some(event => event.affects(new URI('file:///home/alice/app/src/index.ts')))).to.be.true;
            expect(events.some(event => event.affects(new URI('file:///home/bob/lib')))).to.be.false;
        });

        it('should append workspaceSuffix when a matching formatter defines one', () => {
            const disposable = labelProvider.registerFormatter({
                scheme: 'file',
                formatting: {
                    label: '${path}',
                    separator: '/',
                    workspaceSuffix: 'SSH: remote'
                }
            });
            try {
                expect(labelProvider.getName(new URI('file:///workspace'))).eq('workspace [SSH: remote]');
                expect(labelProvider.getName(FileStat.dir('file:///workspace'))).eq('workspace [SSH: remote]');

                setRoots([FileStat.dir('file:///home/alice/app'), FileStat.dir('file:///home/bob/app')]);
                expect(labelProvider.getName(new URI('file:///home/alice/app'))).eq('alice/app [SSH: remote]');
            } finally {
                disposable.dispose();
            }
            expect(labelProvider.getName(new URI('file:///home/alice/app'))).eq('alice/app');
        });

        it('should not append workspaceSuffix when a matching formatter omits or empties it', () => {
            const withoutSuffix = labelProvider.registerFormatter({
                scheme: 'file',
                formatting: {
                    label: '${path}',
                    separator: '/'
                }
            });
            try {
                expect(labelProvider.getName(new URI('file:///workspace'))).eq('workspace');
            } finally {
                withoutSuffix.dispose();
            }

            const emptySuffix = labelProvider.registerFormatter({
                scheme: 'file',
                formatting: {
                    label: '${path}',
                    separator: '/',
                    workspaceSuffix: ''
                }
            });
            try {
                expect(labelProvider.getName(new URI('file:///workspace'))).eq('workspace');
            } finally {
                emptySuffix.dispose();
            }
        });

        it('should not append workspaceSuffix when no formatter matches the workspace URI', () => {
            setRoots([FileStat.dir('file://local-host/workspace')]);
            const otherAuthority = labelProvider.registerFormatter({
                scheme: 'file',
                authority: 'remote-host',
                formatting: {
                    label: '${path}',
                    separator: '/',
                    workspaceSuffix: 'Remote'
                }
            });
            const otherScheme = labelProvider.registerFormatter({
                scheme: 'ssh',
                formatting: {
                    label: '${path}',
                    separator: '/',
                    workspaceSuffix: 'SSH'
                }
            });
            try {
                expect(labelProvider.getName(new URI('file://local-host/workspace'))).eq('workspace');
            } finally {
                otherAuthority.dispose();
                otherScheme.dispose();
            }
        });

        it('should not append workspaceSuffix to ordinary files or non-root folders', () => {
            const disposable = labelProvider.registerFormatter({
                scheme: 'file',
                formatting: {
                    label: '${path}',
                    separator: '/',
                    workspaceSuffix: 'SSH: remote'
                }
            });
            try {
                expect(labelProvider.getName(new URI('file:///workspace/jacques.doc'))).eq('jacques.doc');
                expect(labelProvider.getName(FileStat.file('file:///workspace/jacques.doc'))).eq('jacques.doc');
                expect(labelProvider.getName(FileStat.dir('file:///workspace/subfolder'))).eq('subfolder');
            } finally {
                disposable.dispose();
            }
        });

        it('should still ignore configured workspace root names while applying workspaceSuffix', () => {
            setRoots([FileStat.dir('file:///home/alice/app'), FileStat.dir('file:///home/bob/lib')]);
            stubs.push(sinon.stub(workspaceService, 'getConfiguredRootName').callsFake(uri => uri.isEqual(new URI('file:///home/alice/app')) ? 'My App' : undefined));
            const disposable = labelProvider.registerFormatter({
                scheme: 'file',
                formatting: {
                    label: '${path}',
                    separator: '/',
                    workspaceSuffix: 'Remote'
                }
            });
            try {
                expect(labelProvider.getName(new URI('file:///home/alice/app'))).eq('app [Remote]');
                expect(labelProvider.getDetails(new URI('file:///home/alice/app/src/index.ts'))).eq('My App • src');
            } finally {
                disposable.dispose();
            }
        });

        it('should append workspaceSuffix on the fallback path when getRootName returns undefined for a workspace root', () => {
            stubs.push(sinon.stub(workspaceService, 'getRootName').returns(undefined));
            const disposable = labelProvider.registerFormatter({
                scheme: 'file',
                formatting: {
                    label: '${path}',
                    separator: '/',
                    workspaceSuffix: 'SSH: remote'
                }
            });
            try {
                expect(labelProvider.getName(new URI('file:///workspace'))).eq('workspace [SSH: remote]');
            } finally {
                disposable.dispose();
            }
        });
    });

    describe('getDetails()', () => {
        it('should prefix the path of a file with the unique name of its workspace root', () => {
            setRoots([FileStat.dir('file:///home/alice/app'), FileStat.dir('file:///home/bob/app')]);
            expect(labelProvider.getDetails(new URI('file:///home/bob/app/src/index.ts'))).eq('bob/app • src');
        });

        it('should prefix the path of a file with the name given to its workspace root in the workspace file', () => {
            setRoots([FileStat.dir('file:///home/alice/app'), FileStat.dir('file:///home/bob/app')]);
            sinon.stub(workspaceService, 'getConfiguredRootName').callsFake(uri => uri.isEqual(new URI('file:///home/alice/app')) ? 'My App' : undefined);
            expect(labelProvider.getDetails(new URI('file:///home/alice/app/src/index.ts'))).eq('My App • src');
            // A root without a name keeps its unique name
            expect(labelProvider.getDetails(new URI('file:///home/bob/app/src/index.ts'))).eq('bob/app • src');
        });
    });

    describe('getLongName()', () => {
        it('should return the path of a file relative to the workspace from the file\'s URI if the file is in the workspace', () => {
            const file = new URI('file:///workspace/some/very-long/path.js');
            const longName = labelProvider.getLongName(file);
            expect(longName).eq('some/very-long/path.js');
        });

        it('should return the path of a file relative to the workspace from the file\'s FileStat if the file is in the workspace', () => {
            const file: FileStat = FileStat.file('file:///workspace/some/very-long/path.js');
            const longName = labelProvider.getLongName(file);
            expect(longName).eq('some/very-long/path.js');
        });

        it('should return the absolute path of a file from the file\'s URI if the file is not in the workspace', () => {
            const file = new URI('file:///tmp/prout.txt');
            const longName = labelProvider.getLongName(file);

            if (OS.backend.isWindows) {
                expect(longName).eq('\\tmp\\prout.txt');
            } else {
                expect(longName).eq('/tmp/prout.txt');
            }
        });

        it('should return the absolute path of a file from the file\'s FileStat if the file is not in the workspace', () => {
            const file: FileStat = FileStat.file('file:///tmp/prout.txt');
            const longName = labelProvider.getLongName(file);

            if (OS.backend.isWindows) {
                expect(longName).eq('\\tmp\\prout.txt');
            } else {
                expect(longName).eq('/tmp/prout.txt');
            }
        });

        it('should return the path of a file if WorkspaceService returns no roots', () => {
            setRoots([]);
            const file = new URI('file:///tmp/prout.txt');
            const longName = labelProvider.getLongName(file);

            if (OS.backend.isWindows) {
                expect(longName).eq('\\tmp\\prout.txt');
            } else {
                expect(longName).eq('/tmp/prout.txt');
            }
        });
    });

});
