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

import { LanguageModelService } from '@theia/ai-core';
import { LanguageModelSession } from '@theia/ai-core/lib/common/language-model-interaction-model';
import { generateUuid } from '@theia/core';
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
import { PreferenceService } from '@theia/core/lib/common';
import { ApplicationServer } from '@theia/core/lib/common/application-protocol';
import { inject, injectable } from '@theia/core/shared/inversify';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { PERSISTED_SESSION_LIMIT_PREF } from '../common/ai-chat-preferences.js';
import { CHAT_DATA_VERSION, SerializedChatData } from '../common/chat-model-serialization.js';
import {
    CHAT_SESSION_ARCHIVE_FORMAT_VERSION,
    CHAT_SESSION_ARCHIVE_MANIFEST_FILE,
    CHAT_SESSION_ARCHIVE_MAX_BYTES,
    ChatSessionArchive,
    ChatSessionArchiveEntry,
    ChatSessionArchiveError,
    ChatSessionArchiveManifest
} from '../common/chat-session-archive.js';
import { ChatService, ChatSession } from '../common/chat-service.js';

/**
 * A file produced by an export, ready to be saved.
 */
export interface ChatSessionArchiveFile {
    fileName: string;
    content: Uint8Array;
}

/**
 * Outcome of checking an archive against the persisted session limit.
 */
export type ChatSessionLimitCheck =
    | { kind: 'ok' }
    | { kind: 'evicts'; count: number; limit: number }
    | { kind: 'exceedsLimit'; limit: number }
    | { kind: 'notPersisted' };

/**
 * A chat that was imported earlier from the same original chat as an archive.
 */
export interface ChatSessionEarlierImport {
    sessionId: string;
    title?: string;
}

/** Injection token of the {@link ChatSessionArchiveService}. */
export const ChatSessionArchiveService = Symbol('ChatSessionArchiveService');
/**
 * Exports chat session trees to zip archives and imports them again.
 */
export interface ChatSessionArchiveService {
    /** Whether a model log with at least one exchange exists for the session or one of its delegated sessions. */
    hasModelLog(sessionId: string): Promise<boolean>;
    /**
     * Exports the session and the sessions it delegated to into an archive. Changes no state.
     * @param options `includeModelLog`: whether the model logs of the sessions are added to the archive.
     */
    exportSession(sessionId: string, options: { includeModelLog: boolean }): Promise<ChatSessionArchiveFile>;
    /** Unzips and validates. Throws `ChatSessionArchiveError`. Changes no state. The root session comes first. */
    readArchive(content: Uint8Array): ChatSessionArchive;
    /** Checks whether the sessions of the archive fit into the persisted session limit. Changes no state. */
    checkSessionLimit(archive: ChatSessionArchive): Promise<ChatSessionLimitCheck>;
    /**
     * The open and stored chats that were imported earlier from the same original chat as the root session
     * of the archive. An import never replaces them, it adds another copy. Changes no state.
     */
    findEarlierImports(archive: ChatSessionArchive): Promise<ChatSessionEarlierImport[]>;
    /** Validates and imports an archive and returns the imported root session. Throws `ChatSessionArchiveError` for an invalid archive. */
    importArchive(archive: ChatSessionArchive): Promise<ChatSession>;
}

const SESSION_FILE_PATTERN = /^sessions\/[^/]+\.json$/;
const MODEL_LOG_FILE_PATTERN = /^model-log\/[^/]+\.json$/;
const DEFAULT_PERSISTED_SESSION_LIMIT = 25;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && !!value && !Array.isArray(value);
}

/**
 * Default {@link ChatSessionArchiveService}. Override {@link validateArchive} and {@link prepareArchiveForImport}
 * to extend the checks and the neutralisation of imported content.
 */
@injectable()
export class ChatSessionArchiveServiceImpl implements ChatSessionArchiveService {

    @inject(ChatService)
    protected readonly chatService: ChatService;

    @inject(LanguageModelService)
    protected readonly languageModelService: LanguageModelService;

    @inject(ApplicationServer)
    protected readonly applicationServer: ApplicationServer;

    @inject(PreferenceService)
    protected readonly preferenceService: PreferenceService;

    /** Upper limit for the summed uncompressed size of the admitted archive entries. */
    protected get maxBytes(): number {
        return CHAT_SESSION_ARCHIVE_MAX_BYTES;
    }

    /** The name of the application as shown to the user, if configured. */
    protected getApplicationDisplayName(): string | undefined {
        return FrontendApplicationConfigProvider.get().applicationName;
    }

    async hasModelLog(sessionId: string): Promise<boolean> {
        const tree = await this.chatService.getSerializedSessionTree(sessionId);
        return this.findModelLogs(tree).length > 0;
    }

