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

import { LanguageModelSession } from '@theia/ai-core/lib/common/language-model-interaction-model';
import { CHAT_DATA_VERSION, SerializedChatData } from './chat-model-serialization.js';

/** Version of the archive layout. */
export const CHAT_SESSION_ARCHIVE_FORMAT_VERSION = 1;
/** Upper limit for the size of an archive file that is read for import. */
export const CHAT_SESSION_ARCHIVE_MAX_BYTES = 100 * 1024 * 1024;
/** Name of the manifest file at the root of the archive. */
export const CHAT_SESSION_ARCHIVE_MANIFEST_FILE = 'manifest.json';

/**
 * Describes one exported session inside the archive manifest.
 */
export interface ChatSessionArchiveEntry {
    id: string;
    title?: string;
    /** `sessions/<id>.json` */
    file: string;
    modelLog?: {
        /** `model-log/<id>.json` */
        file: string;
        mayBePartial: true;
    };
}

/**
 * The `manifest.json` of a chat session archive.
 */
export interface ChatSessionArchiveManifest {
    formatVersion: number;
    chatDataVersion: number;
    exportDate: string;
    application?: { name?: string; displayName?: string; version?: string };
    backendPlatform?: string;
    rootSessionId: string;
    sessions: ChatSessionArchiveEntry[];
}

/**
 * An archive in memory. `sessions[0]` is the root session.
 */
export interface ChatSessionArchive {
    manifest: ChatSessionArchiveManifest;
    sessions: SerializedChatData[];
    modelLogs: LanguageModelSession[];
}

/**
 * Why an archive cannot be read or imported:
 * - `notAnArchive`: the file is not a zip archive or has no manifest.
 * - `unsupportedFormat`: the archive layout version is not supported.
 * - `newerDataVersion`: the chat data was written by a newer version of the application.
 * - `invalidContent`: the archive is damaged, incomplete or malformed.
 * - `tooLarge`: the file or its content exceeds the size limit.
 */
export type ChatSessionArchiveErrorReason = 'notAnArchive' | 'unsupportedFormat' | 'newerDataVersion' | 'invalidContent' | 'tooLarge';

/**
 * Thrown when an archive cannot be read or imported.
 */
export class ChatSessionArchiveError extends Error {
    constructor(
        readonly reason: ChatSessionArchiveErrorReason,
        message: string,
        /** Set for `unsupportedFormat` and `newerDataVersion`. */
        readonly versions?: { archive: number; supported: number }
    ) {
        super(message);
        this.name = 'ChatSessionArchiveError';
        Object.setPrototypeOf(this, ChatSessionArchiveError.prototype);
    }
}

const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{16,}$/;
const MAX_SLUG_LENGTH = 40;

