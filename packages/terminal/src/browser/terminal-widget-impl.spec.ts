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
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { Emitter } from '@theia/core/lib/common/event';
import { Uint8ArrayReadBuffer, Uint8ArrayWriteBuffer } from '@theia/core/lib/common/message-rpc/uint8-array-message-buffer';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { expect } from 'chai';
import type { Terminal } from 'xterm';
import type { TerminalWidgetImpl } from './terminal-widget-impl.js';
import type { ILogger } from '@theia/core/lib/common/logger';
import type { Channel } from '@theia/core/lib/common/message-rpc/channel';
import type { ServiceConnectionProvider } from '@theia/core/lib/browser/messaging/service-connection-provider';
import { PanelLayout, Widget } from '@theia/core/shared/@lumino/widgets';
import type { TerminalWidgetOptions } from './base/terminal-widget.js';
import type { TerminalService } from './base/terminal-service.js';
import type { TerminalSearchWidget } from './search/terminal-search-widget.js';
import type { ShellTerminalServerProxy } from '../common/shell-terminal-protocol.js';
import type { TerminalPreferences } from '../common/terminal-preferences.js';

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

    describe('deferred start', () => {

        let TestTerminalWidgetClass: TestTerminalWidgetConstructor;
        let widget: TestTerminalWidget;
        let container: Widget;

        before(() => {
            TestTerminalWidgetClass = createTestTerminalWidgetClass(TerminalWidgetImplClass);
        });

        beforeEach(() => {
            container = new Widget();
            container.layout = new PanelLayout();
            Widget.attach(container, document.body);
        });

        afterEach(() => {
            Widget.detach(container);
            container.dispose();
        });

        /** Adds the widget to the container, which is attached and visible unless hidden before. */
        function add(w: Widget): void {
            (container.layout as PanelLayout).addWidget(w);
        }

        it('defers the start until the widget is shown', async () => {
            container.hide();
            widget = new TestTerminalWidgetClass();
            add(widget);
            widget.startWhenShown();
            await settle();
            expect(widget.startCalls).to.deep.equal([]);
            expect(widget.terminalId).to.equal(-1);

            container.show();
            await settle();
            expect(widget.startCalls).to.deep.equal([undefined]);
            expect(widget.terminalId).to.equal(100);
        });

        it('starts right away when the widget is visible', async () => {
            widget = new TestTerminalWidgetClass();
            add(widget);
            widget.startWhenShown();
            await settle();
            expect(widget.startCalls).to.deep.equal([undefined]);
        });

        it('starts a deferred terminal when it is attached to a visible parent', async () => {
            widget = new TestTerminalWidgetClass();
            widget.startWhenShown();
            await settle();
            expect(widget.startCalls).to.deep.equal([]);

            add(widget);
            await settle();
            expect(widget.startCalls).to.deep.equal([undefined]);
        });

        it('starts a deferred terminal only once', async () => {
            container.hide();
            widget = new TestTerminalWidgetClass();
            add(widget);
            widget.startWhenShown();
            container.show();
            container.hide();
            container.show();
            await settle();
            expect(widget.startCalls).to.deep.equal([undefined]);
        });

        it('reports no child processes while it is not started', async () => {
            container.hide();
            widget = new TestTerminalWidgetClass();
            add(widget);
            widget.startWhenShown();
            expect(await widget.hasChildProcesses()).to.equal(false);
            expect(widget.childProcessesQueried).to.equal(false);

            container.show();
            await settle();
            expect(await widget.hasChildProcesses()).to.equal(true);
            expect(widget.childProcessesQueried).to.equal(true);
        });

        it('keeps text sent before it is connected and delivers it in order once it is', async () => {
            container.hide();
            widget = new TestTerminalWidgetClass();
            add(widget);
            widget.startWhenShown();
            widget.sendText('first');
            widget.sendText('second');
            expect(widget.sent).to.deep.equal([]);
            expect(widget.pending).to.deep.equal(['first', 'second']);

            container.show();
            await settle();
            expect(widget.sent).to.deep.equal(['first', 'second']);
            expect(widget.pending).to.deep.equal([]);

            widget.sendText('third');
            await settle();
            expect(widget.sent).to.deep.equal(['first', 'second', 'third']);
        });

        it('drops text sent to a pseudo terminal that is not connected', () => {
            widget = new TestTerminalWidgetClass();
            widget.options = { isPseudoTerminal: true };
            widget.sendText('ignored');
            expect(widget.pending).to.deep.equal([]);
        });

        it('restores a user terminal that was never started without starting it until shown', async () => {
            container.hide();
            widget = new TestTerminalWidgetClass();
            add(widget);
            widget.restoreState({ terminalId: -1, titleLabel: 'Terminal' });
            await settle();
            expect(widget.startCalls).to.deep.equal([]);
            expect(widget.attachCalls).to.deep.equal([]);

            container.show();
            await settle();
            expect(widget.startCalls).to.deep.equal([undefined]);
        });

        it('restores a terminal with a process by attaching to it right away', async () => {
            container.hide();
            widget = new TestTerminalWidgetClass();
            add(widget);
            widget.restoreState({ terminalId: 42, titleLabel: 'Terminal' });
            await settle();
            expect(widget.startCalls).to.deep.equal([42]);
            expect(widget.attachCalls).to.deep.equal([42]);
        });

        it('restores a terminal of another kind as before, attaching even without a process', async () => {
            container.hide();
            widget = new TestTerminalWidgetClass('task');
            add(widget);
            widget.restoreState({ terminalId: -1, titleLabel: 'Task' });
            await settle();
            expect(widget.startCalls).to.deep.equal([-1]);
            expect(widget.attachCalls).to.deep.equal([-1]);
        });
    });

    interface AttachedTerminal {
        term: Terminal;
        processResizes: number[][];
        /** Delivers a message of the terminal's connection, followed by the sizes that its output was produced for. */
        receive(data: string, dimensions?: { index: number, cols: number, rows: number }[]): void;
        /** Closes the terminal's connection. */
        close(): void;
        /** Fits the terminal, as the debounced fit does after an update request. */
        fit(): void;
        /** Resolves once the output written so far is parsed. */
        parsed(): Promise<void>;
        updateRequests(): number;
    }

    // An attached terminal whose process writes for 120x30 unless given, in a widget that is fitted to 80x24
    async function attachTerminal(processDimensions = { cols: 120, rows: 30 }): Promise<AttachedTerminal> {
        const { default: xterm } = await import('xterm');
        const term = new xterm.Terminal({ cols: 80, rows: 24 });
        const processResizes: number[][] = [];
        let updateRequests = 0;
        let onConnect: ((path: string, connection: unknown) => void) | undefined;
        const listening = new Deferred<void>();
        let onMessage: ((message: () => Uint8ArrayReadBuffer) => void) | undefined;
        let onClose: (() => void) | undefined;
        const widget = Object.create(TerminalWidgetImplClass.prototype) as TerminalWidgetImpl;
        Object.assign(widget, {
            options: {},
            term,
            termOpened: true,
            _currentTerminalOutput: [],
            pendingText: [],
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
                    listening.resolve();
                }
            },
            shellTerminalServer: {
                attach: async (id: number) => id,
                getProcessInfo: async () => ({ executable: 'zsh', arguments: [], dimensions: processDimensions }),
                resize: async (_id: number, cols: number, rows: number) => {
                    processResizes.push([cols, rows]);
                },
                onAttachAttempted: async () => { }
            }
        });
        Object.defineProperty(widget, 'id', { value: 'terminal-1' });

        // the widget waits for the connection before it tells the backend that it attached
        const started = widget.start(1);
        await listening.promise;
        onConnect!('', {
            onMessage: (handler: typeof onMessage) => {
                onMessage = handler;
            },
            onClose: (handler: typeof onClose) => {
                onClose = handler;
            }
        });
        expect(await started).to.equal(1);
        return {
            term,
            processResizes,
            receive: (data, dimensions = [{ index: 0, cols: 120, rows: 30 }]) => {
                const message = new Uint8ArrayWriteBuffer().writeString(data).writeUint32(dimensions.length);
                for (const { index, cols, rows } of dimensions) {
                    message.writeUint32(index).writeUint32(cols).writeUint32(rows);
                }
                const contents = message.getCurrentContents();
                onMessage!(() => new Uint8ArrayReadBuffer(contents));
            },
            close: () => onClose!(),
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

    it('should replay each part of the output of an attached terminal at the size it was produced for', async () => {
        // zsh wrote a prompt for 120 columns, then the terminal was narrowed to 100 columns and a command was run
        const { term, processResizes, receive, fit, parsed } = await attachTerminal({ cols: 100, rows: 30 });
        const narrowPrompt = '\x1b[7m%\x1b[27m' + ' '.repeat(99) + '\r \r' + 'prompt$ ';
        receive(zshPrompt + 'ls\r\nfile\r\n' + narrowPrompt, [{ index: 0, cols: 120, rows: 30 }, { index: zshPrompt.length, cols: 100, rows: 30 }]);
        fit();
        await parsed();

        expect(lines(term).filter(line => line)).to.deep.equal(['prompt$ ls', 'file', 'prompt$']);
        expect([term.cols, term.rows]).to.deep.equal([80, 24]);
        expect(processResizes).to.deep.equal([[100, 30], [80, 24]]);
        term.dispose();
    });

    it('should fit an attached terminal whose connection closes before the output replayed on connecting arrives', async () => {
        const { term, processResizes, close, fit, parsed, updateRequests } = await attachTerminal();
        fit();
        await parsed();
        expect([term.cols, term.rows]).to.deep.equal([120, 30]);

        const updateRequestsBeforeClose = updateRequests();
        close();
        expect(updateRequests()).to.be.greaterThan(updateRequestsBeforeClose);
        fit();
        await parsed();

        expect([term.cols, term.rows]).to.deep.equal([80, 24]);
        expect(processResizes).to.deep.equal([[120, 30], [80, 24]]);
        term.dispose();
    });
});

