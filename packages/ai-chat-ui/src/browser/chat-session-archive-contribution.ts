// *****************************************************************************
// Copyright (C) 2026 Safi Seid-Ahmad, K2view and others.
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

import { ChatService, ChatSessionArchive, ChatSessionArchiveError, ChatSessionMetadata } from '@theia/ai-chat';
import { ChatSessionArchiveService, ChatSessionEarlierImport } from '@theia/ai-chat/lib/browser/chat-session-archive-service';
import { PERSISTED_SESSION_LIMIT_PREF } from '@theia/ai-chat/lib/common/ai-chat-preferences';
import { AIActivationService, ENABLE_AI_CONTEXT_KEY } from '@theia/ai-core/lib/browser';
import { CommandContribution, CommandRegistry, isObject, MessageService, nls } from '@theia/core';
import { ConfirmDialog } from '@theia/core/lib/browser';
import { escapeMarkdownSyntaxTokens } from '@theia/core/lib/common/markdown-rendering/markdown-string';
import { TabBarToolbarContribution, TabBarToolbarRegistry } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { inject, injectable } from '@theia/core/shared/inversify';
import { ChatSessionArchiveFileAccess } from './chat-session-archive-file-access.js';
import { ChatSessionExportDialog, ChatSessionExportOptions } from './chat-session-export-dialog.js';
import { ChatCommands } from './chat-view-commands.js';
import { ChatViewWidget } from './chat-view-widget.js';

/** Width limit in pixels of the import dialogs, so that their text wraps. */
const DIALOG_MAX_WIDTH = 480;

/**
 * Contributes the commands that export chat sessions to, and import them from, a zip archive.
 */
@injectable()
export class ChatSessionArchiveContribution implements CommandContribution, TabBarToolbarContribution {

    @inject(ChatSessionArchiveService)
    protected readonly archiveService: ChatSessionArchiveService;

    @inject(ChatSessionArchiveFileAccess)
    protected readonly fileAccess: ChatSessionArchiveFileAccess;

