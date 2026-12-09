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

import { CHAT_SESSION_ARCHIVE_MAX_BYTES, ChatSessionArchiveError } from '@theia/ai-chat';
import { environment, nls } from '@theia/core';
import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { inject, injectable } from '@theia/core/shared/inversify';
import { FileDialogService } from '@theia/filesystem/lib/browser';
import { FileService } from '@theia/filesystem/lib/browser/file-service';

export const ChatSessionArchiveFileAccess = Symbol('ChatSessionArchiveFileAccess');

/**
 * Hands chat session archive files to the user and lets the user pick one.
 */
export interface ChatSessionArchiveFileAccess {
    /** Hands the file to the user. Resolves to `false` if the user cancelled. */
    save(fileName: string, content: Uint8Array): Promise<boolean>;
    /** Lets the user pick an archive. Resolves to `undefined` if the user cancelled. */
    pick(): Promise<Uint8Array | undefined>;
}

@injectable()
export class ChatSessionArchiveFileAccessImpl implements ChatSessionArchiveFileAccess {

    /** Delay before the download URL is released, so the browser can start the download first. */
    protected static readonly REVOKE_URL_DELAY_MS = 10000;

    @inject(FileDialogService)
    protected readonly fileDialogService: FileDialogService;

    @inject(FileService)
    protected readonly fileService: FileService;

    async save(fileName: string, content: Uint8Array): Promise<boolean> {
        if (environment.electron.is()) {
            const uri = await this.fileDialogService.showSaveDialog({
                title: nls.localize('theia/ai-chat-ui/exportChatSaveTitle', 'Export Chat'),
                inputValue: fileName,
                filters: { [nls.localize('theia/ai-chat-ui/chatArchiveFilter', 'Chat session archive')]: ['zip'] }
            });
            if (!uri) {
                return false;
            }
            await this.fileService.writeFile(uri, BinaryBuffer.wrap(content));
            return true;
        }
        this.download(fileName, content);
        return true;
    }

    async pick(): Promise<Uint8Array | undefined> {
        if (environment.electron.is()) {
            const uri = await this.fileDialogService.showOpenDialog({
                title: nls.localize('theia/ai-chat-ui/importChatOpenTitle', 'Import Chat'),
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: { [nls.localize('theia/ai-chat-ui/chatArchiveFilter', 'Chat session archive')]: ['zip'] }
            });
            if (!uri) {
                return undefined;
            }
            const stat = await this.fileService.resolve(uri, { resolveMetadata: true });
            this.checkSize(stat.size);
            const file = await this.fileService.readFile(uri);
            return file.value.buffer;
        }
        return this.pickInBrowser();
    }

    /** Upper limit for the size of a file that is read for import. */
    protected get maxBytes(): number {
        return CHAT_SESSION_ARCHIVE_MAX_BYTES;
    }

    /**
     * Rejects a file that is too large to be an archive, before its content is read into memory.
     * @throws ChatSessionArchiveError
     */
    protected checkSize(size: number): void {
        if (size > this.maxBytes) {
            throw new ChatSessionArchiveError('tooLarge', 'The archive is too large.');
        }
    }

    protected download(fileName: string, content: Uint8Array): void {
        const url = URL.createObjectURL(new Blob([new Uint8Array(content)], { type: 'application/zip' }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = fileName;
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
        setTimeout(() => URL.revokeObjectURL(url), ChatSessionArchiveFileAccessImpl.REVOKE_URL_DELAY_MS);
    }

    protected pickInBrowser(): Promise<Uint8Array | undefined> {
        return new Promise<Uint8Array | undefined>((resolve, reject) => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.zip,application/zip';
            input.className = 'theia-chat-session-archive-file-input';
            const cleanup = (): void => {
                input.remove();
            };
            input.addEventListener('change', () => {
                cleanup();
                const file = input.files?.[0];
                if (!file) {
                    resolve(undefined);
                    return;
                }
                try {
                    this.checkSize(file.size);
                } catch (error) {
                    reject(error);
                    return;
                }
                file.arrayBuffer().then(buffer => resolve(new Uint8Array(buffer)), reject);
            });
            input.addEventListener('cancel', () => {
                cleanup();
                resolve(undefined);
            });
            document.body.appendChild(input);
            input.click();
        });
    }
}
