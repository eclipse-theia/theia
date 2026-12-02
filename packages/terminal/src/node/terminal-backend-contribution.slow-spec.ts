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
import { BackendApplication } from '@theia/core/lib/node/backend-application';
import { IShellTerminalServer } from '../common/shell-terminal-protocol.js';
import * as http from 'http';
import * as https from 'https';
import { ITerminalServer, terminalsPath } from '../common/terminal-protocol.js';
import { TestWebSocketChannelSetup } from '@theia/core/lib/node/messaging/test/test-web-socket-channel';
import { MessagingService } from '@theia/core/lib/node/messaging/messaging-service';
import { BasicChannel, Channel } from '@theia/core/lib/common/message-rpc/channel';
import { Uint8ArrayReadBuffer, Uint8ArrayWriteBuffer } from '@theia/core/lib/common/message-rpc/uint8-array-message-buffer';
import { isWindows } from '@theia/core/lib/common/os';
import { Container } from '@theia/core/shared/inversify';
import { ProcessManager, TerminalProcess } from '@theia/process/lib/node';
import { expect } from 'chai';
import { TerminalBackendContribution } from './terminal-backend-contribution.js';

describe('Terminal Backend Contribution', function (): void {

    this.timeout(10000);
    let server: http.Server | https.Server;
    let shellTerminalServer: IShellTerminalServer;
    let container: Container;

    beforeEach(async () => {
        container = createTerminalTestContainer();
        const application = container.get(BackendApplication);
        shellTerminalServer = container.get(IShellTerminalServer);
        server = await application.start(3000, 'localhost');
    });

    afterEach(() => {
        const s = server;
        server = undefined!;
        shellTerminalServer = undefined!;
        s.close();
    });

    it('is data received from the terminal ws server', async () => {
        const terminalId = await shellTerminalServer.create({});
        await new Promise<void>((resolve, reject) => {
            const path = `${terminalsPath}/${terminalId}`;
            const { connectionProvider } = new TestWebSocketChannelSetup({ server, path });

            connectionProvider.listen(path, (path2, channel) => {
                channel.onError(reject);
                channel.onClose(event => reject(new Error(`channel is closed with '${event.code}' code and '${event.reason}' reason}`)));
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
    const openTerminalChannel = (terminalId: number): { messages: string[], channel: BasicChannel } => {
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
        const channel = new BasicChannel(() => {
            const writeBuffer = new Uint8ArrayWriteBuffer();
            writeBuffer.onCommit(data => messages.push(new Uint8ArrayReadBuffer(data).readString()));
            return writeBuffer;
        });
        channelHandler!({ id: String(terminalId) }, channel);
        return { messages, channel };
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
            const { messages, channel } = openTerminalChannel(terminalId);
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
            const { messages, channel } = openTerminalChannel(terminalId);
            channel.onCloseEmitter.fire({ reason: 'test finished' });
            expect(messages).to.deep.equal(['']);
        } finally {
            await terminalServer.close(terminalId);
        }
    });

});
