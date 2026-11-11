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

// A CommonJS module whose exports cannot be detected statically, so it is imported as a whole.
import xterm, { type Terminal, type IMarker } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import { WebglAddon } from 'xterm-addon-webgl';
import { inject, injectable, named, postConstruct } from '@theia/core/shared/inversify';
import { ContributionProvider, Disposable, Event, Emitter, ILogger, DisposableCollection, Channel, OS, generateUuid } from '@theia/core';
import {
    Widget, Message, StatefulWidget, isFirefox, MessageLoop, KeyCode, ExtractableWidget, ContextMenuRenderer,
    DecorationStyle
} from '@theia/core/lib/browser';
import { isOSX } from '@theia/core/lib/common';
import { WorkspaceService, WorkspaceTrustService } from '@theia/workspace/lib/browser';
import { ShellTerminalServerProxy, IShellTerminalPreferences } from '../common/shell-terminal-protocol.js';
import { terminalsPath } from '../common/terminal-protocol.js';
import { IBaseTerminalServer, TerminalProcessInfo, TerminalExitReason } from '../common/base-terminal-protocol.js';
import { TerminalWatcher } from '../common/terminal-watcher.js';
import {
    TerminalWidgetOptions, TerminalWidget, TerminalDimensions, TerminalExitStatus, TerminalLocationOptions,
    TerminalLocation,
    TerminalBuffer,
    TerminalBlock,
    TerminalBlockBoundary,
    TerminalCommandHistoryState,
    TerminalCollection
} from './base/terminal-widget.js';
import { Deferred, timeout } from '@theia/core/lib/common/promise-util';
import { TerminalPreferences } from '../common/terminal-preferences.js';
import URI from '@theia/core/lib/common/uri';
import { TerminalService } from './base/terminal-service.js';
import { TerminalSearchWidgetFactory, TerminalSearchWidget } from './search/terminal-search-widget.js';
import { TerminalCopyOnSelectionHandler } from './terminal-copy-on-selection-handler.js';
import { TerminalThemeService } from './terminal-theme-service.js';
import { CommandLineOptions, ShellCommandBuilder } from '@theia/process/lib/common/shell-command-builder';
import { Key } from '@theia/core/lib/browser/keys';
import { nls } from '@theia/core/lib/common/nls';
import { TerminalMenus } from './terminal-frontend-contribution.js';
import debounce from 'p-debounce';
import { MarkdownString, MarkdownStringImpl } from '@theia/core/lib/common/markdown-rendering/markdown-string';
import { EnhancedPreviewWidget } from '@theia/core/lib/browser/widgets/enhanced-preview-widget';
import { MarkdownRenderer, MarkdownRendererFactory } from '@theia/core/lib/browser/markdown-rendering/markdown-renderer';
import { RemoteConnectionProvider, ServiceConnectionProvider } from '@theia/core/lib/browser/messaging/service-connection-provider';
import { ColorRegistry } from '@theia/core/lib/browser/color-registry';
import { ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { cleanTerminalTitle, guessShellTypeFromExecutable } from '../common/shell-type.js';
import { TerminalCommandHistoryStateFactory } from './terminal-command-history.js';
import { TerminalBlockOverlayController, TerminalBlockOverlayControllerFactory } from './terminal-block-overlay-controller.js';

export const TERMINAL_WIDGET_FACTORY_ID = 'terminal';

export interface TerminalWidgetFactoryOptions extends Partial<TerminalWidgetOptions> {
    /**
     * An opaque, unique string per terminal. Historically a date string, but
     * it should not be interpreted as a date. Callers should use
     * {@link nextTerminalCreationToken} to obtain a value that is guaranteed
     * unique within the current process.
     */
    created: string
}

let terminalCreationCounter = 0;
/**
 * Produce a token suitable for {@link TerminalWidgetFactoryOptions.created}
 * that is guaranteed unique within the current process. Combines the current
 * wall-clock time with a monotonically increasing counter so callers cannot
 * accidentally collide even when constructing terminals within the same
 * millisecond.
 */
export function nextTerminalCreationToken(): string {
    return `${Date.now()}-${terminalCreationCounter++}`;
}

export const TerminalContribution = Symbol('TerminalContribution');
export interface TerminalContribution {
    onCreate(term: TerminalWidgetImpl): void;
}

class TerminalBufferImpl implements TerminalBuffer {
    constructor(private readonly term: Terminal) {
    }

    get length(): number {
        return this.term.buffer.active.length;
    };
    getLines(start: number, length: number, trimRight: boolean = false): string[] {
        const result: string[] = [];
        const activeBuffer = this.term.buffer.active;

        if (start < 0) {
            return [];
        }

        const end = Math.min(start + length, activeBuffer.length);
        for (let i = start; i < end; i++) {
            const line = activeBuffer.getLine(i);
            if (!line) {
                continue;
            }
            result.push(line.translateToString(trimRight));
        }

        return result;
    }

}

@injectable()
export class TerminalWidgetImpl extends TerminalWidget implements StatefulWidget, ExtractableWidget, EnhancedPreviewWidget {
    readonly isExtractable: boolean = true;
    secondaryWindow: Window | undefined;
    location: TerminalLocationOptions;

    static LABEL = nls.localizeByDefault('Terminal');

    exitStatus: TerminalExitStatus | undefined;

    protected terminalKind = 'user';
    protected _terminalId = -1;
    protected readonly onTermDidClose = new Emitter<TerminalWidget>();
    protected fitAddon: FitAddon;
    protected webglAddon: WebglAddon;
    protected term: Terminal;
    protected searchBox: TerminalSearchWidget;
    protected restored = false;
    protected closeOnDispose = true;
    protected waitForConnection: Deferred<Channel> | undefined;
    protected linkHover: HTMLDivElement;
    protected linkHoverButton: HTMLAnchorElement;
    protected lastTouchEnd: TouchEvent | undefined;
    protected lastMousePosition: { x: number, y: number } | undefined;
    protected isAttachedCloseListener: boolean = false;
    protected shown = false;
    /** The pending {@link startWhenShown} request, if the widget has not been shown yet. */
    protected deferredStart: { id?: number } | undefined;
    /** Text sent before the terminal was connected, delivered once it is. */
    protected pendingText: string[] = [];
    protected enhancedPreviewNode: Node | undefined;
    protected styleElement: HTMLStyleElement | undefined;
    override lastCwd = new URI();
    override hasUserTitle = false;
    protected _shellName: string | undefined;

    @inject(WorkspaceService) protected readonly workspaceService: WorkspaceService;
    @inject(WorkspaceTrustService) protected readonly workspaceTrustService: WorkspaceTrustService;
    @inject(RemoteConnectionProvider) protected readonly connectionProvider: ServiceConnectionProvider;
    @inject(TerminalWidgetOptions) options: TerminalWidgetOptions;
    @inject(ShellTerminalServerProxy) protected readonly shellTerminalServer: ShellTerminalServerProxy;
    @inject(TerminalWatcher) protected readonly terminalWatcher: TerminalWatcher;
    @inject(ILogger) @named('terminal:TerminalWidgetImpl')
    protected override readonly logger: ILogger;
    @inject('terminal-dom-id') readonly _terminalDOMId: string;
    @inject(TerminalPreferences) protected readonly preferences: TerminalPreferences;
    @inject(ContributionProvider) @named(TerminalContribution) protected readonly terminalContributionProvider: ContributionProvider<TerminalContribution>;
    @inject(TerminalService) protected readonly terminalService: TerminalService;
    @inject(TerminalSearchWidgetFactory) protected readonly terminalSearchBoxFactory: TerminalSearchWidgetFactory;
    @inject(TerminalCopyOnSelectionHandler) protected readonly copyOnSelectionHandler: TerminalCopyOnSelectionHandler;
    @inject(TerminalThemeService) protected readonly themeService: TerminalThemeService;
    @inject(ColorRegistry) protected readonly colorRegistry: ColorRegistry;
    @inject(ShellCommandBuilder) protected readonly shellCommandBuilder: ShellCommandBuilder;
    @inject(ContextMenuRenderer) protected readonly contextMenuRenderer: ContextMenuRenderer;
    @inject(MarkdownRendererFactory) protected readonly markdownRendererFactory: MarkdownRendererFactory;
    @inject(TerminalCommandHistoryStateFactory) protected readonly commandHistoryStateFactory: TerminalCommandHistoryStateFactory;
    @inject(ContextKeyService) protected readonly contextKeyService: ContextKeyService;
    @inject(TerminalBlockOverlayControllerFactory) protected readonly blockOverlayControllerFactory: TerminalBlockOverlayControllerFactory;

    protected _markdownRenderer: MarkdownRenderer | undefined;
    protected get markdownRenderer(): MarkdownRenderer {
        this._markdownRenderer ||= this.markdownRendererFactory();
        return this._markdownRenderer;
    }

    protected readonly onDidOpenEmitter = new Emitter<void>();
    readonly onDidOpen: Event<void> = this.onDidOpenEmitter.event;

    protected readonly onDidOpenFailureEmitter = new Emitter<void>();
    readonly onDidOpenFailure: Event<void> = this.onDidOpenFailureEmitter.event;

    protected readonly onSizeChangedEmitter = new Emitter<{ cols: number; rows: number; }>();
    readonly onSizeChanged: Event<{ cols: number; rows: number; }> = this.onSizeChangedEmitter.event;

    protected readonly onDataEmitter = new Emitter<string>();
    readonly onData: Event<string> = this.onDataEmitter.event;

    protected readonly onOutputEmitter = new Emitter<string>();
    readonly onOutput: Event<string> = this.onOutputEmitter.event;

    protected readonly onKeyEmitter = new Emitter<{ key: string, domEvent: KeyboardEvent }>();
    readonly onKey: Event<{ key: string, domEvent: KeyboardEvent }> = this.onKeyEmitter.event;

    protected readonly onMouseEnterLinkHoverEmitter = new Emitter<MouseEvent>();
    readonly onMouseEnterLinkHover: Event<MouseEvent> = this.onMouseEnterLinkHoverEmitter.event;

    protected readonly onMouseLeaveLinkHoverEmitter = new Emitter<MouseEvent>();
    readonly onMouseLeaveLinkHover: Event<MouseEvent> = this.onMouseLeaveLinkHoverEmitter.event;

    protected readonly onShellTypeChangedEmiter = new Emitter<string>();
    readonly onShellTypeChanged: Event<string> = this.onShellTypeChangedEmiter.event;

    protected readonly toDisposeOnConnect = new DisposableCollection();

    protected readonly commandSeparatorDecorations = new DisposableCollection();

    protected readonly toDisposeOnCommandHistory = new DisposableCollection();
    protected outputStartMarker: IMarker | undefined;
    protected promptStartMarker: IMarker | undefined;
    protected blockOverlayController: TerminalBlockOverlayController | undefined;

    private _buffer: TerminalBuffer;
    override get buffer(): TerminalBuffer {
        return this._buffer;
    }

    private _currentTerminalOutput: string[];
    protected enableCommandSeparator: boolean;
    protected enableCommandBlockActions: boolean;
    private _commandHistoryState?: TerminalCommandHistoryState;
    protected nextCommandBlockId = 0;
    override get commandHistoryState(): TerminalCommandHistoryState | undefined {
        return this._commandHistoryState;
    }

    @postConstruct()
    protected init(): void {
        this.id = this._terminalDOMId;
        const initialTitle = this.options.title || TerminalWidgetImpl.LABEL;
        this.title.label = initialTitle;
        this.title.caption = initialTitle;
        this.setIconClass();

        // Declare 'terminalFocus' as a local context key on this widget's DOM scope so that
        // terminal-scoped keybindings (e.g. ctrlcmd+v) take precedence over global bindings
        // for the same keystroke when focus is inside the terminal.
        // See KeybindingRegistry.selectBindingByLocalContext.
        const localContext = this.contextKeyService.createScoped(this.node);
        localContext.createKey('terminalFocus', true);
        this.toDispose.push(localContext);

        if (this.options.kind) {
            this.terminalKind = this.options.kind;
        }

        if (this.options.destroyTermOnClose === true) {
            this.toDispose.push(Disposable.create(() =>
                this.term.dispose()
            ));
        }

        this.location = this.options.location || TerminalLocation.Panel;

        this.title.closable = true;
        this.addClass('terminal-container');

        this.term = new xterm.Terminal({
            cursorBlink: this.preferences['terminal.integrated.cursorBlinking'],
            cursorStyle: this.preferences['terminal.integrated.cursorStyle'] === 'line' ? 'bar' : this.preferences['terminal.integrated.cursorStyle'],
            cursorWidth: this.preferences['terminal.integrated.cursorWidth'],
            fontFamily: this.preferences['terminal.integrated.fontFamily'],
            fontSize: this.preferences['terminal.integrated.fontSize'],
            fontWeight: this.preferences['terminal.integrated.fontWeight'],
            fontWeightBold: this.preferences['terminal.integrated.fontWeightBold'],
            drawBoldTextInBrightColors: this.preferences['terminal.integrated.drawBoldTextInBrightColors'],
            letterSpacing: this.preferences['terminal.integrated.letterSpacing'],
            lineHeight: this.preferences['terminal.integrated.lineHeight'],
            scrollback: this.preferences['terminal.integrated.scrollback'],
            fastScrollSensitivity: this.preferences['terminal.integrated.fastScrollSensitivity'],
            theme: this.themeService.theme,
            // Enables proposed API to allow parsing of OSC 133 sequences for command tracking.
            allowProposedApi: this.preferences['terminal.integrated.enableCommandHistory']
        });
        this._buffer = new TerminalBufferImpl(this.term);
        this._currentTerminalOutput = [];

        this.fitAddon = new FitAddon();
        this.term.loadAddon(this.fitAddon);

        this.webglAddon = new WebglAddon();
        this.term.loadAddon(this.webglAddon);

        this.initializeLinkHover();

        this.toDispose.push(this.preferences.onPreferenceChanged(change => {
            this.updateConfig();
            if (change.preferenceName === 'terminal.integrated.enableCommandBlockActions') {
                this.updateBlockOverlayController();
            } else if (change.preferenceName === 'terminal.integrated.enableCommandHistory') {
                this.updateCommandHistoryHandlers();
            }
            this.needsResize = true;
            this.update();
        }));
        this.updateCommandHistoryConfig();
        this.updateCommandHistoryHandlers();
        this.updateBlockOverlayController();

        this.toDispose.push(this.themeService.onDidChange(() => {
            this.term.options.theme = this.themeService.theme;
            this.setIconClass();
        }));
        this.attachCustomKeyEventHandler();
        const titleChangeListenerDispose = this.term.onTitleChange((title: string) => {
            if (this.options.useServerTitle && !this.hasUserTitle) {
                const cleaned = cleanTerminalTitle(title);
                if (cleaned) {
                    // If the command is a known shell, update the tracked shell name
                    const shellType = guessShellTypeFromExecutable(cleaned);
                    if (shellType) {
                        this._shellName = shellType;
                    }
                    this.title.label = cleaned;
                    this.title.caption = cleaned;
                } else if (this._shellName) {
                    // CWD/prompt title, show the current shell name
                    this.title.label = this._shellName;
                    this.title.caption = this._shellName;
                }
            }
        });
        this.toDispose.push(titleChangeListenerDispose);

        this.toDispose.push(this.terminalWatcher.onTerminalError(({ terminalId, error, attached }) => {
            if (terminalId === this.terminalId) {
                this.exitStatus = { code: undefined, reason: TerminalExitReason.Process };
                this.logger.error(`The terminal process terminated. Cause: ${error}`);
                if (!attached) {
                    this.dispose();
                }
            }
        }));
        this.toDispose.push(this.terminalWatcher.onTerminalExit(({ terminalId, code, reason, attached }) => {
            if (terminalId === this.terminalId) {
                if (reason) {
                    this.exitStatus = { code, reason };
                } else {
                    this.exitStatus = { code, reason: TerminalExitReason.Process };
                }
                if (!attached) {
                    this.deferredFinalizeCommandHistory();
                }
            }
        }));
        this.toDispose.push(this.toDisposeOnConnect);
        this.toDispose.push(this.commandSeparatorDecorations);
        this.toDispose.push(Disposable.create(
            () => this.toDisposeOnCommandHistory.dispose()
        ));
        this.toDispose.push(Disposable.create(() => {
            this.outputStartMarker?.dispose();
            this.promptStartMarker?.dispose();
        }));
        this.toDispose.push(this.shellTerminalServer.onDidCloseConnection(() => {
            const disposable = this.shellTerminalServer.onDidOpenConnection(() => {
                disposable.dispose();
                this.reconnectTerminalProcess();
            });
            this.toDispose.push(disposable);
        }));
        this.toDispose.push(this.onTermDidClose);
        this.toDispose.push(this.onDidOpenEmitter);
        this.toDispose.push(this.onDidOpenFailureEmitter);
        this.toDispose.push(this.onSizeChangedEmitter);
        this.toDispose.push(this.onDataEmitter);
        this.toDispose.push(this.onKeyEmitter);
        this.toDispose.push(this.onShellTypeChangedEmiter);

        const touchEndListener = (event: TouchEvent) => {
            if (this.node.contains(event.target as Node)) {
                this.lastTouchEnd = event;
            }
        };
        document.addEventListener('touchend', touchEndListener, { passive: true });
        this.onDispose(() => {
            document.removeEventListener('touchend', touchEndListener);
        });

        const mouseListener = (event: MouseEvent) => {
            this.lastMousePosition = { x: event.x, y: event.y };
        };
        this.node.addEventListener('mousemove', mouseListener);
        this.onDispose(() => {
            this.node.removeEventListener('mousemove', mouseListener);
        });

        const contextMenuListener = (event: MouseEvent) => {
            event.preventDefault();
            event.stopPropagation();
            this.contextMenuRenderer.render({ menuPath: TerminalMenus.TERMINAL_CONTEXT_MENU, anchor: event, context: this.node });
        };
        this.node.addEventListener('contextmenu', contextMenuListener);
        this.onDispose(() => this.node.removeEventListener('contextmenu', contextMenuListener));

        this.toDispose.push(this.term.onSelectionChange(() => {
            if (this.copyOnSelection) {
                this.copyOnSelectionHandler.copy(this.term.getSelection());
            }
        }));

        this.toDispose.push(this.term.onResize(data => {
            this.onSizeChangedEmitter.fire(data);
        }));

        this.toDispose.push(this.term.onData(data => {
            this.onDataEmitter.fire(data);
        }));

        this.toDispose.push(this.term.onBinary(data => {
            this.onDataEmitter.fire(data);
        }));

        this.toDispose.push(this.term.onKey(data => {
            this.onKeyEmitter.fire(data);
        }));

        this.toDispose.push(this.term.onWriteParsed(() => {
            if (this._currentTerminalOutput.length > 0) {
                const terminalOutput = this._currentTerminalOutput.join('');
                this._currentTerminalOutput = [];
                this.onOutputEmitter.fire(terminalOutput);
            }
        }));

        for (const contribution of this.terminalContributionProvider.getContributions()) {
            contribution.onCreate(this);
        }

        this.searchBox = this.terminalSearchBoxFactory(this.term);
        this.toDispose.push(this.searchBox);
    }

    get kind(): 'user' | string {
        return this.terminalKind;
    }

    override get collection(): TerminalCollection | undefined {
        return this.options.collection;
    }

    override get attributes(): { readonly [key: string]: string | null } | undefined {
        return this.options.attributes;
    }

    updateConfig(): void {
        this.setCursorBlink(this.preferences.get('terminal.integrated.cursorBlinking'));
        this.setCursorStyle(this.preferences.get('terminal.integrated.cursorStyle'));
        this.setCursorWidth(this.preferences.get('terminal.integrated.cursorWidth'));
        this.term.options.fontFamily = this.preferences.get('terminal.integrated.fontFamily');
        this.term.options.fontSize = this.preferences.get('terminal.integrated.fontSize');
        this.term.options.fontWeight = this.preferences.get('terminal.integrated.fontWeight');
        this.term.options.fontWeightBold = this.preferences.get('terminal.integrated.fontWeightBold');
        this.term.options.drawBoldTextInBrightColors = this.preferences.get('terminal.integrated.drawBoldTextInBrightColors');
        this.term.options.letterSpacing = this.preferences.get('terminal.integrated.letterSpacing');
        this.term.options.lineHeight = this.preferences.get('terminal.integrated.lineHeight');
        this.term.options.scrollback = this.preferences.get('terminal.integrated.scrollback');
        this.term.options.fastScrollSensitivity = this.preferences.get('terminal.integrated.fastScrollSensitivity');
        this.updateCommandHistoryConfig();
    }

    protected updateCommandHistoryConfig(): void {
        const enabled = this.preferences.get('terminal.integrated.enableCommandHistory', false);
        this.term.options.allowProposedApi = enabled;
        this.enableCommandSeparator = enabled
            ? this.preferences.get('terminal.integrated.enableCommandSeparator', false)
            : false;
        this.enableCommandBlockActions = enabled
            ? this.preferences.get('terminal.integrated.enableCommandBlockActions', false)
            : false;
        if (enabled && !this._commandHistoryState) {
            this._commandHistoryState = this.commandHistoryStateFactory();
        } else if (!enabled && this._commandHistoryState) {
            this._commandHistoryState.dispose();
            this._commandHistoryState = undefined;
        }

    }

    /**
     * Registers or deregisters command history handlers based on the current preference state.
     *
     * Manages the OSC 133 handler that tracks command lifecycle events. OSC 133 is an iTerm2
     * escape-sequence family marking events such as command start and prompt display
     * (see https://iterm2.com/documentation-escape-codes.html). We use a customized subset:
     *
     *   - prompt_started: emitted when the prompt is shown (command output ends)
     *   - command_started;<hex-encoded-command>: emitted when a command begins
     *
     * Command output is read directly from xterm's buffer using markers to track line positions,
     * avoiding the need to intercept and sanitize raw terminal data.
     */
    protected updateCommandHistoryHandlers(): void {
        this.toDisposeOnCommandHistory.dispose();
        this.resetCommandOutputMarker();
        this.resetCommandMarker();
        this.updateBlockOverlayController();

        if (this._commandHistoryState && !this._commandHistoryState.currentCommand) {
            this.promptStartMarker = this.term.registerMarker(0);
        }
        if (!this._commandHistoryState) {
            return;
        }
        this.toDisposeOnCommandHistory.push(
            this.term.parser.registerOscHandler(133, (oscPayload: string) => {
                if (!this._commandHistoryState) {
                    return false;
                }
                if (oscPayload === 'prompt_started') {
                    if (this._commandHistoryState.currentCommand) {
                        this.finishCurrentCommand();
                    }
                    this.promptStartMarker?.dispose();
                    this.promptStartMarker = this.term.registerMarker(0);
                    if (this.enableCommandSeparator) {
                        this.addCommandSeparator();
                    }
                } else if (oscPayload.startsWith('command_started')) {
                    const command = oscPayload.split(';')[1];
                    if (!command) {
                        return false;
                    }
                    this.startNewCommand(command);
                }
                return true;
            })
        );
    }

    protected resetCommandOutputMarker(): void {
        this.outputStartMarker?.dispose();
        this.outputStartMarker = undefined;
    }

    protected resetCommandMarker(): void {
        this.promptStartMarker?.dispose();
        this.promptStartMarker = undefined;
    }

    protected startNewCommand(hexEncodedCommand: string): void {
        if (!this._commandHistoryState) {
            return;
        }
        this.outputStartMarker?.dispose();
        this.outputStartMarker = this.term.registerMarker(0);
        this._commandHistoryState.startCommand(hexEncodedCommand);
    }

    protected finishCurrentCommand(): void {
        if (!this._commandHistoryState) {
            return;
        }
        const startMarker = this.outputStartMarker;
        const endMarker = this.term.registerMarker(0);
        const startLine = startMarker?.line ?? -1;
        const endLine = endMarker?.line ?? -1;

        let output = '';
        if (startLine >= 0 && endLine >= 0) {
            output = this._buffer.getLines(startLine, endLine - startLine, true).join('\n');
        }

        const block: TerminalBlock = {
            id: String(++this.nextCommandBlockId),
            command: this._commandHistoryState.currentCommand,
            output,
        };

        if (this.enableCommandBlockActions && this.blockOverlayController && this.promptStartMarker) {
            // The controller takes ownership of both markers
            this.blockOverlayController.addBlock(block, this.promptStartMarker, endMarker);
        } else {
            this.promptStartMarker?.dispose();
            endMarker.dispose();
        }

        this.logger.debug('Terminal command result captured:', { command: block.command, output: block.output, outputLength: block.output.length });
        this._commandHistoryState.finishCommand(block);
        this.resetCommandOutputMarker();
        this.promptStartMarker = undefined;
    }

    protected connectionClosed = false;
    protected waitingForConnectionCloseToDispose = false;

    protected finalizeAndDispose(): void {
        // enqueue a callback after all pending xterm writes drain
        this.term.write('', () => {
            if (this.isDisposed) { return; }
            if (this._commandHistoryState?.currentCommand) {
                this.finishCurrentCommand();
            }
            this.dispose();
        });
    }

    protected deferredFinalizeCommandHistory(): void {
        if (this.connectionClosed) {
            this.finalizeAndDispose();
        } else {
            this.waitingForConnectionCloseToDispose = true;
        }
    }

    private addCommandSeparator(): void {
        const marker = this.term.registerMarker(0);
        if (!marker) {
            return;
        }

        const deco = this.term.registerDecoration({ marker });
        if (!deco) {
            marker.dispose();
            return;
        }

        const renderListener = deco.onRender(e => {
            e.classList.add('terminal-command-separator');
        });

        this.commandSeparatorDecorations.push(marker);
        this.commandSeparatorDecorations.push(deco);
        this.commandSeparatorDecorations.push(renderListener);
    }

    protected initializeBlockOverlayController(): void {
        if (this.blockOverlayController || !this.term.element) {
            return;
        }
        this.blockOverlayController = this.blockOverlayControllerFactory({
            term: this.term,
            renderBlockMenu: (event, block) => {
                this.contextMenuRenderer.render({
                    menuPath: TerminalMenus.TERMINAL_BLOCK_ACTIONS,
                    anchor: event,
                    args: [block, this],
                    includeAnchorArg: false,
                    context: this.node
                });
            }
        });
        this.blockOverlayController.initialize();
        // Always register disposal in toDispose so the controller is cleaned up
        // regardless of which path (open() or updateCommandHistoryHandlers()) created it.
        this.toDispose.push(Disposable.create(() => {
            this.blockOverlayController?.dispose();
            this.blockOverlayController = undefined;
        }));
    }

    protected updateBlockOverlayController(): void {
        if (this.enableCommandBlockActions) {
            this.initializeBlockOverlayController();
        }
        this.blockOverlayController?.setEnabled(this.enableCommandBlockActions);
    }

    override scrollToBlockBoundary(terminalBlock: TerminalBlock, boundary: TerminalBlockBoundary = TerminalBlockBoundary.Top): void {
        this.blockOverlayController?.scrollToBoundary(terminalBlock, boundary);
    }

    protected setIconClass(): void {
        this.styleElement?.remove();
        if (this.options.iconClass) {
            const iconClass = this.options.iconClass;
            if (typeof iconClass === 'string') {
                this.title.iconClass = iconClass;
            } else {
                const iconClasses: string[] = [];
                iconClasses.push(iconClass.id);
                if (iconClass.color) {
                    this.styleElement = DecorationStyle.createStyleElement(`${this.terminalId}-terminal-style`);
                    const classId = 'terminal-icon-' + generateUuid().replace(/-/g, '');
                    const color = this.colorRegistry.getCurrentColor(iconClass.color.id);
                    this.styleElement.textContent = `
                        .${classId}::before {
                            color: ${color};
                        }
                    `;
                    iconClasses.push(classId);
                }
                this.title.iconClass = iconClasses.join(' ');
            }
        }
    }

    private setCursorBlink(blink: boolean): void {
        if (this.term.options.cursorBlink !== blink) {
            this.term.options.cursorBlink = blink;
            this.term.refresh(0, this.term.rows - 1);
        }
    }

    private setCursorStyle(style: 'block' | 'underline' | 'bar' | 'line'): void {
        if (this.term.options.cursorStyle !== style) {
            this.term.options.cursorStyle = (style === 'line') ? 'bar' : style;
        }
    }

    private setCursorWidth(width: number): void {
        if (this.term.options.cursorWidth !== width) {
            this.term.options.cursorWidth = width;
        }
    }

    protected initializeLinkHover(): void {
        this.linkHover = document.createElement('div');
        this.linkHover.style.position = 'fixed';
        this.linkHover.style.color = 'var(--theia-editorHoverWidget-foreground)';
        this.linkHover.style.backgroundColor = 'var(--theia-editorHoverWidget-background)';
        this.linkHover.style.borderColor = 'var(--theia-editorHoverWidget-border)';
        this.linkHover.style.borderWidth = '0.5px';
        this.linkHover.style.borderStyle = 'solid';
        this.linkHover.style.padding = '5px';
        // Above the xterm.js canvas layers:
        // https://github.com/xtermjs/xterm.js/blob/ff790236c1b205469f17a21246141f512d844295/src/renderer/Renderer.ts#L41-L46
        this.linkHover.style.zIndex = '10';
        // Initially invisible:
        this.linkHover.style.display = 'none';

        this.linkHoverButton = document.createElement('a');
        this.linkHoverButton.textContent = this.linkHoverMessage();
        this.linkHoverButton.style.cursor = 'pointer';
        this.linkHover.appendChild(this.linkHoverButton);

        const cmdCtrl = isOSX ? 'cmd' : 'ctrl';
        const cmdHint = document.createTextNode(` (${nls.localizeByDefault(`${cmdCtrl} + click`)})`);
        this.linkHover.appendChild(cmdHint);

        const onMouseEnter = (mouseEvent: MouseEvent) => this.onMouseEnterLinkHoverEmitter.fire(mouseEvent);
        this.linkHover.addEventListener('mouseenter', onMouseEnter);
        this.toDispose.push(Disposable.create(() => this.linkHover.removeEventListener('mouseenter', onMouseEnter)));

        const onMouseLeave = (mouseEvent: MouseEvent) => this.onMouseLeaveLinkHoverEmitter.fire(mouseEvent);
        this.linkHover.addEventListener('mouseleave', onMouseLeave);
        this.toDispose.push(Disposable.create(() => this.linkHover.removeEventListener('mouseleave', onMouseLeave)));

        this.node.appendChild(this.linkHover);
    }

    showLinkHover(invokeAction: (event: MouseEvent) => void, x: number, y: number, message?: string): void {
        const mouseY = this.lastMousePosition?.y ?? y;
        const mouseX = this.lastMousePosition?.x ?? x;
        this.linkHoverButton.textContent = this.linkHoverMessage(message);
        this.linkHoverButton.onclick = (mouseEvent: MouseEvent) => invokeAction(mouseEvent);
        this.linkHover.style.display = 'inline';
        this.linkHover.style.top = `${mouseY - 30}px`;
        this.linkHover.style.left = `${mouseX - 60}px`;
    }

    protected linkHoverMessage(message?: string): string {
        return message ?? nls.localizeByDefault('Follow link');
    }

    hideLinkHover(): void {
        this.linkHover.style.display = 'none';
        // eslint-disable-next-line no-null/no-null
        this.linkHoverButton.onclick = null;
    }

    getTerminal(): Terminal {
        return this.term;
    }

    getSearchBox(): TerminalSearchWidget {
        return this.searchBox;
    }

    protected override onCloseRequest(msg: Message): void {
        this.exitStatus = { code: undefined, reason: TerminalExitReason.User };
        super.onCloseRequest(msg);
    }

    get dimensions(): TerminalDimensions {
        return {
            cols: this.term.cols,
            rows: this.term.rows,
        };
    }

    get cwd(): Promise<URI> {
        if (!IBaseTerminalServer.validateId(this.terminalId)) {
            return Promise.reject(new Error('terminal is not started'));
        }
        if (this.terminalService.getById(this.id)) {
            return this.shellTerminalServer.getCwdURI(this.terminalId)
                .then(cwdUrl => {
                    this.lastCwd = new URI(cwdUrl);
                    return this.lastCwd;
                }).catch(() => this.lastCwd);
        }
        return Promise.resolve(new URI());
    }

    get processId(): Promise<number> {
        if (!IBaseTerminalServer.validateId(this.terminalId)) {
            return Promise.reject(new Error('terminal is not started'));
        }
        return this.shellTerminalServer.getProcessId(this.terminalId);
    }

    get processInfo(): Promise<TerminalProcessInfo> {
        if (!IBaseTerminalServer.validateId(this.terminalId)) {
            return Promise.reject(new Error('terminal is not started'));
        }
        return this.shellTerminalServer.getProcessInfo(this.terminalId);
    }

    get envVarCollectionDescriptionsByExtension(): Promise<Map<string, (string | MarkdownString | undefined)[]>> {
        if (!IBaseTerminalServer.validateId(this.terminalId)) {
            return Promise.reject(new Error('terminal is not started'));
        }
        return this.shellTerminalServer.getEnvVarCollectionDescriptionsByExtension(this.terminalId);
    }

    get terminalId(): number {
        return this._terminalId;
    }

    get lastTouchEndEvent(): TouchEvent | undefined {
        return this.lastTouchEnd;
    }

    get hiddenFromUser(): boolean {
        if (this.shown) {
            return false;
        }
        return this.options.hideFromUser ?? false;
    }

    get transient(): boolean {
        // The terminal is transient if session persistence is disabled or it's explicitly marked as transient
        return !this.preferences['terminal.integrated.enablePersistentSessions'] || !!this.options.isTransient;
    }

    onDispose(onDispose: () => void): void {
        this.toDispose.push(Disposable.create(onDispose));
    }

    clearOutput(): void {
        this.term.clear();
        this.blockOverlayController?.clearBlocks();
        this.resetCommandOutputMarker();
        this.resetCommandMarker();
        if (this.commandHistoryState) {
            this.promptStartMarker = this.term.registerMarker(0);
        }
    }

    selectAll(): void {
        this.term.selectAll();
    }

    getSelection(): string {
        return this.term.getSelection();
    }

    hasSelection(): boolean {
        return this.term.hasSelection();
    }

    paste(text: string): void {
        this.term.paste(text);
    }

    async hasChildProcesses(): Promise<boolean> {
        if (!IBaseTerminalServer.validateId(this.terminalId)) {
            // Not started, e.g. deferred until the widget is shown: nothing can be running in it.
            return false;
        }
        return this.shellTerminalServer.hasChildProcesses(await this.processId);
    }

    storeState(): object {
        this.closeOnDispose = false;
        if (this.transient || this.options.isPseudoTerminal) {
            return {};
        }
        return { terminalId: this.terminalId, titleLabel: this.title.label, hasUserTitle: this.hasUserTitle, shellName: this._shellName };
    }

    restoreState(oldState: object): void {
        // transient terminals and pseudo terminals are not restored
        if (this.transient || this.options.isPseudoTerminal) {
            this.dispose();
            return;
        }
        if (this.restored === false) {
            const state = oldState as { terminalId: number, titleLabel: string, hasUserTitle?: boolean, shellName?: string };
            /* This is a workaround to issue #879 */
            this.restored = true;
            this.title.label = state.titleLabel;
            this.hasUserTitle = state.hasUserTitle ?? false;
            this._shellName = state.shellName;
            if (!IBaseTerminalServer.validateId(state.terminalId) && this.kind === 'user') {
                // The terminal was never started, e.g. because it stayed in a collapsed panel, so there is
                // no process to attach to. Do not spawn one until the user actually gets to see the terminal.
                // Terminals of other kinds (tasks, extensions) are not recreated, see `attachTerminal`.
                this.startWhenShown();
            } else {
                this.start(state.terminalId);
            }
        }
    }

    /**
     * Create a new shell terminal in the back-end and attach it to a
     * new terminal widget.
     * If id is provided attach to the terminal for this id.
     */
    async start(id?: number): Promise<number> {
        this.deferredStart = undefined;
        try {
            this._terminalId = typeof id !== 'number' ? await this.createTerminal() : await this.attachTerminal(id);
        } catch (error) {
            this.onDidOpenFailureEmitter.fire(undefined);
            throw error;
        }
        if (this.isDisposed && !IBaseTerminalServer.validateId(this._terminalId)) {
            // the widget was closed before its process was created
            return this._terminalId;
        }
        this.resizeTerminalProcess();
        this.connectTerminalProcess();
        if (IBaseTerminalServer.validateId(this.terminalId)) {
            this.onDidOpenEmitter.fire(undefined);
            // The backend unregisters an already-exited terminal process when onAttachAttempted is called.
            // Therefore, onAttachAttempted must only be called after the terminal channel is opened
            // to avoid losing output of short-running tasks (such as `echo hello`).
            // See https://github.com/eclipse-theia/theia/issues/18346
            if (this.waitForConnection) {
                await Promise.race([
                    this.waitForConnection.promise,
                    timeout(this.getConnectionTimeout()),
                ]);
            }
            await this.shellTerminalServer.onAttachAttempted(this._terminalId);
            return this.terminalId;
        }
        this.onDidOpenFailureEmitter.fire(undefined);
        throw new Error('Failed to start terminal' + (id ? ` for id: ${id}.` : '.'));
    }

    protected getConnectionTimeout(): number {
        return 30000;
    }

    override startWhenShown(id?: number): void {
        if (this.isVisible) {
            this.startInBackground(id);
        } else {
            this.deferredStart = { id };
        }
    }

    /**
     * Start the terminal without awaiting it, logging a failure instead of rejecting.
     */
    protected startInBackground(id?: number): void {
        this.start(id).catch(error => this.logger.error('Failed to start the terminal', error));
    }

    protected async attachTerminal(id: number): Promise<number> {
        const terminalId = await this.shellTerminalServer.attach(id);
        if (IBaseTerminalServer.validateId(terminalId)) {
            // reset exit status if a new terminal process is attached
            this.exitStatus = undefined;
            await this.resizeToProcessDimensions(terminalId);
            return terminalId;
        }
        this.logger.warn(`Failed attaching to terminal id ${id}, the terminal is most likely gone. Starting up a new terminal instead.`);
        if (this.kind === 'user') {
            return this.createTerminal();
        } else {
            return -1;
        }
    }

    /**
     * The size that an attached process writes its output for, until the output replayed on connecting arrives.
     * The terminal is not fitted before that output is parsed.
     */
    protected replayDimensions: { cols: number, rows: number } | undefined;
    protected replaying = false;
    /** Writes the replayed output once the terminal is opened. */
    protected pendingReplay: (() => void) | undefined;

    /**
     * Writes the output replayed on connecting to an attached process, each part at the size it was produced for,
     * and fits the terminal after it, even if the terminal was fitted meanwhile.
     * @param dimensions the sizes that the output was produced for, each with the index in it from which it applies
     */
    protected replay(data: string, dimensions: { index: number, cols: number, rows: number }[]): void {
        this.replaying = true;
        const writeReplay = (): void => {
            let start = 0;
            for (const { index, cols, rows } of dimensions) {
                // resize once the output before is parsed and before the output after is parsed
                this.term.write(data.substring(start, index), () => this.term.resize(cols, rows));
                start = index;
            }
            this.term.write(data.substring(start), () => {
                this.replaying = false;
                this.needsResize = true;
                this.update();
            });
        };
        if (this.termOpened) {
            this._currentTerminalOutput.push(data);
            writeReplay();
        } else {
            this.pendingReplay = writeReplay;
        }
    }

    /**
     * Resizes the terminal to the size that the attached process writes its output for, so that connecting does not
     * resize the process before the output that the backend replays is rendered. The terminal is fitted after it.
     */
    protected async resizeToProcessDimensions(terminalId: number): Promise<void> {
        try {
            const { dimensions } = await this.shellTerminalServer.getProcessInfo(terminalId);
            if (dimensions) {
                this.term.resize(dimensions.cols, dimensions.rows);
                this.replayDimensions = dimensions;
            }
        } catch (error) {
            this.logger.warn(`Failed to get the size of terminal ${terminalId}.`, error);
        }
    }

    protected async createTerminal(): Promise<number> {
        // The shell settings of the workspace apply once its trust is known.
        await this.workspaceTrustService.getWorkspaceTrust();
        if (this.isDisposed) {
            return -1;
        }
        let rootURI = this.options.cwd?.toString();
        if (!rootURI) {
            const root = (await this.workspaceService.roots)[0];
            rootURI = root?.resource?.toString();
        }
        const { cols, rows } = this.term;
        const terminalId = await this.shellTerminalServer.create({
            shell: this.options.shellPath || this.shellPreferences.shell[OS.backend.type()],
            args: this.options.shellArgs || this.shellPreferences.shellArgs[OS.backend.type()],
            env: this.options.env,
            strictEnv: this.options.strictEnv,
            isPseudo: this.options.isPseudoTerminal,
            rootURI,
            cols,
            rows,
            enableShellIntegration: this.preferences['terminal.integrated.enableCommandHistory'] ?? false,
        });
        if (IBaseTerminalServer.validateId(terminalId)) {
            const processInfo = await this.shellTerminalServer.getProcessInfo(terminalId);
            const shellType = guessShellTypeFromExecutable(processInfo.executable);
            if (shellType) {
                this._shellName = shellType;
                this.onShellTypeChangedEmiter.fire(shellType);
                if (!this.hasUserTitle && this.options.useServerTitle) {
                    this.title.label = shellType;
                    this.title.caption = shellType;
                }
            }
            return terminalId;
        }
        throw new Error('Error creating terminal widget, see the backend error log for more information.');
    }

    override processMessage(msg: Message): void {
        super.processMessage(msg);
        switch (msg.type) {
            case 'fit-request':
                this.onFitRequest(msg);
                break;
            default:
                break;
        }
    }
    protected override onFitRequest(msg: Message): void {
        super.onFitRequest(msg);
        MessageLoop.sendMessage(this, Widget.ResizeMessage.UnknownSize);
    }
    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.term.focus();
    }
    protected override onAfterShow(msg: Message): void {
        super.onAfterShow(msg);
        this.update();
        this.shown = true;
        this.startIfDeferred();
    }
    protected override onAfterAttach(msg: Message): void {
        Widget.attach(this.searchBox, this.node);
        super.onAfterAttach(msg);
        this.update();
        // A widget attached to a visible parent gets no `after-show` of its own
        this.startIfDeferred();
    }

    /**
     * Start the terminal now if {@link startWhenShown} deferred it and the widget is visible.
     */
    protected startIfDeferred(): void {
        if (this.deferredStart && this.isVisible) {
            const { id } = this.deferredStart;
            this.deferredStart = undefined;
            this.startInBackground(id);
        }
    }
    protected override onBeforeDetach(msg: Message): void {
        Widget.detach(this.searchBox);
        super.onBeforeDetach(msg);
    }
    protected override onResize(msg: Widget.ResizeMessage): void {
        super.onResize(msg);
        this.needsResize = true;
        this.update();
    }

    protected needsResize = true;
    protected override onUpdateRequest(msg: Message): void {
        super.onUpdateRequest(msg);
        if (!this.isVisible || !this.isAttached) {
            return;
        }

        this.open();

        if (this.needsResize) {
            this.resizeTerminal();
            this.needsResize = false;
        }
    }

    // Device status code emitted by Xterm.js
    // Check: https://github.com/xtermjs/xterm.js/blob/release/3.14/src/InputHandler.ts#L1055-L1082
    protected readonly deviceStatusCodes = new Set(['\u001B[>0;276;0c', '\u001B[>85;95;0c', '\u001B[>83;40003;0c', '\u001B[?1;2c', '\u001B[?6c']);

    protected connectTerminalProcess(): void {
        if (typeof this.terminalId !== 'number') {
            return;
        }
        if (this.options.isPseudoTerminal) {
            return;
        }
        this.toDisposeOnConnect.dispose();
        this.toDispose.push(this.toDisposeOnConnect);
        this.connectionClosed = false;
        this.waitingForConnectionCloseToDispose = false;
        const waitForConnection = this.waitForConnection = new Deferred<Channel>();
        const pendingText = this.pendingText;
        this.pendingText = [];
        pendingText.forEach(text => this.sendText(text));
        this.connectionProvider.listen(
            `${terminalsPath}/${this.terminalId}`,
            (_path, connection) => {
                connection.onMessage(e => {
                    const message = e();
                    const data = message.readString();
                    if (this.replayDimensions) {
                        // The first message replays the output buffered before connecting, followed by the sizes it was produced for
                        this.replayDimensions = undefined;
                        const dimensions: { index: number, cols: number, rows: number }[] = [];
                        for (let count = message.readUint32(); count > 0; count--) {
                            dimensions.push({ index: message.readUint32(), cols: message.readUint32(), rows: message.readUint32() });
                        }
                        this.replay(data, dimensions);
                    } else if (data) {
                        // the first message is empty when nothing was buffered before connecting
                        this.write(data);
                    }
                });

                // Excludes the device status code emitted by Xterm.js
                const sendData = (data?: string) => {
                    if (data && !this.deviceStatusCodes.has(data) && !this.disableEnterWhenAttachCloseListener()) {
                        connection.getWriteBuffer().writeString(data).commit();
                    }
                };

                const disposable = new DisposableCollection();
                disposable.push(this.term.onData(sendData));
                disposable.push(this.term.onBinary(sendData));

                connection.onClose(() => {
                    disposable.dispose();
                    this.connectionClosed = true;
                    if (this.replayDimensions) {
                        // nothing is replayed on a closed connection, so the terminal is fitted without it
                        this.replayDimensions = undefined;
                        this.needsResize = true;
                        this.update();
                    }
                    if (this.waitingForConnectionCloseToDispose) {
                        this.finalizeAndDispose();
                    }
                });

                if (waitForConnection) {
                    waitForConnection.resolve(connection);
                }
            }, false);
    }
    protected async reconnectTerminalProcess(): Promise<void> {
        if (this.options.isPseudoTerminal) {
            return;
        }
        if (typeof this.terminalId === 'number') {
            await this.start(this.terminalId);
        }
    }

    protected termOpened = false;
    protected initialData = '';
    protected open(): void {
        if (this.termOpened) {
            return;
        }
        this.term.open(this.node);
        this.updateBlockOverlayController();

        interface ViewportType {
            register(d: Disposable): void;
            _refreshAnimationFrame: number | null;
            _coreBrowserService: {
                window: Window;
            }
        }

        // Workaround for https://github.com/xtermjs/xterm.js/issues/4775. Can be removed for releases > 5.3.0
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const viewPort: ViewportType = (this.term as any)._core.viewport;
        viewPort.register(Disposable.create(() => {
            if (typeof viewPort._refreshAnimationFrame === 'number') {
                viewPort._coreBrowserService.window.cancelAnimationFrame(viewPort._refreshAnimationFrame);
            }
        }));

        if (isFirefox) {
            // monkey patching intersection observer handling for secondary window support
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const renderService: any = (this.term as any)._core._renderService;

            const originalFunc: (entry: IntersectionObserverEntry) => void = renderService._handleIntersectionChange.bind(renderService);
            const replacement = function (entry: IntersectionObserverEntry): void {
                if (entry.target.ownerDocument !== document) {
                    // in Firefox, the intersection observer always reports the widget as non-intersecting if the dom element
                    // is in a different document from when the IntersectionObserver started observing. Since we know
                    // that the widget is always "visible" when in a secondary window, so we refresh the rows ourselves
                    const patchedEvent: IntersectionObserverEntry = {
                        ...entry,
                        isIntersecting: true,
                    };
                    originalFunc(patchedEvent);
                } else {
                    originalFunc(entry);
                }
            };

            renderService._handleIntersectionChange = replacement.bind(renderService);
        }

        // the replayed output precedes the output that follows it
        this.pendingReplay?.();
        this.pendingReplay = undefined;
        if (this.initialData) {
            this.term.write(this.initialData);
        }
        this.termOpened = true;
        this.initialData = '';
    }

    write(data: string): void {
        if (this.termOpened) {
            this.term.write(data);
            this._currentTerminalOutput.push(data);
        } else {
            this.initialData += data;
        }
    }

    resize(cols: number, rows: number): void {
        this.term.resize(cols, rows);
    }

    sendText(text: string): void {
        if (this.waitForConnection) {
            this.waitForConnection.promise.then(connection =>
                connection.getWriteBuffer().writeString(text).commit()
            );
        } else if (this.options.isPseudoTerminal) {
            this.onDataEmitter.fire(text);
        } else {
            // Not connected yet, e.g. the start is deferred until the widget is shown or still in progress.
            this.pendingText.push(text);
        }
    }

    async executeCommand(commandOptions: CommandLineOptions): Promise<void> {
        this.sendText(this.shellCommandBuilder.buildCommand(await this.processInfo, commandOptions) + OS.backend.EOL);
        this.resetCommandOutputMarker();
        if (this._commandHistoryState) {
            this._commandHistoryState.clearCommandCollectionState();
        }
    }

    scrollLineUp(): void {
        this.term.scrollLines(-1);
    }

    scrollLineDown(): void {
        this.term.scrollLines(1);
    }

    scrollToTop(): void {
        this.term.scrollToTop();
    }

    scrollToBottom(): void {
        this.term.scrollToBottom();
    }

    scrollPageUp(): void {
        this.term.scrollPages(-1);
    }

    scrollPageDown(): void {
        this.term.scrollPages(1);
    }

    resetTerminal(): void {
        this.term.reset();
    }

    writeLine(text: string): void {
        this.term.writeln(text);
        this._currentTerminalOutput.push(text + '\n');
    }

    get onTerminalDidClose(): Event<TerminalWidget> {
        return this.onTermDidClose.event;
    }

    override dispose(): void {
        if (this.closeOnDispose === true && typeof this.terminalId === 'number' && !this.exitStatus?.code) {
            // Close the backend terminal only when explicitly closing the terminal
            // a refresh for example won't close it.
            this.shellTerminalServer.close(this.terminalId);
            // Exit status is set when terminal is closed by user or by process, so most likely an extension closed it.
            this.exitStatus = { code: undefined, reason: TerminalExitReason.Extension };
        }
        if (this.exitStatus) {
            this.onTermDidClose.fire(this);
        }
        if (this.enhancedPreviewNode) {
            // don't use preview node anymore. rendered markdown will be disposed on super call
            this.enhancedPreviewNode = undefined;
        }
        this.styleElement?.remove();
        this.webglAddon?.dispose();
        this._commandHistoryState?.dispose();
        super.dispose();
    }

    protected resizeTerminal = debounce(() => this.doResizeTerminal(), 50);

    protected doResizeTerminal(): void {
        if (this.isDisposed) {
            return;
        }
        // Resize once the output written so far is parsed, as it was produced for the current size
        this.term.write('', () => {
            // A replay that is pending or being parsed fits the terminal once it is written
            if (this.isDisposed || this.replayDimensions || this.replaying) {
                return;
            }
            const geo = this.fitAddon.proposeDimensions();
            if (geo) {
                const cols = geo.cols;
                const rows = geo.rows - 1; // subtract one row for margin
                this.term.resize(cols, rows);

                this.resizeTerminalProcess();
            }
        });
    }

    protected resizeTerminalProcess(): void {
        if (this.options.isPseudoTerminal) {
            return;
        }
        if (!IBaseTerminalServer.validateId(this.terminalId)
            || this.exitStatus
            || !this.terminalService.getById(this.id)
        ) {
            return;
        }
        const { cols, rows } = this.term;
        this.shellTerminalServer.resize(this.terminalId, cols, rows);
    }

    protected get enableCopy(): boolean {
        return this.preferences['terminal.enableCopy'];
    }

    protected get enablePaste(): boolean {
        return this.preferences['terminal.enablePaste'];
    }

    protected get shellPreferences(): IShellTerminalPreferences {
        return {
            shell: {
                Windows: this.preferences['terminal.integrated.shell.windows'] ?? undefined,
                Linux: this.preferences['terminal.integrated.shell.linux'] ?? undefined,
                OSX: this.preferences['terminal.integrated.shell.osx'] ?? undefined,
            },
            shellArgs: {
                Windows: this.preferences['terminal.integrated.shellArgs.windows'],
                Linux: this.preferences['terminal.integrated.shellArgs.linux'],
                OSX: this.preferences['terminal.integrated.shellArgs.osx'],
            }
        };
    }

    protected customKeyHandler(event: KeyboardEvent): boolean {
        const keyBindings = KeyCode.createKeyCode(event).toString();
        const ctrlCmdCopy = (isOSX && keyBindings === 'meta+c') || (!isOSX && keyBindings === 'ctrl+c');
        const ctrlCmdPaste = (isOSX && keyBindings === 'meta+v') || (!isOSX && keyBindings === 'ctrl+v');
        if (ctrlCmdCopy && this.enableCopy && this.term.hasSelection()) {
            return false;
        }
        if (ctrlCmdPaste) {
            if (this.enablePaste) {
                // Defer to the browser's native paste event (see the ctrlcmd+v passthrough keybinding).
                return false;
            }
            // Paste disabled: cancel the native paste so the preference is honored even where xterm
            // would otherwise let the key through to the browser (e.g. cmd+v on macOS). Non-macOS
            // ctrl+v still reaches the shell as ^V below.
            event.preventDefault();
        }
        return true;
    }

    protected get copyOnSelection(): boolean {
        return this.preferences['terminal.integrated.copyOnSelection'];
    }

    protected attachCustomKeyEventHandler(): void {
        this.term.attachCustomKeyEventHandler(e => this.customKeyHandler(e));
    }

    setTitle(title: string): void {
        this.hasUserTitle = true;
        this.title.caption = title;
        this.title.label = title;
    }

    waitOnExit(waitOnExit?: boolean | string): void {
        if (waitOnExit) {
            if (typeof waitOnExit === 'string') {
                let message = waitOnExit;
                // Bold the message and add an extra new line to make it stand out from the rest of the output
                message = `\r\n\x1b[1m${message}\x1b[0m`;
                this.write(message);
            }
            this.attachPressEnterKeyToCloseListener(this.term);
            return;
        }
        this.dispose();
    }

    private attachPressEnterKeyToCloseListener(term: Terminal): void {
        if (term.textarea) {
            this.isAttachedCloseListener = true;
            this.addKeyListener(term.textarea, Key.ENTER, (event: KeyboardEvent) => {
                this.dispose();
                this.isAttachedCloseListener = false;
            });
        }
    }

    private disableEnterWhenAttachCloseListener(): boolean {
        return this.isAttachedCloseListener;
    }

    getEnhancedPreviewNode(): Node | undefined {
        if (this.enhancedPreviewNode) {
            return this.enhancedPreviewNode;
        }

        this.enhancedPreviewNode = document.createElement('div');

        Promise.all([this.envVarCollectionDescriptionsByExtension, this.processId, this.processInfo])
            .then((values: [Map<string, (string | MarkdownString | undefined)[]>, number, TerminalProcessInfo]) => {
                const extensions = values[0];
                const processId = values[1];
                const processInfo = values[2];

                const markdown = new MarkdownStringImpl();
                markdown.appendMarkdown(nls.localizeByDefault('Process ID ({0}): {1}', 'PID', processId) + '\\\n');
                markdown.appendMarkdown(nls.localizeByDefault('Command line: {0}',
                    processInfo.executable +
                    ' ' +
                    processInfo.arguments.join(' ') +
                    '\n\n---\n\n'));
                markdown.appendMarkdown(nls.localizeByDefault("The following extensions have contributed to this terminal's environment:") + '\n');
                extensions.forEach((arr, key) => {
                    arr.forEach(value => {
                        if (value === undefined) {
                            markdown.appendMarkdown('* ' + key + '\n');
                        } else if (typeof value === 'string') {
                            markdown.appendMarkdown('* ' + key + ': ' + value + '\n');
                        } else {
                            markdown.appendMarkdown('* ' + key + ': ' + value.value + '\n');
                        }
                    });
                });

                const enhancedPreviewNode = this.enhancedPreviewNode;
                if (!this.isDisposed && enhancedPreviewNode) {
                    const result = this.markdownRenderer.render(markdown);
                    this.toDispose.push(result);
                    enhancedPreviewNode.appendChild(result.element);
                }
            });

        return this.enhancedPreviewNode;
    }

}
