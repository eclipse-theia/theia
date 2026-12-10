// *****************************************************************************
// Copyright (C) 2026 Maksim Kachurin and others.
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
// `webview` transitively pulls in frontend modules that touch `document` and the frontend application config at load time.
let disableJSDOM = enableJSDOM();
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }
// xterm.js (pulled in transitively) calls HTMLCanvasElement.prototype.getContext at load time, which JSDOM does not implement.
const canvasProto = (globalThis as { HTMLCanvasElement?: { prototype: { getContext?: unknown } } }).HTMLCanvasElement?.prototype;
if (canvasProto) {
    canvasProto.getContext = () => undefined;
}

import { expect } from 'chai';
import { BinaryBuffer, BinaryBufferReadableStream } from '@theia/core/lib/common/buffer';
import { WebviewWidget } from './webview.js';

disableJSDOM();

describe('WebviewWidget', () => {

    // `loadResource` builds the cache URL through `Endpoint`, which reads `self.location`.
    before(() => { disableJSDOM = enableJSDOM(); });
    after(() => disableJSDOM());

    interface Read {
        uri: string;
        etag: string | undefined;
    }

    interface Loaded {
        reads: Read[];
        cacheMatches: string[];
        cachePuts: string[];
        status: number | undefined;
    }

    /** Requests `requestPath` from a webview with the given resource roots. */
    async function loadResource(localResourceRoots: string[], requestPath: string, requestQuery: string = ''): Promise<Loaded> {
        const loaded: Loaded = { reads: [], cacheMatches: [], cachePuts: [], status: undefined };
        const widget = Object.create(WebviewWidget.prototype);
        Object.assign(widget, {
            _contentOptions: { localResourceRoots },
            resourceCache: {
                match: async (url: string) => { loaded.cacheMatches.push(url); return { body: () => BinaryBuffer.fromString('cached'), eTag: 'cached-etag' }; },
                put: async (url: string) => { loaded.cachePuts.push(url); },
                delete: async () => { }
            },
            fileService: {
                readFileStream: async (uri: { toString(skipEncoding?: boolean): string }, options?: { etag?: string }) => {
                    loaded.reads.push({ uri: uri.toString(true), etag: options?.etag });
                    return { value: BinaryBufferReadableStream.fromBuffer(BinaryBuffer.fromString('fresh')), etag: 'fresh-etag' };
                }
            },
            doSend: (channel: string, data: { status: number }) => { loaded.status = data.status; }
        });
        await widget.loadResource(requestPath, requestQuery);
        return loaded;
    }

    it('serves a file resource under a file root through the resource cache', async () => {
        const loaded = await loadResource(['file:///home/user/project'], '/file///home/user/project/media/style.css');

        expect(loaded.status).to.equal(200);
        expect(loaded.reads).to.deep.equal([{ uri: 'file:///home/user/project/media/style.css', etag: 'cached-etag' }]);
        expect(loaded.cachePuts).to.have.length(1);
    });

    it('serves a resource requested in the old vscode-resource form under a file root', async () => {
        // `preprocessHtml` rewrites `vscode-resource:/home/user/...` to `theia-resource/file/home/user/...`.
        const loaded = await loadResource(['file:///home/user/project'], '/file/home/user/project/media/style.css');

        expect(loaded.status).to.equal(200);
        expect(loaded.reads.map(read => read.uri)).to.deep.equal(['file:///home/user/project/media/style.css']);
    });

    it('compares the authority of a UNC root case-insensitively', async () => {
        // The root is serialized with a lower-case authority, the request keeps the authority as the plugin wrote it.
        const loaded = await loadResource(['file://server/share/project'], '/file//SERVER/share/project/media/style.css');

        expect(loaded.status).to.equal(200);
        expect(loaded.reads.map(read => read.uri)).to.have.length(1);
    });

    it('does not serve a resource of another scheme whose path is under a root', async () => {
        const loaded = await loadResource(['file:///home/user/project'], '/https//example.com/home/user/project/media/style.css');

        expect(loaded.status).to.equal(404);
        expect(loaded.reads).to.be.empty;
    });

    it('does not serve a resource of another authority whose path is under a root', async () => {
        const loaded = await loadResource(['http://localhost:3000/hostedPlugin/acme_sample'], '/http//example.com/hostedPlugin/acme_sample/media/style.css');

        expect(loaded.status).to.equal(404);
        expect(loaded.reads).to.be.empty;
    });

    it('does not serve an http resource whose path leaves its root through .. segments', async () => {
        const loaded = await loadResource(['http://localhost:3000/hostedPlugin/acme_sample'], '/http//localhost:3000/hostedPlugin/acme_sample/..%2F..%2Fother');

        expect(loaded.status).to.equal(404);
        expect(loaded.reads).to.be.empty;
    });

    it('does not serve an http resource whose path could leave its root on the server', async () => {
        const root = 'http://localhost:3000/hostedPlugin/acme_sample';
        for (const segment of ['%25252e%25252e', '.%25252e', '%25252e.', '..%25252F..', '..%25255C..', '%EF%BC%8E%EF%BC%8E']) {
            const loaded = await loadResource([root], `/http//localhost:3000/hostedPlugin/acme_sample/${segment}/other`);

            expect(loaded.status, segment).to.equal(404);
            expect(loaded.reads, segment).to.be.empty;
        }
    });

    it('does not serve a file resource whose path leaves its root through .. segments', async () => {
        // `..` segments separated by slashes, by backslashes, and followed by spaces.
        for (const path of ['media%2F..%2F..%2Fother%2Ffile.txt', '..%5C..%5Cother%5Cfile.txt', '..%20%2Fother%2Ffile.txt']) {
            const loaded = await loadResource(['file:///home/user/project'], `/file///home/user/project/${path}`);

            expect(loaded.status, path).to.equal(404);
            expect(loaded.reads, path).to.be.empty;
        }
    });

    it('serves a resource in a folder whose name starts with a dot', async () => {
        const loaded = await loadResource(['file:///home/user/project'], '/file///home/user/project/.media/style.css');

        expect(loaded.status).to.equal(200);
        expect(loaded.reads.map(read => read.uri)).to.deep.equal(['file:///home/user/project/.media/style.css']);
    });

    it('rejects ambiguous HTTP filenames before reading from the file service', async () => {
        const root = 'https://example.com/media';
        // The fullwidth percent sign (U+FF05) becomes an ASCII percent sign (U+0025) after NFKC normalization.
        for (const filename of ['100% complete.txt', '100％ complete.txt']) {
            const segment = encodeURIComponent(encodeURIComponent(filename));
            const loaded = await loadResource([root], `/https//example.com/media/${segment}`);

            expect(loaded.status, filename).to.equal(404);
            expect(loaded.reads, filename).to.be.empty;
        }
    });

    it('preserves an encoded HTTP query value', async () => {
        const loaded = await loadResource(['https://example.com/media'], '/https//example.com/media/data.json', 'q=a%26b');

        expect(loaded.status).to.equal(200);
        expect(loaded.reads).to.deep.equal([{ uri: 'https://example.com/media/data.json?q=a%26b', etag: undefined }]);
    });

    it('compares HTTP roots using the canonical origin', async () => {
        const loaded = await loadResource(['https://example.com:443/media'], '/https//example.com/media/style.css');

        expect(loaded.status).to.equal(200);
        expect(loaded.reads).to.deep.equal([{ uri: 'https://example.com/media/style.css', etag: undefined }]);
    });

    it('does not serve a resource in a sibling HTTP directory', async () => {
        const loaded = await loadResource(['https://example.com/media'], '/https//example.com/media-other/style.css');

        expect(loaded.status).to.equal(404);
        expect(loaded.reads).to.be.empty;
    });

    it('serves an http resource under its root without the resource cache', async () => {
        const loaded = await loadResource(['http://localhost:3000/hostedPlugin/acme_sample'], '/http//localhost:3000/hostedPlugin/acme_sample/media/style.css');

        expect(loaded.status).to.equal(200);
        expect(loaded.reads).to.deep.equal([{ uri: 'http://localhost:3000/hostedPlugin/acme_sample/media/style.css', etag: undefined }]);
        expect(loaded.cacheMatches).to.be.empty;
        expect(loaded.cachePuts).to.be.empty;
    });

});