    async exportSession(sessionId: string, options: { includeModelLog: boolean }): Promise<ChatSessionArchiveFile> {
        const tree = await this.chatService.getSerializedSessionTree(sessionId);
        const [applicationInfo, backendPlatform] = await Promise.all([
            this.applicationServer.getApplicationInfo(),
            this.applicationServer.getApplicationPlatform()
        ]);
        const date = new Date();
        const files: Record<string, Uint8Array> = {};
        const modelLogs = options.includeModelLog ? new Map(this.findModelLogs(tree).map(log => [log.id, log])) : new Map<string, LanguageModelSession>();
        const entries: ChatSessionArchiveEntry[] = tree.map(data => {
            const id = data.model.sessionId;
            const entry: ChatSessionArchiveEntry = { id, file: `sessions/${id}.json` };
            if (data.title) {
                entry.title = data.title;
            }
            files[entry.file] = strToU8(JSON.stringify(data, undefined, 2));
            const modelLog = modelLogs.get(id);
            if (modelLog) {
                entry.modelLog = { file: `model-log/${id}.json`, mayBePartial: true };
                files[entry.modelLog.file] = strToU8(ChatSessionArchive.serializeModelLog(modelLog));
            }
            return entry;
        });

        const application: NonNullable<ChatSessionArchiveManifest['application']> = {};
        if (applicationInfo?.name) {
            application.name = applicationInfo.name;
        }
        const displayName = this.getApplicationDisplayName();
        if (displayName) {
            application.displayName = displayName;
        }
        if (applicationInfo?.version) {
            application.version = applicationInfo.version;
        }
        const manifest: ChatSessionArchiveManifest = {
            formatVersion: CHAT_SESSION_ARCHIVE_FORMAT_VERSION,
            chatDataVersion: CHAT_DATA_VERSION,
            exportDate: date.toISOString(),
            application,
            backendPlatform,
            rootSessionId: tree[0].model.sessionId,
            sessions: entries
        };
        files[CHAT_SESSION_ARCHIVE_MANIFEST_FILE] = strToU8(JSON.stringify(manifest, undefined, 2));

        return {
            fileName: ChatSessionArchive.fileName({
                title: tree[0].title,
                sessionId: manifest.rootSessionId,
                date
            }),
            content: zipSync(files)
        };
    }

    readArchive(content: Uint8Array): ChatSessionArchive {
        if (content.length > this.maxBytes) {
            throw new ChatSessionArchiveError('tooLarge', 'The archive is too large.');
        }
        const files = this.unzip(content);
        const manifestContent = files[CHAT_SESSION_ARCHIVE_MANIFEST_FILE];
        if (!manifestContent) {
            throw new ChatSessionArchiveError('notAnArchive', 'The file is not a chat session archive: manifest.json is missing.');
        }
        const manifest = this.parseJson(manifestContent, CHAT_SESSION_ARCHIVE_MANIFEST_FILE);
        // The layout depends on the versions, so an archive of another version is reported as such, not as damaged.
        this.validateManifestVersions(manifest);
        if (!isRecord(manifest) || !Array.isArray(manifest.sessions)) {
            throw new ChatSessionArchiveError('invalidContent', 'The manifest is malformed.');
        }
        const sessions: SerializedChatData[] = [];
        const modelLogs: LanguageModelSession[] = [];
        // Each file is read at most once, so the parsing work is bounded by the size cap.
        const readFiles = new Set<string>();
        const readOnce = (name: string): Uint8Array => {
            if (readFiles.has(name)) {
                throw new ChatSessionArchiveError('invalidContent', `The file ${name} is referenced more than once.`);
            }
            readFiles.add(name);
            return this.getFile(files, name);
        };
        for (const entry of manifest.sessions) {
            if (!isRecord(entry) || typeof entry.file !== 'string') {
                throw new ChatSessionArchiveError('invalidContent', 'A manifest entry is malformed.');
            }
            sessions.push(this.parseJson(readOnce(entry.file), entry.file) as SerializedChatData);
            if (entry.modelLog !== undefined) {
                if (!isRecord(entry.modelLog) || typeof entry.modelLog.file !== 'string') {
                    throw new ChatSessionArchiveError('invalidContent', 'A model log reference in the manifest is malformed.');
                }
                const modelLog = this.parseJson(readOnce(entry.modelLog.file), entry.modelLog.file);
                if (!isRecord(modelLog)) {
                    throw new ChatSessionArchiveError('invalidContent', `The model log ${entry.modelLog.file} is malformed.`);
                }
                modelLogs.push(modelLog as unknown as LanguageModelSession);
            }
        }
        const archive: ChatSessionArchive = { manifest: manifest as unknown as ChatSessionArchiveManifest, sessions, modelLogs };
        this.validateArchive(archive);
        const rootSessionId = archive.manifest.rootSessionId;
        archive.sessions = [
            ...sessions.filter(session => session.model.sessionId === rootSessionId),
            ...sessions.filter(session => session.model.sessionId !== rootSessionId)
        ];
        return archive;
    }

