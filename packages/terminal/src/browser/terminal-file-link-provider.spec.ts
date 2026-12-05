// *****************************************************************************
// Copyright (C) 2026 JuliaHub, Inc. and others.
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
// Importing the provider pulls in xterm, which probes a canvas 2d context on load; JSDOM has no
// canvas backend, so stub it out to keep this spec runnable without the native `canvas` package.
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => undefined;

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import * as chai from 'chai';
import { ILogger, OS, QuickInputService } from '@theia/core';
import { OpenHandler, OpenerService } from '@theia/core/lib/browser';
import URI from '@theia/core/lib/common/uri';
import { FileSearchService } from '@theia/file-search/lib/common/file-search-service';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { TerminalWidget } from './base/terminal-widget.js';
import { FileLinkProvider, LocalFileLinkProvider } from './terminal-file-link-provider.js';
import { TerminalWidgetImpl } from './terminal-widget-impl.js';

disableJSDOM();

const expect = chai.expect;

class TestFileLinkProvider extends FileLinkProvider {
    readonly loggedErrors: string[] = [];
    readonly opened: string[] = [];
    readonly openedOptions: unknown[] = [];

    constructor(existingFiles: string[] = [], directories: string[] = []) {
        super();
        const files = new Set(existingFiles.map(uri => new URI(uri).toString()));
        const dirs = new Set(directories.map(uri => new URI(uri).toString()));
        (this as unknown as { logger: ILogger }).logger = {
            error: (message: unknown) => { this.loggedErrors.push(String(message)); }
        } as unknown as ILogger;
        (this as unknown as { fileService: FileService }).fileService = {
            resolve: async (uri: URI) => {
                const key = uri.toString();
                if (dirs.has(key)) {
                    return { isDirectory: true };
                }
                if (files.has(key)) {
                    return { isDirectory: false };
                }
                throw new Error('does not exist');
            }
        } as unknown as FileService;
        const opener: OpenHandler = {
            id: 'test',
            canHandle: () => 1,
            open: async (uri: URI, options?: unknown) => {
                this.opened.push(uri.toString());
                this.openedOptions.push(options);
                return undefined;
            }
        };
        (this as unknown as { openerService: OpenerService }).openerService = {
            getOpener: async () => opener,
            getOpeners: async () => [opener]
        } as unknown as OpenerService;
    }

    exposeToURI(match: string, cwd: URI): Promise<URI | undefined> {
        return this.toURI(match, cwd);
    }
}

class TestLocalFileLinkProvider extends LocalFileLinkProvider {
    readonly loggedErrors: string[] = [];
    readonly opened: string[] = [];
    readonly openedOptions: unknown[] = [];
    readonly quickInputOpened: string[] = [];

    constructor(options: {
        existingFiles?: string[];
        searchResults?: string[];
        workspaceRoots?: string[];
    } = {}) {
        super();
        const files = new Set((options.existingFiles ?? []).map(uri => new URI(uri).toString()));
        const searchResults = options.searchResults ?? [];
        const workspaceRoots = options.workspaceRoots ?? [];
        (this as unknown as { logger: ILogger }).logger = {
            error: (message: unknown) => { this.loggedErrors.push(String(message)); }
        } as unknown as ILogger;
        (this as unknown as { fileService: FileService }).fileService = {
            resolve: async (uri: URI) => {
                if (files.has(uri.toString())) {
                    return { isDirectory: false };
                }
                throw new Error('does not exist');
            }
        } as unknown as FileService;
        const opener: OpenHandler = {
            id: 'test',
            canHandle: () => 1,
            open: async (uri: URI, openOptions?: unknown) => {
                this.opened.push(uri.toString());
                this.openedOptions.push(openOptions);
                return undefined;
            }
        };
        (this as unknown as { openerService: OpenerService }).openerService = {
            getOpener: async () => opener,
            getOpeners: async () => [opener]
        } as unknown as OpenerService;
        (this as unknown as { searchService: FileSearchService }).searchService = {
            find: async () => searchResults
        } as unknown as FileSearchService;
        (this as unknown as { workspaceService: WorkspaceService }).workspaceService = {
            tryGetRoots: () => workspaceRoots.map(root => ({ resource: new URI(root) }))
        } as unknown as WorkspaceService;
        (this as unknown as { quickInputService: QuickInputService }).quickInputService = {
            open: (value: string) => { this.quickInputOpened.push(value); }
        } as unknown as QuickInputService;
    }
}

function terminalWithCwd(cwd: URI): TerminalWidget {
    return { lastCwd: cwd } as unknown as TerminalWidget;
}

function unstartedTerminalWithLastCwd(lastCwd: URI): TerminalWidget {
    const widget = Object.create(TerminalWidgetImpl.prototype) as TerminalWidgetImpl;
    Object.defineProperty(widget, 'cwd', {
        get: () => Promise.reject(new Error('terminal is not started'))
    });
    widget.lastCwd = lastCwd;
    return widget;
}

