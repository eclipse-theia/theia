// *****************************************************************************
// Copyright (C) 2027 Aditya Swain and others.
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

import { Emitter, MessageService, URI } from '@theia/core';
import { LabelProvider } from '@theia/core/lib/browser/label-provider';
import { WindowService } from '@theia/core/lib/browser/window/window-service';
import { Container } from '@theia/core/shared/inversify';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { DelegatingFileSystemProvider } from '../common/delegating-file-system-provider.js';
import { FileSystemProvider, FileWatchError, FileWatchErrorType } from '../common/files.js';
import { FileService } from './file-service.js';
import { FileSystemWatcherErrorHandler } from './filesystem-watcher-error-handler.js';

disableJSDOM();

class TestFileService extends FileService {
    constructor(protected override readonly watcherErrorHandler: FileSystemWatcherErrorHandler) {
        super();
    }
}

describe('FileSystemWatcherErrorHandler', () => {

    const first = new URI('file:///workspace/first');
    const second = new URI('file:///workspace/second');

    let warn: sinon.SinonStub;
    let handler: FileSystemWatcherErrorHandler;

    /** The messages shown so far. */
    const messages = (): string[] => warn.getCalls().map(call => call.args[0]);

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    beforeEach(() => {
        warn = sinon.stub().resolves(undefined);
        const container = new Container();
        container.bind(MessageService).toConstantValue({ warn } as unknown as MessageService);
        container.bind(WindowService).toConstantValue({} as WindowService);
        container.bind(LabelProvider).toConstantValue({ getLongName: (uri: URI) => uri.path.toString() } as LabelProvider);
        container.bind(FileSystemWatcherErrorHandler).toSelf();
        handler = container.get(FileSystemWatcherErrorHandler);
    });

    it('names the resource that is not watched', async () => {
        await handler.handleError({ resource: first, type: FileWatchErrorType.Unknown });

        expect(messages()).to.have.lengthOf(1);
        expect(messages()[0]).to.contain("'/workspace/first'").and.not.contain('large workspace');
    });

    it('reports every resource once', async () => {
        await handler.handleError({ resource: first, type: FileWatchErrorType.Unknown });
        await handler.handleError({ resource: first, type: FileWatchErrorType.Unknown });
        await handler.handleError({ resource: second, type: FileWatchErrorType.Unknown });

        expect(messages()).to.have.lengthOf(2);
        expect(messages()[1]).to.contain("'/workspace/second'");
    });

    it('reports an exhausted watch limit once, also after another error', async () => {
        await handler.handleError({ resource: first, type: FileWatchErrorType.Unknown });
        await handler.handleError({ resource: first, type: FileWatchErrorType.WatchLimitReached });
        await handler.handleError({ resource: second, type: FileWatchErrorType.WatchLimitReached });

        expect(messages()).to.have.lengthOf(2);
        expect(messages()[1]).to.contain('large workspace');
    });

    it('assumes an exhausted watch limit if the provider does not tell what failed', async () => {
        await handler.handleError();

        expect(messages()).to.have.lengthOf(1);
        expect(messages()[0]).to.contain('large workspace');
    });

    describe('with a delegating provider', () => {

        let onFileWatchError: Emitter<FileWatchError | void>;

        beforeEach(() => {
            onFileWatchError = new Emitter();
            const provider = {
                onDidChangeCapabilities: new Emitter<void>().event,
                onDidChangeFile: new Emitter().event,
                onFileWatchError: onFileWatchError.event
            } as unknown as FileSystemProvider;
            const fileService = new TestFileService(handler);
            fileService.registerProvider('file', provider);
            fileService.registerProvider('user-storage', new DelegatingFileSystemProvider(provider, {
                uriConverter: {
                    to: resource => resource.withScheme('file'),
                    from: resource => first.isEqualOrParent(resource) ? resource.withScheme('user-storage') : undefined
                }
            }));
        });

        it('reports a failure once although both providers fire it', async () => {
            const handleError = sinon.spy(handler, 'handleError');

            onFileWatchError.fire({ resource: first, type: FileWatchErrorType.Unknown });
            await new Promise(resolve => setTimeout(resolve));

            expect(handleError.callCount).to.equal(2);
            expect(messages()).to.have.lengthOf(1);
            expect(messages()[0]).to.contain("'/workspace/first'");
        });

        it('does not forward the failure of a resource the delegating provider does not expose', async () => {
            const handleError = sinon.spy(handler, 'handleError');

            onFileWatchError.fire({ resource: second, type: FileWatchErrorType.Unknown });
            await new Promise(resolve => setTimeout(resolve));

            expect(handleError.callCount).to.equal(1);
        });
    });
});
