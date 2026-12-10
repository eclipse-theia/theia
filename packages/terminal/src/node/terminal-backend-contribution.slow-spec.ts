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

import { createTerminalTestContainer } from './test/terminal-test-container.js';
import { expect } from 'chai';
import { BackendApplication } from '@theia/core/lib/node/backend-application';
import { IShellTerminalServer } from '../common/shell-terminal-protocol.js';
import * as http from 'http';
import * as https from 'https';
import { ITerminalServer, terminalsPath } from '../common/terminal-protocol.js';
import { TestWebSocketChannelSetup } from '@theia/core/lib/node/messaging/test/test-web-socket-channel';
import { Channel } from '@theia/core';
import { Process, ProcessManager, TaskTerminalProcess, TaskTerminalProcessFactory, TerminalProcess, TerminalProcessOptions } from '@theia/process/lib/node';
import { MessagingService } from '@theia/core/lib/node/messaging/messaging-service';
import { BasicChannel } from '@theia/core/lib/common/message-rpc/channel';
import { Uint8ArrayReadBuffer, Uint8ArrayWriteBuffer } from '@theia/core/lib/common/message-rpc/uint8-array-message-buffer';
import { isWindows } from '@theia/core/lib/common/os';
import { Container } from '@theia/core/shared/inversify';
import { TerminalBackendContribution } from './terminal-backend-contribution.js';