function invalid(message: string): ChatSessionArchiveError {
    return new ChatSessionArchiveError('invalidContent', message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && !!value && !Array.isArray(value);
}

function isOptionalString(value: unknown): boolean {
    return value === undefined || typeof value === 'string';
}

function isArrayOfRecords(value: unknown): value is Record<string, unknown>[] {
    return Array.isArray(value) && value.every(isRecord);
}

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function trimDashes(text: string): string {
    return text.replace(/^-+|-+$/g, '');
}

function pad(value: number): string {
    return String(value).padStart(2, '0');
}

export namespace ChatSessionArchive {

    /**
     * Builds the file name of an exported archive.
     */
    export function fileName(options: { title?: string; sessionId: string; date: Date }): string {
        const { title, sessionId, date } = options;
        const parts = ['chat'];
        if (title) {
            // Cut by code points, so that a character outside the Basic Multilingual Plane is not split.
            const slug = trimDashes(Array.from(trimDashes(title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-'))).slice(0, MAX_SLUG_LENGTH).join(''));
            if (slug) {
                parts.push(slug);
            }
        }
        parts.push(sessionId.substring(0, 8));
        parts.push(`${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`);
        return `${parts.join('-')}.zip`;
    }

    /**
     * Checks an archive read from an untrusted file.
     * @throws ChatSessionArchiveError
     */
    export function validate(archive: ChatSessionArchive): void {
        const manifest = archive?.manifest;
        validateVersions(manifest);
        if (typeof manifest.exportDate !== 'string' || Number.isNaN(Date.parse(manifest.exportDate))) {
            throw invalid('The export date is missing or invalid.');
        }
        const application = manifest.application;
        if (application !== undefined && (!isRecord(application) || !isOptionalString(application.name)
            || !isOptionalString(application.displayName) || !isOptionalString(application.version))) {
            throw invalid('The application information is malformed.');
        }
        if (!isOptionalString(manifest.backendPlatform)) {
            throw invalid('The backend platform is malformed.');
        }
        if (!Array.isArray(manifest.sessions) || manifest.sessions.length === 0 || !Array.isArray(archive.sessions)) {
            throw invalid('The archive contains no sessions.');
        }
        if (typeof manifest.rootSessionId !== 'string' || !SESSION_ID_PATTERN.test(manifest.rootSessionId)) {
            throw invalid('The root session ID is invalid.');
        }
        const entryIds = new Set<string>();
        for (const entry of manifest.sessions) {
            if (!isRecord(entry) || typeof entry.id !== 'string' || !SESSION_ID_PATTERN.test(entry.id)) {
                throw invalid('A session ID in the manifest is invalid.');
            }
            if (!isOptionalString(entry.title)) {
                throw invalid('A session title in the manifest is malformed.');
            }
            if (entryIds.has(entry.id)) {
                throw invalid(`Duplicate session ID in the manifest: ${entry.id}`);
            }
            entryIds.add(entry.id);
        }
        if (!entryIds.has(manifest.rootSessionId)) {
            throw invalid('The root session is not part of the archive.');
        }
        const sessionIds = new Set<string>();
        for (const session of archive.sessions) {
            assertSessionShape(session);
            assertNotNewer(session.version);
            const id = session.model.sessionId;
            if (!SESSION_ID_PATTERN.test(id)) {
                throw invalid('A session ID in the session data is invalid.');
            }
            if (sessionIds.has(id)) {
                throw invalid(`Duplicate session in the archive: ${id}`);
            }
            if (!entryIds.has(id)) {
                throw invalid(`The session ${id} has no manifest entry.`);
            }
            sessionIds.add(id);
        }
        for (const id of entryIds) {
            if (!sessionIds.has(id)) {
                throw invalid(`The session ${id} is listed in the manifest but missing.`);
            }
        }
    }

    /**
     * Checks the versions of a manifest read from an untrusted file. The layout of an archive depends on them,
     * so they are checked before anything else of the archive is read.
     * @throws ChatSessionArchiveError
     */
    export function validateVersions(manifest: unknown): asserts manifest is Record<string, unknown> {
        if (!isRecord(manifest)) {
            throw invalid('The manifest is missing.');
        }
        if (manifest.formatVersion !== CHAT_SESSION_ARCHIVE_FORMAT_VERSION) {
            throw new ChatSessionArchiveError('unsupportedFormat', `Unsupported archive format version: ${String(manifest.formatVersion)}`,
                { archive: Number(manifest.formatVersion), supported: CHAT_SESSION_ARCHIVE_FORMAT_VERSION });
        }
        assertNotNewer(manifest.chatDataVersion);
    }

    function assertNotNewer(version: unknown): void {
        if (typeof version !== 'number' || !Number.isFinite(version)) {
            throw invalid('A data version is missing or invalid.');
        }
        if (version > CHAT_DATA_VERSION) {
            throw new ChatSessionArchiveError('newerDataVersion',
                `The archive uses chat data version ${version}, which is newer than the supported version ${CHAT_DATA_VERSION}.`,
                { archive: version, supported: CHAT_DATA_VERSION });
        }
    }

    function assertSessionShape(session: unknown): asserts session is SerializedChatData {
        if (!isRecord(session) || !isRecord(session.model)) {
            throw invalid('A session has no model.');
        }
        if (!isOptionalString(session.title) || !isOptionalString(session.pinnedAgentId)
            || typeof session.saveDate !== 'number' || !Number.isFinite(session.saveDate)) {
            throw invalid('A session is malformed.');
        }
        const model = session.model;
        if (typeof model.sessionId !== 'string' || !isRecord(model.hierarchy)
            || !isArrayOfRecords(model.requests) || !isArrayOfRecords(model.responses)) {
            throw invalid('A session model is malformed.');
        }
        for (const request of model.requests) {
            const changeSet = request.changeSet;
            if (changeSet !== undefined && (!isRecord(changeSet) || !isArrayOfRecords(changeSet.elements))) {
                throw invalid('A change set is malformed.');
            }
        }
        for (const response of model.responses) {
            if (!isArrayOfRecords(response.content)) {
                throw invalid('The content of a response is malformed.');
            }
        }
    }

    /**
     * Returns new session data, root first: new IDs, fixed links, `importedFrom`, `saveDate`, neutralised content.
     * Does not mutate the archive. Expects that {@link validate} has passed.
     */
    export function prepareForImport(archive: ChatSessionArchive, options: { createId: () => string; now: number }): SerializedChatData[] {
        const rootOldId = archive.manifest.rootSessionId;
        const ordered = [...archive.sessions].sort((a, b) =>
            Number(b.model.sessionId === rootOldId) - Number(a.model.sessionId === rootOldId));
        const idMap = new Map<string, string>();
        for (const session of ordered) {
            idMap.set(session.model.sessionId, options.createId());
        }
        const rootNewId = idMap.get(rootOldId)!;
        // IDs are validated to contain only [A-Za-z0-9_-]; escaping is a second line of defense.
        // A single pass with the longest IDs first never rewrites text that was already replaced.
        const pattern = new RegExp([...idMap.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|'), 'g');
        const replaceIds = (text: string): string => text.replace(pattern, match => idMap.get(match) ?? match);
        const application = archive.manifest.application;

        return ordered.map(original => {
            const oldId = original.model.sessionId;
            const session = JSON.parse(replaceIds(JSON.stringify(original))) as SerializedChatData;
            if (oldId === rootOldId) {
                delete session.parentSessionId;
                delete session.rootSessionId;
            } else {
                session.rootSessionId = rootNewId;
                session.parentSessionId = original.parentSessionId && idMap.has(original.parentSessionId)
                    ? idMap.get(original.parentSessionId) : rootNewId;
            }
            session.saveDate = options.now;
            session.importedFrom = {
                applicationName: application?.displayName ?? application?.name,
                applicationVersion: application?.version,
                exportDate: archive.manifest.exportDate,
                originalSessionId: oldId
            };
            for (const request of session.model.requests) {
                for (const element of request.changeSet?.elements ?? []) {
                    element.readOnly = true;
                }
            }
            for (const response of session.model.responses) {
                disableCommands(response.content);
            }
            return session;
        });
    }

    function disableCommands(value: unknown): void {
        if (Array.isArray(value)) {
            value.forEach(disableCommands);
        } else if (isRecord(value)) {
            if (value.kind === 'command' && isRecord(value.data)) {
                value.data.disabled = true;
            }
            Object.values(value).forEach(disableCommands);
        }
    }

    /**
     * JSON text of a model log that tolerates functions, cancellation tokens and cyclic references.
     * The chunks of a streamed response are joined, see {@link mergeStreamedChunks}.
     */
    export function serializeModelLog(session: LanguageModelSession): string {
        const ancestors: object[] = [];
        const convert = (value: unknown): unknown => {
            if (typeof value === 'function' || typeof value === 'symbol') {
                return undefined;
            }
            if (typeof value === 'bigint') {
                return value.toString();
            }
            if (typeof value !== 'object' || !value) {
                return value;
            }
            if (ancestors.includes(value)) {
                return undefined;
            }
            if (value instanceof Error) {
                // The own properties of an error are not enumerable; the model log is read for debugging, so keep them.
                return { name: value.name, message: value.message, stack: value.stack };
            }
            const toJSON = (value as { toJSON?: unknown }).toJSON;
            ancestors.push(value);
            try {
                if (typeof toJSON === 'function') {
                    return convert(toJSON.call(value));
                }
                if (Array.isArray(value)) {
                    return value.map(convert);
                }
                const result: Record<string, unknown> = {};
                for (const [key, child] of Object.entries(value)) {
                    if (key !== 'cancellationToken') {
                        result[key] = convert(child);
                    }
                }
                return result;
            } finally {
                ancestors.pop();
            }
        };
        const log = convert(session);
        mergeStreamedChunks(log);
        return JSON.stringify(log, undefined, 2);
    }

    /**
     * A streamed response is recorded as one part per chunk the provider sent. Joins each run of consecutive
     * text chunks, and of consecutive thinking chunks, into one part, so that the log can be read. Other parts,
     * such as tool calls and usage, and the order of the parts are kept.
     */
    function mergeStreamedChunks(log: unknown): void {
        if (!isRecord(log) || !Array.isArray(log.exchanges)) {
            return;
        }
        for (const exchange of log.exchanges) {
            if (!isRecord(exchange) || !Array.isArray(exchange.requests)) {
                continue;
            }
            for (const request of exchange.requests) {
                if (isRecord(request) && isRecord(request.response) && Array.isArray(request.response.parts)) {
                    request.response.parts = mergeChunks(request.response.parts);
                }
            }
        }
    }

    function mergeChunks(parts: unknown[]): unknown[] {
        const merged: unknown[] = [];
        for (const part of parts) {
            const previous = merged[merged.length - 1];
            if (isTextChunk(part) && isTextChunk(previous)) {
                previous.content += part.content;
            } else if (isThinkingChunk(part) && isThinkingChunk(previous)) {
                previous.thought += part.thought;
                previous.signature = (previous.signature ?? '') + (part.signature ?? '');
            } else {
                merged.push(part);
            }
        }
        return merged;
    }

    /** A part that holds text and nothing else. */
    function isTextChunk(part: unknown): part is { content: string } {
        return isRecord(part) && typeof part.content === 'string' && Object.keys(part).length === 1;
    }

    /** A part that holds a thought, possibly with its signature, and nothing else. */
    function isThinkingChunk(part: unknown): part is { thought: string; signature?: string } {
        return isRecord(part) && typeof part.thought === 'string' && isOptionalString(part.signature)
            && Object.keys(part).every(key => key === 'thought' || key === 'signature');
    }
}
