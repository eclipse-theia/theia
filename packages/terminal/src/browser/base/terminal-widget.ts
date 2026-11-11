// *****************************************************************************
// Copyright (C) 2018 Red Hat, Inc. and others.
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

import { Disposable, Event, ILogger, ViewColumn } from '@theia/core';
import { BaseWidget } from '@theia/core/lib/browser';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { MarkdownString } from '@theia/core/lib/common/markdown-rendering/markdown-string';
import { ThemeIcon } from '@theia/core/lib/common/theme';
import { CommandLineOptions } from '@theia/process/lib/common/shell-command-builder';
import { TerminalSearchWidget } from '../search/terminal-search-widget.js';
import { TerminalProcessInfo, TerminalExitReason } from '../../common/base-terminal-protocol.js';
import URI from '@theia/core/lib/common/uri';

export interface TerminalDimensions {
    cols: number;
    rows: number;
}

export interface TerminalExitStatus {
    readonly code: number | undefined;
    readonly reason: TerminalExitReason;
}

export type TerminalLocationOptions = TerminalLocation | TerminalEditorLocation | TerminalSplitLocation;

export enum TerminalLocation {
    Panel = 1,
    Editor = 2
}

export interface TerminalEditorLocation {
    readonly viewColumn: ViewColumn;
    readonly preserveFocus?: boolean;
}

export interface TerminalSplitLocation {
    readonly parentTerminal: string;
}

/**
 * Describes a collection of terminals that should be presented together.
 * Terminal UIs that support it (e.g. the terminal manager) display all terminals
 * sharing the same `id` together, labelled with `label` and `iconClass`.
 * Terminal UIs that don't support it ignore it.
 */
export interface TerminalCollection {
    readonly id: string;
    readonly label: string;
    readonly iconClass?: string;
}

export interface TerminalBuffer {
    readonly length: number;
    /**
     * @param start zero based index of the first line to return
     * @param length the max number or lines to return
     * @param trimRight if true, removes trailing whitespaces used for terminal grid alignment
     */
    getLines(start: number, length: number, trimRight?: boolean): string[];
}

export interface TerminalBlock {
    readonly id: string;
    readonly command: string;
    readonly output: string;
}

export enum TerminalBlockBoundary {
    Top = 'top',
    Bottom = 'bottom',
}

/**
 * Terminal UI widget.
 */
@injectable()
export abstract class TerminalWidget extends BaseWidget {

    @inject(ILogger) @named('terminal:TerminalWidget')
    protected readonly logger: ILogger;

    abstract processId: Promise<number>;
    /**
     * Get the current executable and arguments.
     */
    abstract processInfo: Promise<TerminalProcessInfo>;

    /** The ids of extensions contributing to the environment of this terminal mapped to the provided description for their changes. */
    abstract envVarCollectionDescriptionsByExtension: Promise<Map<string, (string | MarkdownString | undefined)[]>>;

    /** Terminal kind that indicates whether a terminal is created by a user or by some extension for a user */
    abstract readonly kind: 'user' | string;

    abstract readonly terminalId: number;

    abstract readonly dimensions: TerminalDimensions;

    abstract readonly exitStatus: TerminalExitStatus | undefined;

    /** Terminal widget can be hidden from users until explicitly shown once. */
    abstract readonly hiddenFromUser: boolean;

    /** The position of the terminal widget. */
    abstract readonly location: TerminalLocationOptions;

    /** The collection of terminals this terminal should be presented with, if any. */
    get collection(): TerminalCollection | undefined {
        return undefined;
    }

    /** The implementation specific attributes the terminal was created with, if any. */
    get attributes(): { readonly [key: string]: string | null } | undefined {
        return undefined;
    }

    /** The last CWD assigned to the terminal, useful when attempting getCwdURI on a task terminal fails */
    lastCwd: URI;

    /**
     * Start terminal and return terminal id.
     * @param id - terminal id.
     */
    abstract start(id?: number): Promise<number>;