async function withWindowsBackend(run: () => Promise<void>): Promise<void> {
    const previousBackendIsWindows = OS.backend.isWindows;
    const previousIsWindows = OS.type() === OS.Type.Windows;
    OS.override('isWindows', true);
    (OS.backend as { isWindows: boolean }).isWindows = true;
    try {
        await run();
    } finally {
        OS.override('isWindows', previousIsWindows);
        (OS.backend as { isWindows: boolean }).isWindows = previousBackendIsWindows;
    }
}

describe('FileLinkProvider', () => {

    const cwd = new URI('file:///home/user/project');

    describe('#toURI', () => {

        it('should skip a URL authority path beginning with "//" instead of throwing', async () => {
            const provider = new TestFileLinkProvider();
            // The '//host/path' the file-path regex matches from a printed URL (its ':' is excluded).
            expect(await provider.exposeToURI('//juliahub.com/products/dyad', cwd)).to.equal(undefined);
            expect(await provider.exposeToURI('//github.com/DyadLang/DyadIssues', cwd)).to.equal(undefined);
        });

        it('should still resolve a genuine absolute local path', async () => {
            const provider = new TestFileLinkProvider();
            const uri = await provider.exposeToURI('/home/user/project/file.ts', cwd);
            expect(uri).to.not.equal(undefined);
            expect(uri!.path.toString()).to.equal('/home/user/project/file.ts');
        });

        it('should resolve a POSIX absolute path with the file scheme when cwd is missing or unset', async () => {
            const provider = new TestFileLinkProvider();
            for (const missingCwd of [new URI(), { scheme: '' } as unknown as URI, undefined as unknown as URI]) {
                const uri = await provider.exposeToURI('/tmp/outside.txt', missingCwd);
                expect(uri).to.not.equal(undefined);
                expect(uri!.toString()).to.equal('file:///tmp/outside.txt');
            }
        });

        it('should return undefined for a relative path when cwd has no scheme or is undefined', async () => {
            const provider = new TestFileLinkProvider();
            expect(await provider.exposeToURI('src/file.ts', { scheme: '' } as unknown as URI)).to.equal(undefined);
            expect(await provider.exposeToURI('src/file.ts', undefined as unknown as URI)).to.equal(undefined);
        });

        it('should normalize Windows drive and extended-length paths to canonical file URIs', async () => {
            await withWindowsBackend(async () => {
                const provider = new TestFileLinkProvider();
                const expectedUri = new URI('').withScheme('file').withPath('/c:/Users/dev/file.ts');
                const winCwd = new URI('file:///c:/workspace');
                const driveUri = await provider.exposeToURI('C:\\Users\\dev\\file.ts', winCwd);
                expect(driveUri?.scheme).to.equal('file');
                expect(driveUri?.path.toString()).to.equal(expectedUri.path.toString());
                expect(driveUri?.toString()).to.equal(expectedUri.toString());

                const extendedUri = await provider.exposeToURI('\\\\?\\C:\\Users\\dev\\file.ts', new URI());
                expect(extendedUri?.scheme).to.equal('file');
                expect(extendedUri?.path.toString()).to.equal(expectedUri.path.toString());
                expect(extendedUri?.toString()).to.equal(expectedUri.toString());
            });
        });
    });

    describe('#provideLinks', () => {

        it('should not produce a file link or log an error for a printed URL', async () => {
            const provider = new TestFileLinkProvider();
            const links = await provider.provideLinks('see https://juliahub.com/products/dyad for details', terminalWithCwd(cwd));
            expect(links).to.deep.equal([]);
            expect(provider.loggedErrors).to.deep.equal([]);
        });

        it('should not throw or log for a printed file:// URL', async () => {
            const provider = new TestFileLinkProvider();
            // ':' is excluded, so a file:// URL survives as a '///path' candidate the guard skips;
            // it is not linkified here today. Documents the no-throw behavior — making file:// links
            // clickable would be a separate feature.
            const links = await provider.provideLinks('open file:///home/user/project/file.ts now', terminalWithCwd(cwd));
            expect(links).to.deep.equal([]);
            expect(provider.loggedErrors).to.deep.equal([]);
        });

        it('should linkify and open an existing POSIX absolute path both inside and outside the workspace', async () => {
            const workspaceFile = 'file:///home/user/project/file.ts';
            const externalFile = 'file:///tmp/outside.txt';
            const provider = new TestFileLinkProvider([workspaceFile, externalFile]);

            const links = await provider.provideLinks('/home/user/project/file.ts /tmp/outside.txt:12:4', terminalWithCwd(cwd));
            expect(links).to.have.lengthOf(2);

            await links[0].handle();
            await links[1].handle();
            expect(provider.opened).to.deep.equal([workspaceFile, externalFile]);
            expect(provider.openedOptions).to.deep.equal([
                { selection: { start: { line: 0, character: 0 } } },
                { selection: { start: { line: 11, character: 3 } } }
            ]);
        });

        it('should linkify and open an absolute path when terminal.cwd rejects and lastCwd is empty', async () => {
            const target = 'file:///tmp/outside.txt';
            const provider = new TestFileLinkProvider([target]);
            const links = await provider.provideLinks('open /tmp/outside.txt:5 now', unstartedTerminalWithLastCwd(new URI()));
            expect(links).to.have.lengthOf(1);
            await links[0].handle();
            expect(provider.opened).to.deep.equal([target]);
            expect(provider.openedOptions).to.deep.equal([{ selection: { start: { line: 4, character: 0 } } }]);
            expect(provider.loggedErrors).to.deep.equal([]);
        });

        it('should linkify and open a Windows absolute path in the editor', async () => {
            await withWindowsBackend(async () => {
                const target = new URI('').withScheme('file').withPath('/c:/Users/dev/file.ts').toString();
                const provider = new TestFileLinkProvider([target]);
                const links = await provider.provideLinks('error at C:\\Users\\dev\\file.ts:7:3', terminalWithCwd(new URI('file:///c:/workspace')));
                expect(links).to.have.lengthOf(1);
                await links[0].handle();
                expect(provider.opened).to.deep.equal([target]);
                expect(provider.openedOptions).to.deep.equal([{ selection: { start: { line: 6, character: 2 } } }]);
            });
        });
    });
});