/** A {@link TerminalWidgetImpl} that records how it is started and what is sent to its process. */
interface TestTerminalWidget extends TerminalWidgetImpl {
    /** The ids passed to `start()`, `undefined` for a new terminal. */
    readonly startCalls: (number | undefined)[];
    /** The ids passed to `attachTerminal()`. */
    readonly attachCalls: number[];
    /** The text written to the connection, in order. */
    readonly sent: string[];
    /** Whether the server was asked for child processes. */
    readonly childProcessesQueried: boolean;
    /** The text kept until the terminal is connected. */
    readonly pending: string[];
}

type TestTerminalWidgetConstructor = new (kind?: string) => TestTerminalWidget;

/**
 * The widget with the collaborators of its start, connection and process queries replaced, so that
 * the deferral of the start can be exercised without xterm, a backend or a container.
 */
function createTestTerminalWidgetClass(base: typeof TerminalWidgetImpl): TestTerminalWidgetConstructor {
    return class TestTerminalWidget extends base {

        readonly startCalls: (number | undefined)[] = [];
        readonly attachCalls: number[] = [];
        readonly sent: string[] = [];
        childProcessesQueried = false;

        protected nextTerminalId = 100;

        override options: TerminalWidgetOptions = {};

        protected override readonly logger = {
            warn: () => { },
            error: () => { }
        } as unknown as ILogger;

        protected override readonly terminalService = {
            getById: () => undefined
        } as unknown as TerminalService;

        protected override readonly preferences = {
            'terminal.integrated.enablePersistentSessions': true
        } as unknown as TerminalPreferences;

        protected override readonly shellTerminalServer = {
            onAttachAttempted: async () => { },
            getProcessId: async (id: number) => id + 1000,
            hasChildProcesses: async () => {
                this.childProcessesQueried = true;
                return true;
            },
            close: () => { }
        } as unknown as ShellTerminalServerProxy;

        protected override readonly connectionProvider = {
            listen: (_path: string, onConnection: (path: string, connection: Channel) => void) => {
                const connection = {
                    onMessage: () => Disposable.NULL,
                    onClose: () => Disposable.NULL,
                    getWriteBuffer: () => ({
                        writeString: (text: string) => ({ commit: () => { this.sent.push(text); } })
                    })
                } as unknown as Channel;
                onConnection(_path, connection);
            }
        } as unknown as ServiceConnectionProvider;

        constructor(kind: 'user' | string = 'user') {
            super();
            this.terminalKind = kind;
            this.searchBox = new Widget() as unknown as TerminalSearchWidget;
            this.term = {
                cols: 80,
                rows: 24,
                onData: () => Disposable.NULL,
                onBinary: () => Disposable.NULL
            } as unknown as TerminalWidgetImpl['term'];
        }

        override start(id?: number): Promise<number> {
            this.startCalls.push(id);
            return super.start(id);
        }

        protected override createTerminal(): Promise<number> {
            return Promise.resolve(this.nextTerminalId++);
        }

        protected override attachTerminal(id: number): Promise<number> {
            this.attachCalls.push(id);
            return Promise.resolve(this.nextTerminalId++);
        }

        protected override onUpdateRequest(): void {
            // no xterm to open
        }

        get pending(): string[] {
            return this.pendingText;
        }
    };
}

/** Lets the asynchronous start and connection settle. */
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));