describe('Terminal Backend Contribution', function (): void {

    this.timeout(10000);
    let server: http.Server | https.Server;
    let shellTerminalServer: IShellTerminalServer;
    let container: Container;
    let taskTerminalProcessFactory: TaskTerminalProcessFactory;
    let processManager: ProcessManager;

    beforeEach(async () => {
        container = createTerminalTestContainer();
        const application = container.get(BackendApplication);
        shellTerminalServer = container.get(IShellTerminalServer);
        taskTerminalProcessFactory = container.get(TaskTerminalProcessFactory);
        processManager = container.get(ProcessManager);
        server = await application.start(3000, 'localhost');
    });

    afterEach(() => {
        const s = server;
        server = undefined!;
        shellTerminalServer = undefined!;
        taskTerminalProcessFactory = undefined!;
        processManager = undefined!;
        s.close();
    });

    it('is data received from the terminal ws server', async () => {
        const terminalId = await shellTerminalServer.create({});
        await new Promise<void>((resolve, reject) => {
            const path = `${terminalsPath}/${terminalId}`;
            const { connectionProvider } = new TestWebSocketChannelSetup({ server, path });

            connectionProvider.listen(path, (path2, channel) => {
                channel.onError(reject);
                channel.onClose(event => reject(new Error(`channel is closed with '${event.code}' code and '${event.reason}' reason`)));
                if (path2 === path) {
                    resolve();
                    channel.close();
                }
            }, false);

        });
    });

    /**
     * Opens a channel to the terminal with the handler that the terminal contribution registers and returns the
     * messages written to it so far. The handler is called directly, so that the messages it writes as the channel
     * opens are recorded without a transport in between.
     */
    const callTerminalChannelHandler = (terminalId: number): {
        messages: string[],
        /** The sizes that follow the output in the first message. */
        dimensions: { index: number, cols: number, rows: number }[],
        channel: BasicChannel,
        isClosed: () => boolean
    } => {
        let channelHandler: ((params: MessagingService.PathParams, channel: Channel) => void) | undefined;
        const contribution = container.getAll<MessagingService.Contribution>(MessagingService.Contribution)
            .find(candidate => candidate instanceof TerminalBackendContribution)!;
        contribution.configure({
            registerChannelHandler: (path, handler) => {
                channelHandler = handler;
            },
            registerConnectionHandler: () => { }
        });
        const messages: string[] = [];
        const dimensions: { index: number, cols: number, rows: number }[] = [];
        const channel = new BasicChannel(() => {
            const writeBuffer = new Uint8ArrayWriteBuffer();
            writeBuffer.onCommit(data => {
                const message = new Uint8ArrayReadBuffer(data);
                messages.push(message.readString());
                if (messages.length === 1) {
                    for (let count = message.readUint32(); count > 0; count--) {
                        dimensions.push({ index: message.readUint32(), cols: message.readUint32(), rows: message.readUint32() });
                    }
                }
            });
            return writeBuffer;
        });
        let closed = false;
        const close = channel.close.bind(channel);
        channel.close = () => {
            closed = true;
            close();
        };
        channelHandler!({ id: String(terminalId) }, channel);
        return { messages, dimensions, channel, isClosed: () => closed };
    };

    // ConPTY on Windows writes control sequences and a window title of its own around the output, so only the written
    // characters are counted. They are characters that a path on Windows cannot contain.
    const countWritten = (output: string): number => output.split('*').length - 1;

    it('sends the output buffered before the connection in one message', async () => {
        const outputLength = 300000;
        const terminalServer = container.get<ITerminalServer>(ITerminalServer);
        const terminalId = await terminalServer.create({
            command: process.execPath,
            args: ['-e', `process.stdout.write('*'.repeat(${outputLength})); setTimeout(() => { }, 10000);`]
        });
        try {
            const terminal = container.get(ProcessManager).get(terminalId) as TerminalProcess;
            await new Promise<void>(resolve => {
                let written = 0;
                terminal.outputStream.on('data', (chunk: string) => {
                    written += countWritten(chunk);
                    if (written >= outputLength) {
                        resolve();
                    }
                });
            });
            const { messages, channel } = callTerminalChannelHandler(terminalId);
            channel.onCloseEmitter.fire({ reason: 'test finished' });
            expect(messages).to.have.lengthOf(1);
            expect(countWritten(messages[0])).to.equal(outputLength);
        } finally {
            await terminalServer.close(terminalId);
        }
    });

    it('sends an empty first message when no output is buffered before the connection', async function (): Promise<void> {
        if (isWindows) {
            // ConPTY writes the output that sets up the screen as soon as the terminal starts.
            this.skip();
        }
        const terminalServer = container.get<ITerminalServer>(ITerminalServer);
        const terminalId = await terminalServer.create({
            command: process.execPath,
            args: ['-e', 'setTimeout(() => { }, 10000);']
        });
        try {
            const { messages, channel } = callTerminalChannelHandler(terminalId);
            channel.onCloseEmitter.fire({ reason: 'test finished' });
            expect(messages).to.deep.equal(['']);
        } finally {
            await terminalServer.close(terminalId);
        }
    });

    it('sends the sizes that the output buffered before the connection was produced for', async function (): Promise<void> {
        if (isWindows) {
            // ConPTY writes output of its own when the terminal is resized.
            this.skip();
        }
        const terminalServer = container.get<ITerminalServer>(ITerminalServer);
        const terminalId = await terminalServer.create({
            command: process.execPath,
            args: ['-e', "process.stdout.write('*'.repeat(10)); process.stdout.on('resize', () => process.stdout.write('#'.repeat(5))); setTimeout(() => { }, 10000);"],
            options: { cols: 120, rows: 30 }
        });
        try {
            const terminal = container.get(ProcessManager).get(terminalId) as TerminalProcess;
            let written = '';
            let onWritten = (): void => { };
            terminal.outputStream.on('data', (chunk: string) => {
                written += chunk;
                onWritten();
            });
            const writtenUpTo = (end: string): Promise<void> => new Promise<void>(resolve => {
                onWritten = () => {
                    if (written.endsWith(end)) {
                        resolve();
                    }
                };
                onWritten();
            });
            await writtenUpTo('*'.repeat(10));
            await terminalServer.resize(terminalId, 100, 30);
            await writtenUpTo('#'.repeat(5));

            const { messages, dimensions, channel } = callTerminalChannelHandler(terminalId);
            channel.onCloseEmitter.fire({ reason: 'test finished' });
            expect(messages).to.deep.equal(['*'.repeat(10) + '#'.repeat(5)]);
            expect(dimensions).to.deep.equal([{ index: 0, cols: 120, rows: 30 }, { index: 10, cols: 100, rows: 30 }]);
        } finally {
            await terminalServer.close(terminalId);
        }
    });

    it('closes the channel to a terminal that is gone', () => {
        const { messages, isClosed } = callTerminalChannelHandler(-2);
        expect(messages).to.be.empty;
        expect(isClosed()).to.be.true;
    });

    it('preserves the terminal output when the channel is opened after the process is closed but before it is unregistered', async () => {
        const marker = 'THEIA_OUTPUT_MARKER';
        const term = await startTaskTerminalProcess({ command: 'echo', args: [marker] });
        await waitForProcessClose(term);

        // The exited task terminal is still registered, so it can be attached (see #9409)
        await shellTerminalServer.attach(term.id);
        expect(processManager.get(term.id)).to.not.be.undefined;

        const data = await openTerminalChannel(term.id, async () => {
            // The frontend calls onAttachAttempted only once the channel is open (see #18346);
            // only then the exited task terminal is unregistered.
            await shellTerminalServer.onAttachAttempted(term.id);
            expect(processManager.get(term.id)).to.be.undefined;
        });
        expect(data).to.contain(marker);
    });

    async function startTaskTerminalProcess(options: TerminalProcessOptions): Promise<TaskTerminalProcess> {
        const term = taskTerminalProcessFactory(options);
        await new Promise<void>(resolve => term.onStart(() => resolve()));
        return term;
    }

    function waitForProcessClose(process: Process): Promise<void> {
        if (process.closed) {
            return Promise.resolve();
        }
        return new Promise<void>(resolve => process.onClose(() => resolve()));
    }

    /**
     * Opens a terminal channel and returns the received data once the channel is closed.
     * The onOpen callback runs as soon as the channel is open.
     */
    function openTerminalChannel(
        terminalId: number,
        onOpen?: (channel: Channel) => void | Promise<void>
    ): Promise<string> {
        return new Promise((resolve, reject) => {
            const path = `${terminalsPath}/${terminalId}`;
            const { connectionProvider } = new TestWebSocketChannelSetup({ server, path });
            const data: string[] = [];

            connectionProvider.listen(path, (_path, channel) => {
                channel.onError(reject);

                channel.onClose(() => onOpenPromise.then(() => resolve(data.join(''))));

                channel.onMessage(e => {
                    data.push(e().readString());
                });

                const onOpenPromise = onOpen
                    ? Promise.resolve()
                        .then(() => onOpen(channel))
                        .catch(err => {
                            channel.close();
                            reject(err);
                        })
                    : Promise.resolve();
            }, false);
        });
    }
});
