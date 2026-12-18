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
import { Disposable } from '@theia/core';
import { ChatRequestQueue } from './chat-request-queue.js';

describe('ChatRequestQueue', () => {
    let queue: ChatRequestQueue;
    let changes: number;

    beforeEach(() => {
        queue = new ChatRequestQueue();
        changes = 0;
        queue.onDidChange(() => changes++);
    });

    afterEach(() => queue.dispose());

    function attachments(): { disposable: Disposable, isDisposed: () => boolean } {
        let disposed = false;
        return { disposable: Disposable.create(() => disposed = true), isDisposed: () => disposed };
    }

    it('returns the requests in the order they were queued', () => {
        queue.enqueue({ text: 'first' });
        queue.enqueue({ text: 'second' });

        expect(queue.shift()?.request.text).to.equal('first');
        expect(queue.shift()?.request.text).to.equal('second');
        expect(queue.shift()).to.be.undefined;
        expect(changes).to.equal(4);
    });

    it('hands the attachments over to the caller of shift', () => {
        const images = attachments();
        queue.enqueue({ text: 'with image' }, undefined, images.disposable);

        const item = queue.shift();

        expect(item?.attachments).to.equal(images.disposable);
        expect(images.isDisposed()).to.be.false;
    });

    it('disposes the attachments of removed and cleared requests', () => {
        const removedImages = attachments();
        const clearedImages = attachments();
        const removed = queue.enqueue({ text: 'removed' }, undefined, removedImages.disposable);
        queue.enqueue({ text: 'cleared' }, undefined, clearedImages.disposable);

        queue.remove(removed.id);
        expect(removedImages.isDisposed()).to.be.true;
        expect(queue.items.map(item => item.request.text)).to.deep.equal(['cleared']);

        queue.clear();
        expect(clearedImages.isDisposed()).to.be.true;
        expect(queue.items).to.be.empty;
    });

    it('resets the paused state when cleared', () => {
        queue.enqueue({ text: 'message' });
        queue.pause();

        queue.clear();

        expect(queue.paused).to.be.false;
    });

    it('fires only when the paused state changes', () => {
        queue.pause();
        queue.pause();
        queue.resume();
        queue.resume();

        expect(changes).to.equal(2);
    });
});
