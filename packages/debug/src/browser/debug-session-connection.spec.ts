// *****************************************************************************
// Copyright (C) 2026 1C-Soft LLC and others.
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
let disableJSDOM = enableJSDOM();
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import { DebugProtocol } from '@vscode/debugprotocol';
import { DebugChannel } from '../common/debug-service.js';
import { DebugSessionConnection } from './debug-session-connection.js';
import { timeout } from '@theia/core/lib/common/promise-util';

disableJSDOM();

/** A debug adapter that answers every request with `success: false`. */
class FailingDebugChannel implements DebugChannel {
    protected messageHandler: (message: string) => void = () => { };

    send(content: string): void {
        const request: DebugProtocol.Request = JSON.parse(content);
        const response: DebugProtocol.Response = {
            type: 'response', seq: 0, request_seq: request.seq, command: request.command,
            success: false, message: 'request failed'
        };
        this.receive(response);
    }

    receive(message: DebugProtocol.ProtocolMessage): void {
        this.messageHandler(JSON.stringify(message));
    }

    onMessage(cb: (message: string) => void): void {
        this.messageHandler = cb;
    }

    onError(): void { }
    onClose(): void { }
    close(): void { }
}

/** A debug adapter that never answers requests. */
class SilentDebugChannel implements DebugChannel {
    send(): void { /* never responds */ }
    receive(): void { }
    onMessage(): void { }
    onError(): void { }
    onClose(): void { }
    close(): void { }
}

/** A debug adapter whose messages are given by the test. */
class ScriptedDebugChannel implements DebugChannel {
    protected messageHandler: (message: string) => void = () => { };
    onSend: (request: DebugProtocol.Request) => void = () => { };

    send(content: string): void {
        this.onSend(JSON.parse(content));
    }

    receive(message: DebugProtocol.ProtocolMessage): void {
        this.messageHandler(JSON.stringify(message));
    }

    onMessage(cb: (message: string) => void): void {
        this.messageHandler = cb;
    }

    protected closeHandler: (code: number, reason: string) => void = () => { };
    onClose(cb: (code: number, reason: string) => void): void {
        this.closeHandler = cb;
    }

    fireClose(): void {
        this.closeHandler(0, '');
    }

    onError(): void { }
    close(): void { }
}

describe('DebugSessionConnection', () => {

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    describe('doSendRequest', () => {

        async function expectNoUnhandledRejection(fn: () => Promise<void>): Promise<void> {
            const unhandledRejectionListeners = process.listeners('unhandledRejection');
            process.removeAllListeners('unhandledRejection');
            try {
                const unhandledRejections: unknown[] = [];
                const onUnhandledRejection = (reason: unknown) => unhandledRejections.push(reason);
                process.on('unhandledRejection', onUnhandledRejection);
                try {
                    await fn();
                    // ensure Node.js has fully processed and emitted any unhandled rejections
                    // (unhandled rejections happen asynchronously at the end of the event loop turn)
                    await new Promise(resolve => setImmediate(resolve));
                    expect(unhandledRejections).to.have.length(0);
                } finally {
                    process.off('unhandledRejection', onUnhandledRejection);
                }
            } finally {
                for (const listener of unhandledRejectionListeners) {
                    process.on('unhandledRejection', listener);
                }
            }
        }

        it('no unhandled rejection when a request fails', async () => {
            const channel = new FailingDebugChannel();
            const connection = new DebugSessionConnection('test', async () => channel, undefined);
            await expectNoUnhandledRejection(async () => {
                const response = await connection.sendRequest('threads', {}, 1000).catch(error => error as DebugProtocol.Response);
                expect(response.success).to.be.false;
            });
        });

        it('no unhandled rejection when a request times out', async () => {
            const channel = new SilentDebugChannel();
            const connection = new DebugSessionConnection('test', async () => channel, undefined);
            await expectNoUnhandledRejection(async () => {
                const response = await connection.sendRequest('threads', {}, 30).catch(error => error as DebugProtocol.Response);
                expect(response.success).to.be.false;
                expect(response.message).to.contain('timed out');
            });
        });
    });

    describe('message order', () => {

        function output(text: string): DebugProtocol.OutputEvent {
            return { type: 'event', seq: 0, event: 'output', body: { output: text } };
        }

        it('handles an event sent right after a response once the code awaiting the response has continued', async () => {
            const channel = new ScriptedDebugChannel();
            const connection = new DebugSessionConnection('test', async () => channel, undefined);
            const log: string[] = [];
            connection.on('output', event => log.push(`event ${event.body.output}`));
            channel.onSend = request => {
                const response: DebugProtocol.ThreadsResponse = {
                    type: 'response', seq: 0, request_seq: request.seq, command: request.command, success: true, body: { threads: [] }
                };
                channel.receive(response);
                channel.receive(output('after response'));
            };
            await connection.sendRequest('threads', {});
            log.push('response');
            await timeout(0);
            expect(log).to.deep.equal(['response', 'event after response']);
        });

        it('handles consecutive events in order, without waiting for a new task between them', async () => {
            const channel = new ScriptedDebugChannel();
            const connection = new DebugSessionConnection('test', async () => channel, undefined);
            await connection.sendRequest('threads', {}, 1).catch(() => { /* only to create the channel */ });
            const log: string[] = [];
            connection.on('output', event => log.push(event.body.output));
            channel.receive(output('1'));
            channel.receive(output('2'));
            channel.receive(output('3'));
            await timeout(0);
            expect(log).to.deep.equal(['1', '2', '3']);
        });

        it('handles the messages that arrive with the close before it closes', async () => {
            const channel = new ScriptedDebugChannel();
            const connection = new DebugSessionConnection('test', async () => channel, undefined);
            const log: string[] = [];
            connection.on('output', event => log.push(`output ${event.body.output}`));
            connection.on('terminated', () => log.push('terminated'));
            connection.onDidClose(() => log.push('closed'));
            channel.onSend = request => {
                // The last messages of the adapter and the close arrive in one task.
                channel.receive(output('last line'));
                channel.receive({ type: 'event', seq: 0, event: 'terminated' } as DebugProtocol.TerminatedEvent);
                const response: DebugProtocol.DisconnectResponse = { type: 'response', seq: 0, request_seq: request.seq, command: request.command, success: true };
                channel.receive(response);
                channel.fireClose();
            };
            const result = await connection.sendRequest('disconnect', {});
            expect(result.success).to.be.true;
            await timeout(0);
            expect(log).to.deep.equal(['output last line', 'terminated', 'closed']);
            expect(connection.closed).to.be.true;
        });
    });
});