    /**
     * Start the terminal (see {@link start}) as soon as the widget is shown, or right away if it is visible already,
     * so that no process is spawned for a terminal that the user cannot see yet, e.g. in a collapsed panel.
     * The default implementation starts the terminal right away.
     * @param id - terminal id.
     */
    startWhenShown(id?: number): void {
        this.start(id).catch(error => this.logger.error('Failed to start the terminal', error));
    }

    /**
     * Send text to the terminal server.
     * @param text - text content.
     */
    abstract sendText(text: string): void;

    /**
     * Resolves when the command is successfully sent, this doesn't mean that it
     * was evaluated. Might reject if terminal wasn't properly started yet.
     *
     * Note that this method will try to escape your arguments as if it was
     * someone inputting everything in a shell.
     *
     * Supported shells: `bash`, `cmd.exe`, `wsl.exe`, `pwsh/powershell.exe`
     */
    abstract executeCommand(commandOptions: CommandLineOptions): Promise<void>;

    /** Event that fires when the terminal is connected or reconnected */
    abstract onDidOpen: Event<void>;

    /** Event that fires when the terminal fails to connect or reconnect */
    abstract onDidOpenFailure: Event<void>;

    /** Event that fires when the terminal size changed */
    abstract onSizeChanged: Event<{ cols: number; rows: number; }>;

    /** Event that fires when the terminal receives a key event. */
    abstract onKey: Event<{ key: string, domEvent: KeyboardEvent }>;

    /** Event that fires when the terminal input data */
    abstract onData: Event<string>;

    /** Event that fires when the terminal shell type is changed */
    abstract onShellTypeChanged: Event<string>;

    abstract onOutput: Event<string>;

    abstract buffer: TerminalBuffer;

    abstract scrollLineUp(): void;

    abstract scrollLineDown(): void;

    abstract scrollToTop(): void;

    abstract scrollToBottom(): void;

    abstract scrollPageUp(): void;

    abstract scrollPageDown(): void;

    abstract resetTerminal(): void;
    /**
     * Event which fires when terminal did closed. Event value contains closed terminal widget definition.
     */
    abstract onTerminalDidClose: Event<TerminalWidget>;

    /**
     * Cleat terminal output.
     */
    abstract clearOutput(): void;

    /**
     * Select entire content in the terminal.
     */
    abstract selectAll(): void;

    /**
     * Get the current selection text from the terminal.
     * @returns the selected text, or empty string if no selection
     */
    abstract getSelection(): string;

    /**
     * Check whether the terminal has an active text selection.
     * @returns true if text is selected, false otherwise
     */
    abstract hasSelection(): boolean;

    /**
     * Paste the given text into the terminal as if it were typed by the user.
     * Honors bracketed paste mode when enabled by the running program.
     * @param text the text to paste
     */
    abstract paste(text: string): void;

    abstract writeLine(line: string): void;

    abstract write(data: string): void;

    abstract resize(cols: number, rows: number): void;

    /**
     * Return Terminal search box widget.
     */
    abstract getSearchBox(): TerminalSearchWidget;
    /**
     * Whether the terminal process has child processes.
     */
    abstract hasChildProcesses(): Promise<boolean>;

    protected hasUserTitle: boolean = false;

    abstract setTitle(title: string): void;

    abstract waitOnExit(waitOnExit?: boolean | string): void;

    abstract get commandHistoryState(): TerminalCommandHistoryState | undefined;

    /**
     * Scrolls the terminal viewport so that the given boundary of the block is visible.
     * The default implementation does nothing. Subclasses supporting command history
     * may override this method to provide scrolling.
     * @param block the terminal block to scroll to
     * @param boundary whether to scroll to the top or bottom of the block; defaults to `TerminalBlockBoundary.Top`
     */
    scrollToBlockBoundary(_block: TerminalBlock, _boundary?: TerminalBlockBoundary): void { }
}

/**
 * State of command history in terminal.
 */
export interface TerminalCommandHistoryState extends Disposable {