    @inject(ChatService)
    protected readonly chatService: ChatService;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(AIActivationService)
    protected readonly activationService: AIActivationService;

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand(ChatCommands.AI_CHAT_EXPORT_SESSION, {
            execute: (session?: unknown) => this.exportSession(this.toSessionId(session)),
            isVisible: () => this.activationService.isActive,
            isEnabled: (session?: unknown) => this.activationService.canRun && this.isExportable(this.toSessionId(session))
        });
        commands.registerCommand(ChatCommands.AI_CHAT_IMPORT_SESSION, {
            execute: () => this.importSession(),
            isVisible: () => this.activationService.isActive,
            isEnabled: () => this.activationService.canRun
        });
    }

    registerToolbarItems(registry: TabBarToolbarRegistry): void {
        registry.registerItem({
            id: 'chat-view.' + ChatCommands.AI_CHAT_EXPORT_SESSION.id,
            command: ChatCommands.AI_CHAT_EXPORT_SESSION.id,
            group: 'chat-session-archive',
            order: '1',
            isVisible: widget => this.activationService.isActive && widget instanceof ChatViewWidget,
            when: ENABLE_AI_CONTEXT_KEY
        });
        registry.registerItem({
            id: 'chat-view.' + ChatCommands.AI_CHAT_IMPORT_SESSION.id,
            command: ChatCommands.AI_CHAT_IMPORT_SESSION.id,
            group: 'chat-session-archive',
            order: '2',
            isVisible: widget => this.activationService.isActive && widget instanceof ChatViewWidget,
            when: ENABLE_AI_CONTEXT_KEY
        });
    }

    /**
     * Exports a session to an archive file the user chooses. Without argument the active session is exported.
     */
    async exportSession(session?: ChatSessionMetadata | string): Promise<void> {
        const sessionId = this.resolveSessionId(session);
        if (!sessionId) {
            return;
        }
        try {
            const hasModelLog = await this.archiveService.hasModelLog(sessionId);
            const options = await this.askExportOptions(hasModelLog);
            if (!options) {
                return;
            }
            const file = await this.archiveService.exportSession(sessionId, { includeModelLog: options.includeModelLog });
            await this.fileAccess.save(file.fileName, file.content);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.messageService.error(nls.localize('theia/ai-chat-ui/exportChatFailed', 'Exporting the chat failed: {0}', this.escapeMarkdown(message)));
        }
    }

    /**
     * Lets the user pick an archive file and imports the chat session it contains. Nothing is stored
     * unless the user confirmed and the session limit allows it.
     */
    async importSession(): Promise<void> {
        try {
            const content = await this.fileAccess.pick();
            if (!content) {
                return;
            }
            const archive = this.archiveService.readArchive(content);
            const earlierImports = await this.archiveService.findEarlierImports(archive);
            if (!await this.confirmImport(archive, earlierImports)) {
                return;
            }
            const limit = await this.archiveService.checkSessionLimit(archive);
            if (limit.kind === 'exceedsLimit') {
                this.messageService.error(nls.localize('theia/ai-chat-ui/importChatExceedsLimit',
                    'This archive contains {0} chats, which is more than the limit of {1} stored chats. Raise the preference "{2}" and try again.',
                    archive.sessions.length, limit.limit, PERSISTED_SESSION_LIMIT_PREF));
                return;
            }
            if (limit.kind === 'evicts' && !await this.confirmEviction(limit.count, limit.limit)) {
                return;
            }
            const root = await this.archiveService.importArchive(archive);
            this.chatService.setActiveSession(root.id, { focus: true });
            let message = this.importedMessage(archive);
            if (limit.kind === 'notPersisted') {
                message += ' ' + nls.localize('theia/ai-chat-ui/importChatNotPersisted',
                    'Chat persistence is turned off, so it is kept until the next reload only.');
            }
            this.messageService.info(message);
        } catch (error) {
            this.messageService.error(this.importErrorMessage(error));
        }
    }

    protected rootTitle(archive: ChatSessionArchive): string {
        const root = archive.manifest.sessions.find(entry => entry.id === archive.manifest.rootSessionId);
        return root?.title || nls.localizeByDefault('Untitled Chat');
    }

    protected sourceName(archive: ChatSessionArchive): string | undefined {
        const application = archive.manifest.application;
        return application?.displayName ?? application?.name;
    }

    /** The known parts of the application name and version the archive was exported from, if any. */
    protected source(archive: ChatSessionArchive): string | undefined {
        return [this.sourceName(archive), archive.manifest.application?.version].filter(Boolean).join(' ') || undefined;
    }

    /**
     * Escapes text from an archive or an error for a message of the {@link MessageService}, which renders Markdown,
     * so that it cannot add links or formatting.
     */
    protected escapeMarkdown(text: string): string {
        return escapeMarkdownSyntaxTokens(text).replace(/[<>]/g, '\\$&');
    }

    protected importedMessage(archive: ChatSessionArchive): string {
        const title = this.escapeMarkdown(this.rootTitle(archive));
        const source = this.source(archive);
        if (!source) {
            return nls.localize('theia/ai-chat-ui/importChatDoneNoSource', 'Imported the chat "{0}".', title);
        }
        return nls.localize('theia/ai-chat-ui/importChatDone', 'Imported the chat "{0}" (exported from {1}).', title, this.escapeMarkdown(source));
    }

    protected importErrorMessage(error: unknown): string {
        if (error instanceof ChatSessionArchiveError) {
            switch (error.reason) {
                case 'notAnArchive':
                    return nls.localize('theia/ai-chat-ui/importChatError/notAnArchive', 'The selected file is not a chat session archive.');
                case 'unsupportedFormat':
                    return nls.localize('theia/ai-chat-ui/importChatError/unsupportedFormat',
                        'This archive uses format version {0}, which this application does not support.', error.versions?.archive);
                case 'newerDataVersion':
                    return nls.localize('theia/ai-chat-ui/importChatError/newerDataVersion',
                        'This archive uses chat data version {0}; this application supports up to version {1}.',
                        error.versions?.archive, error.versions?.supported);
                case 'invalidContent':
                    return nls.localize('theia/ai-chat-ui/importChatError/invalidContent', 'The chat session archive is damaged or incomplete.');
                case 'tooLarge':
                    return nls.localize('theia/ai-chat-ui/importChatError/tooLarge', 'The chat session archive is too large to import.');
            }
        }
        const message = error instanceof Error ? error.message : String(error);
        return nls.localize('theia/ai-chat-ui/importChatError/failed', 'Importing the chat failed: {0}', this.escapeMarkdown(message));
    }

    /**
     * @param earlierImports the chats that were imported earlier from the same original chat; the user is warned about them.
     */
    protected async confirmImport(archive: ChatSessionArchive, earlierImports: ChatSessionEarlierImport[] = []): Promise<boolean> {
        const confirmed = await new ConfirmDialog({
            title: nls.localize('theia/ai-chat-ui/importChatTitle', 'Import Chat'),
            msg: this.createDialogMessage(this.importConfirmationMessage(archive, earlierImports)),
            maxWidth: DIALOG_MAX_WIDTH
        }).open();
        return !!confirmed;
    }

    /** The paragraphs of the import confirmation, shown as plain text. */
    protected importConfirmationMessage(archive: ChatSessionArchive, earlierImports: ChatSessionEarlierImport[] = []): string[] {
        const exportDate = new Date(archive.manifest.exportDate).toLocaleString();
        const source = this.source(archive);
        const paragraphs = [
            nls.localize('theia/ai-chat-ui/importChatConfirm', 'Import the chat "{0}"?', this.rootTitle(archive)),
            source
                ? nls.localize('theia/ai-chat-ui/importChatSource', 'Exported from {0} on {1}.', source, exportDate)
                : nls.localize('theia/ai-chat-ui/importChatSourceDateOnly', 'Exported on {0}.', exportDate)
        ];
        if (earlierImports.length === 1) {
            paragraphs.push(nls.localize('theia/ai-chat-ui/importChatAgain',
                'This chat was already imported as "{0}". Importing it again adds another copy.',
                earlierImports[0].title || nls.localizeByDefault('Untitled Chat')));
        } else if (earlierImports.length > 1) {
            paragraphs.push(nls.localize('theia/ai-chat-ui/importChatAgainMany',
                'This chat was already imported {0} times. Importing it again adds another copy.', earlierImports.length));
        }
        paragraphs.push(nls.localize('theia/ai-chat-ui/importChatTrustNotice', 'Its content comes from this file. Only import chats from a source you trust.'));
        return paragraphs;
    }

    protected async confirmEviction(count: number, limit: number): Promise<boolean> {
        const confirmed = await new ConfirmDialog({
            title: nls.localize('theia/ai-chat-ui/importChatTitle', 'Import Chat'),
            msg: this.createDialogMessage([
                nls.localize('theia/ai-chat-ui/importChatEvicts',
                    'Importing this archive exceeds the limit of {0} stored chats. The {1} oldest stored chats will be removed.', limit, count),
                nls.localize('theia/ai-chat-ui/importChatContinue', 'Continue?')
            ]),
            maxWidth: DIALOG_MAX_WIDTH
        }).open();
        return !!confirmed;
    }

    /** The content of a dialog with one paragraph per text. The texts are shown as plain text. */
    protected createDialogMessage(paragraphs: string[]): HTMLElement {
        const message = document.createElement('div');
        message.classList.add('theia-chat-session-import-dialog');
        for (const text of paragraphs) {
            const paragraph = document.createElement('p');
            paragraph.textContent = text;
            message.appendChild(paragraph);
        }
        return message;
    }

    protected resolveSessionId(session?: ChatSessionMetadata | string): string | undefined {
        return this.toSessionId(session) ?? this.chatService.getActiveSession()?.id;
    }

    /**
     * The session that an argument of the export command names, if any: a session ID, the metadata of
     * a session, or the chat view that a toolbar passes, which names the session it shows.
     */
    protected toSessionId(argument: unknown): string | undefined {
        if (typeof argument === 'string') {
            return argument;
        }
        if (isObject<ChatSessionMetadata>(argument) && typeof argument.sessionId === 'string') {
            return argument.sessionId;
        }
        return undefined;
    }

    /**
     * Whether there is something to export for the given session, or for the active one if none is given.
     * A session that is not loaded is a stored one, and only sessions with content are stored.
     */
    protected isExportable(sessionId?: string): boolean {
        const id = sessionId ?? this.chatService.getActiveSession()?.id;
        if (!id) {
            return false;
        }
        const loaded = this.chatService.getSession(id);
        return !loaded || !loaded.model.isEmpty();
    }

    protected askExportOptions(showModelLogOption: boolean): Promise<ChatSessionExportOptions | undefined> {
        return new ChatSessionExportDialog(showModelLogOption).open();
    }
}
