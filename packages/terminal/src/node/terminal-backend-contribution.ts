// *****************************************************************************
// Copyright (C) 2017 TypeFox and others.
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

import { injectable, inject, named } from '@theia/core/shared/inversify';
import { ILogger } from '@theia/core/lib/common';
import { TerminalProcess, ProcessManager } from '@theia/process/lib/node';
import { terminalsPath } from '../common/terminal-protocol.js';
import { MessagingService } from '@theia/core/lib/node/messaging/messaging-service';
import { StringBufferingStream } from './buffering-stream.js';

@injectable()
export class TerminalBackendContribution implements MessagingService.Contribution {
    protected readonly decoder = new TextDecoder('utf-8');

    @inject(ProcessManager)
    protected readonly processManager: ProcessManager;

    @inject(ILogger) @named('terminal:TerminalBackendContribution')
    protected readonly logger: ILogger;

    configure(service: MessagingService): void {
        service.registerChannelHandler(`${terminalsPath}/:id`, (params: { id: string }, channel) => {
            const id = parseInt(params.id, 10);
            const termProcess = this.processManager.get(id);
            if (termProcess instanceof TerminalProcess) {
                const output = termProcess.createOutputStream();
                // Create a RPC connection to the terminal process
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                channel.onMessage(e => {
                    termProcess.write(e().readString());
                });

                // Send the output buffered so far in one message, ahead of the output that follows, so that
                // the frontend can replay all of it at the sizes it was produced for before it resizes the terminal.
                // The message is sent even when nothing is buffered, as the frontend fits the terminal after it.
                // The sizes follow the output in the message, each with the index in the output from which it applies.
                let history = '';
                for (let chunk = output.read(); typeof chunk === 'string'; chunk = output.read()) {
                    history += chunk;
                }
                const dimensions = termProcess.getOutputDimensions(history.length);
                const message = channel.getWriteBuffer().writeString(history).writeUint32(dimensions.length);
                for (const { index, cols, rows } of dimensions) {
                    message.writeUint32(index).writeUint32(cols).writeUint32(rows);
                }
                message.commit();

                const buffer = new StringBufferingStream();
                buffer.onData(chunk => {
                    channel.getWriteBuffer().writeString(chunk).commit();
                });
                output.on('data', chunk => {
                    buffer.push(chunk);
                });

                const termProcessCloseHandler = () => {
                    // Data may still be waiting to be read from the output stream;
                    // pull it out before flushing so nothing is lost when the channel closes.
                    // eslint-disable-next-line no-null/no-null
                    while (output.read() !== null) { };
                    buffer.flush();
                    buffer.dispose();
                    output.dispose();
                    channel.close();
                };

                // The close event may have already fired, in which case no listener can catch it anymore.
                const toDisposeOnProcessClose = termProcess.closed
                    ? undefined
                    : termProcess.onClose(termProcessCloseHandler);
                channel.onClose(() => {
                    toDisposeOnProcessClose?.dispose();
                    buffer.dispose();
                    output.dispose();
                });
                // If the process has already closed, run the close handler right away:
                // it delivers the buffered output and closes the channel.
                if (termProcess.closed) {
                    termProcessCloseHandler();
                }
            } else {
                // the process is gone, so nothing will be written on the channel
                channel.close();
            }
        });
    }
}
