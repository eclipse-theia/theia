// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH and others.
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
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { Emitter } from '@theia/core/lib/common/event';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { expect } from 'chai';
import type { Terminal } from 'xterm';
import type { TerminalWidgetImpl } from './terminal-widget-impl.js';

describe('TerminalWidgetImpl', () => {

    let disableJSDOM: () => void;
    let TerminalWidgetImplClass: typeof TerminalWidgetImpl;

    before(async () => {
        // the widget's modules need the DOM when they are loaded
        disableJSDOM = enableJSDOM();
        ({ TerminalWidgetImpl: TerminalWidgetImplClass } = await import('./terminal-widget-impl.js'));
    });

    after(() => {
        disableJSDOM();
    });

    function createWidget(trust: Promise<boolean>, created: string[]): TerminalWidgetImpl {
        const widget = Object.create(TerminalWidgetImplClass.prototype) as TerminalWidgetImpl;
        Object.assign(widget, {
            options: {},
            term: { cols: 80, rows: 24 },
            logger: new MockLogger(),
            preferences: {},
            workspaceTrustService: { getWorkspaceTrust: () => trust },
            workspaceService: { roots: Promise.resolve([]) },
            shellTerminalServer: {
                create: async (options: { shell?: string }) => {
                    created.push(options.shell ?? '');
                    return 1;
                },
                getProcessInfo: async () => ({ executable: 'test-shell', arguments: [] })
            }
        });
        return widget;
    }

    it('should create the terminal process once the workspace trust is known', async () => {
        const trust = new Deferred<boolean>();
        const created: string[] = [];
        const widget = createWidget(trust.promise, created);
        const terminalId = (widget as unknown as { createTerminal(): Promise<number> }).createTerminal();
        await new Promise(resolve => setTimeout(resolve));
        expect(created).to.be.empty;
        trust.resolve(true);
        expect(await terminalId).to.equal(1);
        expect(created).to.have.lengthOf(1);
    });

    it('should not create a terminal process for a widget closed while the workspace trust is not known', async () => {
        const trust = new Deferred<boolean>();
        const created: string[] = [];
        const widget = createWidget(trust.promise, created);
        const terminalId = widget.start();
        Object.defineProperty(widget, 'isDisposed', { value: true });
        trust.resolve(true);
        expect(await terminalId).to.equal(-1);
        expect(created).to.be.empty;
    });

    interface AttachedTerminal {
        term: Terminal;
        processResizes: number[][];
        /** Delivers a message of the terminal's connection. */
        receive(data: string): void;
        /** Fits the terminal, as the debounced fit does after an update request. */
        fit(): void;
        /** Resolves once the output written so far is parsed. */
        parsed(): Promise<void>;
        updateRequests(): number;
    }

    // An attached terminal whose process writes for 120x30, in a widget that is fitted to 80x24
    async function attachTerminal(): Promise<AttachedTerminal> {
        const { default: xterm } = await import('xterm');
        const term = new xterm.Terminal({ cols: 80, rows: 24 });
        const processResizes: number[][] = [];
        let updateRequests = 0;
        let onConnect: ((path: string, connection: unknown) => void) | undefined;
        let onMessage: ((message: () => { readString(): string }) => void) | undefined;
        const widget = Object.create(TerminalWidgetImplClass.prototype) as TerminalWidgetImpl;
        Object.assign(widget, {
            options: {},
            term,
            termOpened: true,
            _currentTerminalOutput: [],
            needsResize: true,
            update: () => {
                updateRequests++;
            },
            fitAddon: { proposeDimensions: () => ({ cols: 80, rows: 25 }) },
            logger: new MockLogger(),
            terminalService: { getById: () => widget },
            toDispose: new DisposableCollection(),
            toDisposeOnConnect: new DisposableCollection(),
            onDidOpenEmitter: new Emitter<void>(),
            connectionProvider: {
                listen: (_path: string, handler: (path: string, connection: unknown) => void) => {
                    onConnect = handler;
                }
            },
            shellTerminalServer: {
                attach: async (id: number) => id,
                getProcessInfo: async () => ({ executable: 'zsh', arguments: [], dimensions: { cols: 120, rows: 30 } }),
                resize: async (_id: number, cols: number, rows: number) => {
                    processResizes.push([cols, rows]);
                },
                onAttachAttempted: async () => { }
            }
        });
        Object.defineProperty(widget, 'id', { value: 'terminal-1' });

        expect(await widget.start(1)).to.equal(1);
        onConnect!('', {
            onMessage: (handler: typeof onMessage) => {
                onMessage = handler;
            },
            onClose: () => { }
        });
        return {
            term,
            processResizes,
            receive: data => onMessage!(() => ({ readString: () => data })),
            fit: () => (widget as unknown as { doResizeTerminal(): void }).doResizeTerminal(),
            parsed: () => new Promise<void>(resolve => term.write('', resolve)),
            updateRequests: () => updateRequests
        };
    }

    // Before each prompt zsh writes an inverse `%`, pads it with spaces to the width of the terminal and returns
    // over it, then it erases the mark and writes the prompt
    const zshPrompt = '\x1b[7m%\x1b[27m' + ' '.repeat(119) + '\r \r' + 'prompt$ ';

    function lines(term: Terminal): string[] {
        const result: string[] = [];
        for (let i = 0; i < term.buffer.active.length; i++) {
            result.push(term.buffer.active.getLine(i)!.translateToString(true).trimEnd());
        }
        return result;
    }

    it('should replay the output of an attached terminal at the size it was produced for before fitting the terminal', async () => {
        const { term, processResizes, receive, fit, parsed } = await attachTerminal();
        receive(zshPrompt);
        fit();
        await parsed();

        expect(lines(term).filter(line => line.includes('%'))).to.be.empty;
        expect(lines(term)[0]).to.equal('prompt$');
        expect([term.cols, term.rows]).to.deep.equal([80, 24]);
        expect(processResizes).to.deep.equal([[120, 30], [80, 24]]);
        term.dispose();
    });

    it('should not fit an attached terminal before the output replayed on connecting is written', async () => {
        const { term, processResizes, receive, fit, parsed, updateRequests } = await attachTerminal();
        // e.g. the layout changes while the replay is on its way
        fit();
        await parsed();
        expect([term.cols, term.rows]).to.deep.equal([120, 30]);

        const updateRequestsBeforeReplay = updateRequests();
        receive(zshPrompt);
        await parsed();
        expect(updateRequests()).to.be.greaterThan(updateRequestsBeforeReplay);
        fit();
        await parsed();

        expect(lines(term).filter(line => line.includes('%'))).to.be.empty;
        expect(lines(term)[0]).to.equal('prompt$');
        expect([term.cols, term.rows]).to.deep.equal([80, 24]);
        expect(processResizes).to.deep.equal([[120, 30], [80, 24]]);
        term.dispose();
    });

    it('should fit an attached terminal whose process has not written any output yet', async () => {
        const { term, processResizes, receive, fit, parsed, updateRequests } = await attachTerminal();
        fit();
        await parsed();

        const updateRequestsBeforeReplay = updateRequests();
        // the first message is empty when nothing was buffered before connecting
        receive('');
        await parsed();
        expect(updateRequests()).to.be.greaterThan(updateRequestsBeforeReplay);
        fit();
        await parsed();

        expect([term.cols, term.rows]).to.deep.equal([80, 24]);
        expect(processResizes).to.deep.equal([[120, 30], [80, 24]]);
        term.dispose();
    });
});
