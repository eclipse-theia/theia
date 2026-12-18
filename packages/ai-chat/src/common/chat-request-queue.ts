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

import { Disposable, Emitter, Event, generateUuid } from '@theia/core';
import { Deferred } from '@theia/core/lib/common/promise-util';
import type { ChatRequest } from './chat-model.js';
import type { ChatRequestInvocation } from './chat-service.js';

/**
 * A chat request waiting in the queue of a chat session.
 */
export interface QueuedChatRequest {
    readonly id: string;
    /** The request with its own attachments, e.g. images. The session context is added when it is sent. */
    readonly request: ChatRequest;
    /** The agent pinned to the session when the request was queued. */
    readonly pinnedAgentId?: string;
    /** Resources the request needs until it is sent, e.g. pending images. Disposed once it is sent or removed. */
    readonly attachments?: Disposable;
    /**
     * Resolves with the invocation once the request has been sent, or with `undefined` if it was removed from the queue.
     * Rejects if the request could not be sent.
     */
    readonly sent: Deferred<ChatRequestInvocation | undefined>;
}

/**
 * Requests of a chat session waiting to be sent once the session has finished its current request.
 * Kept in memory only.
 */
export class ChatRequestQueue implements Disposable {

    protected readonly onDidChangeEmitter = new Emitter<void>();
    /** Fires whenever the queued requests or the paused state change. */
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    protected _items: QueuedChatRequest[] = [];
    protected _paused = false;

    get items(): readonly QueuedChatRequest[] {
        return this._items;
    }

    get paused(): boolean {
        return this._paused;
    }

    enqueue(request: ChatRequest, pinnedAgentId?: string, attachments?: Disposable): QueuedChatRequest {
        const sent = new Deferred<ChatRequestInvocation | undefined>();
        // Whoever queued the request may not follow it; a request that could not be sent is reported by the sender
        sent.promise.catch(() => undefined);
        const item: QueuedChatRequest = { id: generateUuid(), request, pinnedAgentId, attachments, sent };
        this._items.push(item);
        this.onDidChangeEmitter.fire();
        return item;
    }

    /**
     * Removes the first queued request and returns it. The caller takes over its attachments and settles `sent`.
     */
    shift(): QueuedChatRequest | undefined {
        const item = this._items.shift();
        if (item) {
            this.onDidChangeEmitter.fire();
        }
        return item;
    }

    remove(id: string): void {
        const index = this._items.findIndex(item => item.id === id);
        if (index !== -1) {
            const [removed] = this._items.splice(index, 1);
            this.discard(removed);
            this.onDidChangeEmitter.fire();
        }
    }

    clear(): void {
        if (this._items.length === 0 && !this._paused) {
            return;
        }
        const removed = this._items;
        this._items = [];
        this._paused = false;
        removed.forEach(item => this.discard(item));
        this.onDidChangeEmitter.fire();
    }

    pause(): void {
        if (!this._paused) {
            this._paused = true;
            this.onDidChangeEmitter.fire();
        }
    }

    resume(): void {
        if (this._paused) {
            this._paused = false;
            this.onDidChangeEmitter.fire();
        }
    }

    dispose(): void {
        this._items.forEach(item => this.discard(item));
        this._items = [];
        this.onDidChangeEmitter.dispose();
    }

    protected discard(item: QueuedChatRequest): void {
        item.attachments?.dispose();
        item.sent.resolve(undefined);
    }
}