    /**
     * Array of executed commands and their output in the terminal.
     */
    readonly commandHistory: TerminalBlock[];

    /**
     * The hex-decoded command currently being executed, or empty string if idle.
     */
    readonly currentCommand: string;

    /**
     * Marks the start of a new command execution.
     * @param command the hexencoded command string
     */
    startCommand(command: string): void;

    /**
     * Records the finished command and its output as a new history block.
     */
    finishCommand(block: TerminalBlock): void;

    /**
     * Clears the current in-progress command state.
     */
    clearCommandCollectionState(): void;

    /**
     * Event which fires when terminal command starts executing.
     */
    onTerminalCommandStart: Event<void>;

    /**
     * Event which fires when terminal prompt is shown.
     */
    onTerminalPromptShown: Event<void>;

}

/**
 * Terminal widget options.
 */
export const TerminalWidgetOptions = Symbol('TerminalWidgetOptions');
export interface TerminalWidgetOptions {

    /**
     * Human readable terminal representation on the UI.
     */
    readonly title?: string;

    /**
     * icon class with or without color modifier
     */
    readonly iconClass?: string | ThemeIcon;

    /**
     * Path to the executable shell. For example: `/bin/bash`, `bash`, `sh`.
     */
    readonly shellPath?: string;

    /**
     * Args for the custom shell executable. A string can be used on Windows only which allows
     * specifying shell args in [command-line format](https://msdn.microsoft.com/en-au/08dfcab2-eb6e-49a4-80eb-87d4076c98c6).
     */
    readonly shellArgs?: string[] | string;

    /**
     * Current working directory.
     */
    readonly cwd?: string | URI;

    /**
     * Environment variables for terminal.
     */
    readonly env?: { [key: string]: string | null };

    /**
     * Whether the terminal process environment should be exactly as provided in `env`.
     */
    readonly strictEnv?: boolean;

    /**
     * In case `destroyTermOnClose` is true - terminal process will be destroyed on close terminal widget, otherwise will be kept
     * alive.
     */
    readonly destroyTermOnClose?: boolean;

    /**
     * Terminal server side can send to the client `terminal title` to display this value on the UI. If
     * useServerTitle = true then display this title, otherwise display title defined by 'title' argument.
     */
    readonly useServerTitle?: boolean;

    /**
     * Whether it is a pseudo terminal where an extension controls its input and output.
     */
    readonly isPseudoTerminal?: boolean;

    /**
     * Terminal id. Should be unique for all DOM.
     */
    readonly id?: string;

    /**
     * Terminal attributes. Can be useful to apply some implementation specific information.
     */
    readonly attributes?: { [key: string]: string | null };

    /**
     * Terminal kind that indicates whether a terminal is created by a user or by some extension for a user
     */
    readonly kind?: 'user' | string;

    /**
     * When enabled the terminal will run the process as normal but not be surfaced to the user until `Terminal.show` is called.
     */
    readonly hideFromUser?: boolean;

    readonly location?: TerminalLocationOptions;

    /**
     * The collection of terminals this terminal should be presented with.
     */
    readonly collection?: TerminalCollection;

    /**
     * When enabled, the terminal will not be persisted across window reloads.
     */
    readonly isTransient?: boolean;

    /**
     * The nonce to use to verify shell integration sequences are coming from a trusted source.
     * An example impact of UX of this is if the command line is reported with a nonce, it will
     * not need to verify with the user that the command line is correct before rerunning it
     * via the [shell integration command decoration](https://code.visualstudio.com/docs/terminal/shell-integration#_command-decorations-and-the-overview-ruler).
     *
     * This should be used if the terminal includes [custom shell integration support](https://code.visualstudio.com/docs/terminal/shell-integration#_supported-escape-sequences).
     * It should be set to a random GUID which will then set the `VSCODE_NONCE` environment
     * variable. Inside the shell, this should then be removed from the environment so as to
     * protect it from general access. Once that is done it can be passed through in the
     * relevant sequences to make them trusted.
     */
    readonly shellIntegrationNonce?: string;
}
