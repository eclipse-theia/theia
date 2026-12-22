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

import { expect } from 'chai';
import { Emitter, Event, URI } from '@theia/core';
import { DelegatingFileSystemProvider } from './delegating-file-system-provider.js';
import {
    FileChange, FileSystemProvider, FileSystemProviderCapabilities, FileUpdateOptions, FileUpdateResult
} from './files.js';
import type { TextDocumentContentChangeEvent } from '@theia/core/shared/vscode-languageserver-protocol';

describe('DelegatingFileSystemProvider.updateFile', () => {
    it('forwards the converted underlying resource, not the delegating URI', async () => {
        const seen: URI[] = [];
        const delegate = {
            capabilities: FileSystemProviderCapabilities.Update,
            onDidChangeFile: new Emitter<readonly FileChange[]>().event,
            onFileWatchError: new Emitter<void>().event,
            onDidChangeCapabilities: Event.None,
            updateFile: (resource: URI, _changes: TextDocumentContentChangeEvent[], _opts: FileUpdateOptions): Promise<FileUpdateResult> => {
                seen.push(resource);
                return Promise.resolve({} as FileUpdateResult);
            }
        } as unknown as FileSystemProvider;

        const provider = new DelegatingFileSystemProvider(delegate, {
            uriConverter: {
                to: resource => resource.withScheme('file'),
                from: () => undefined
            }
        });

        await provider.updateFile(new URI('user-storage:/settings.json'), [], {} as FileUpdateOptions);

        expect(seen.map(resource => resource.toString())).to.deep.equal(['file:///settings.json']);
    });
});