    async checkSessionLimit(archive: ChatSessionArchive): Promise<ChatSessionLimitCheck> {
        const limit = this.preferenceService.get<number>(PERSISTED_SESSION_LIMIT_PREF, DEFAULT_PERSISTED_SESSION_LIMIT);
        if (limit < 0) {
            return { kind: 'ok' };
        }
        if (limit === 0) {
            return { kind: 'notPersisted' };
        }
        const importing = archive.sessions.length;
        if (importing > limit) {
            return { kind: 'exceedsLimit', limit };
        }
        const stored = Object.keys(await this.chatService.getPersistedSessions()).length;
        const excess = stored + importing - limit;
        return excess > 0 ? { kind: 'evicts', count: excess, limit } : { kind: 'ok' };
    }

    async findEarlierImports(archive: ChatSessionArchive): Promise<ChatSessionEarlierImport[]> {
        const originalSessionId = archive.manifest.rootSessionId;
        const found = new Map<string, ChatSessionEarlierImport>();
        // Open sessions come first: their title is the current one, and they may not be stored yet.
        for (const session of this.chatService.getSessions()) {
            if (session.importedFrom?.originalSessionId === originalSessionId) {
                found.set(session.id, { sessionId: session.id, title: session.title });
            }
        }
        for (const metadata of Object.values(await this.chatService.getPersistedSessions())) {
            if (metadata.importedFrom?.originalSessionId === originalSessionId && !found.has(metadata.sessionId)) {
                found.set(metadata.sessionId, { sessionId: metadata.sessionId, title: metadata.title });
            }
        }
        return Array.from(found.values());
    }

    async importArchive(archive: ChatSessionArchive): Promise<ChatSession> {
        this.validateArchive(archive);
        const prepared = this.prepareArchiveForImport(archive);
        const imported = await this.chatService.importSessions(prepared);
        return imported[0];
    }

    /**
     * Checks an archive read from an untrusted file.
     * @throws ChatSessionArchiveError
     */
    protected validateArchive(archive: ChatSessionArchive): void {
        try {
            ChatSessionArchive.validate(archive);
        } catch (error) {
            throw error instanceof ChatSessionArchiveError ? error : new ChatSessionArchiveError('invalidContent', 'The archive content is invalid.');
        }
    }

    /**
     * Checks the versions of a manifest read from an untrusted file, before the archive is read by its layout.
     * @throws ChatSessionArchiveError
     */
    protected validateManifestVersions(manifest: unknown): void {
        ChatSessionArchive.validateVersions(manifest);
    }

    /**
     * Returns the session data to import, root first, with new IDs and neutralised content. Expects a validated archive.
     */
    protected prepareArchiveForImport(archive: ChatSessionArchive): SerializedChatData[] {
        return ChatSessionArchive.prepareForImport(archive, { createId: generateUuid, now: Date.now() });
    }

    /** Model logs with at least one exchange for the sessions of the tree. */
    protected findModelLogs(tree: SerializedChatData[]): LanguageModelSession[] {
        const ids = new Set(tree.map(data => data.model.sessionId));
        return this.languageModelService.sessions.filter(session => ids.has(session.id) && session.exchanges.length > 0);
    }

    /**
     * Unzips the content, admitting only the manifest and the session and model log files.
     * @throws ChatSessionArchiveError
     */
    protected unzip(content: Uint8Array): Record<string, Uint8Array> {
        let totalSize = 0;
        try {
            return unzipSync(content, {
                filter: file => {
                    if (file.name !== CHAT_SESSION_ARCHIVE_MANIFEST_FILE && !SESSION_FILE_PATTERN.test(file.name) && !MODEL_LOG_FILE_PATTERN.test(file.name)) {
                        return false;
                    }
                    // Stored entries are copied by their compressed size, so the larger of both sizes counts.
                    totalSize += Math.max(file.size, file.originalSize);
                    if (totalSize > this.maxBytes) {
                        throw new ChatSessionArchiveError('tooLarge', 'The archive is too large.');
                    }
                    return true;
                }
            });
        } catch (error) {
            if (error instanceof ChatSessionArchiveError) {
                throw error;
            }
            throw new ChatSessionArchiveError('notAnArchive', 'The file is not a zip archive.');
        }
    }

    protected getFile(files: Record<string, Uint8Array>, name: string): Uint8Array {
        const file = Object.prototype.hasOwnProperty.call(files, name) ? files[name] : undefined;
        if (!file) {
            throw new ChatSessionArchiveError('invalidContent', `The archive does not contain the file ${name}.`);
        }
        return file;
    }

    protected parseJson(content: Uint8Array, name: string): unknown {
        try {
            return JSON.parse(strFromU8(content));
        } catch {
            throw new ChatSessionArchiveError('invalidContent', `The file ${name} is not valid JSON.`);
        }
    }
}