describe('LocalFileLinkProvider', () => {

    const cwd = new URI('file:///home/user/project');

    it('should have lower priority than default link providers', () => {
        const provider = new TestLocalFileLinkProvider();
        expect(provider.priority).to.be.lessThan(0);
    });

    it('should ignore POSIX absolute paths and URL fragments', async () => {
        const provider = new TestLocalFileLinkProvider();
        expect(await provider.provideLinks('/home/user/project/file.ts', terminalWithCwd(cwd))).to.deep.equal([]);
        expect(await provider.provideLinks('/tmp/outside.txt:10:2', terminalWithCwd(cwd))).to.deep.equal([]);
        expect(await provider.provideLinks('see https://juliahub.com/products/dyad', terminalWithCwd(cwd))).to.deep.equal([]);
        expect(await provider.provideLinks('open file:///home/user/project/file.ts', terminalWithCwd(cwd))).to.deep.equal([]);
    });

    it('should ignore Windows absolute paths', async () => {
        await withWindowsBackend(async () => {
            const provider = new TestLocalFileLinkProvider();
            expect(await provider.provideLinks('C:\\Users\\dev\\file.ts:10:2', terminalWithCwd(new URI('file:///c:/workspace')))).to.deep.equal([]);
            expect(await provider.provideLinks('\\\\?\\C:\\Users\\dev\\file.ts', terminalWithCwd(new URI('file:///c:/workspace')))).to.deep.equal([]);
        });
    });

    it('should still resolve relative workspace files and open unmatched relative links in Quick Input', async () => {
        const fileUri = 'file:///home/user/project/src/file.ts';
        const matchingProvider = new TestLocalFileLinkProvider({
            existingFiles: [fileUri],
            searchResults: [fileUri],
            workspaceRoots: [cwd.toString()]
        });
        const matchedLinks = await matchingProvider.provideLinks('error in src/file.ts:10:5', terminalWithCwd(cwd));
        expect(matchedLinks).to.have.lengthOf(1);
        await matchedLinks[0].handle();
        expect(matchingProvider.opened).to.deep.equal([fileUri]);
        expect(matchingProvider.openedOptions).to.deep.equal([{ selection: { start: { line: 9, character: 4 } } }]);
        expect(matchingProvider.quickInputOpened).to.deep.equal([]);

        const fallbackProvider = new TestLocalFileLinkProvider();
        const fallbackLinks = await fallbackProvider.provideLinks('missing.ts', terminalWithCwd(cwd));
        expect(fallbackLinks).to.have.lengthOf(1);
        await fallbackLinks[0].handle();
        expect(fallbackProvider.quickInputOpened).to.deep.equal(['missing.ts']);
    });

    it('should extract line and column positions for relative workspace files on Windows', async () => {
        await withWindowsBackend(async () => {
            const winCwd = new URI('file:///c:/workspace');
            const fileUri = new URI('file:///c:/workspace/src/file.ts').toString();
            const provider = new TestLocalFileLinkProvider({
                existingFiles: [fileUri],
                searchResults: [fileUri],
                workspaceRoots: [winCwd.toString()]
            });
            const links = await provider.provideLinks('error in src/file.ts:10:5', terminalWithCwd(winCwd));
            expect(links).to.have.lengthOf(1);
            await links[0].handle();
            expect(provider.opened).to.deep.equal([fileUri]);
            expect(provider.openedOptions).to.deep.equal([{ selection: { start: { line: 9, character: 4 } } }]);
        });
    });
});
