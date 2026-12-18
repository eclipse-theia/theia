// *****************************************************************************
// Copyright (C) 2026 Safi Seid-Ahmad, K2view and others.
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

import 'reflect-metadata';

import { expect } from 'chai';
import { ChatSessionArchiveError } from '@theia/ai-chat';
import { ChatSessionArchiveFileAccessImpl } from './chat-session-archive-file-access.js';

disableJSDOM();

const INPUT_SELECTOR = 'input.theia-chat-session-archive-file-input';

class TestFileAccess extends ChatSessionArchiveFileAccessImpl {
    protected override get maxBytes(): number {
        return 4;
    }
}

interface PickedFile {
    size: number;
    arrayBuffer(): Promise<ArrayBuffer>;
}

describe('ChatSessionArchiveFileAccess', () => {
    let restoreDOM: () => void;
    let fileAccess: TestFileAccess;

    beforeEach(() => {
        restoreDOM = enableJSDOM();
        fileAccess = new TestFileAccess();
    });

    afterEach(() => {
        restoreDOM();
    });

    function choose(file: PickedFile): void {
        const input = document.querySelector<HTMLInputElement>(INPUT_SELECTOR)!;
        Object.defineProperty(input, 'files', { value: [file] });
        const event = document.createEvent('Event');
        event.initEvent('change');
        input.dispatchEvent(event);
    }

    it('reads a picked file within the size limit', async () => {
        const picked = fileAccess.pick();
        choose({ size: 3, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer });
        expect(Array.from((await picked)!)).to.deep.equal([1, 2, 3]);
        expect(document.querySelectorAll(INPUT_SELECTOR)).to.have.length(0);
    });

    it('rejects a picked file above the size limit without reading it', async () => {
        let read = false;
        const picked = fileAccess.pick();
        choose({
            size: 5,
            arrayBuffer: async () => {
                read = true;
                return new ArrayBuffer(5);
            }
        });
        try {
            await picked;
        } catch (error) {
            expect(error).to.be.instanceOf(ChatSessionArchiveError);
            expect((error as ChatSessionArchiveError).reason).to.equal('tooLarge');
            expect(read).to.equal(false);
            return;
        }
        expect.fail('expected an error');
    });
});
