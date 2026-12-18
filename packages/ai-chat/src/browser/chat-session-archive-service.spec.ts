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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
const disableJSDOM = enableJSDOM();
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { Container } from '@theia/core/shared/inversify';
import { PreferenceService } from '@theia/core/lib/common';
import { ApplicationServer } from '@theia/core/lib/common/application-protocol';
import { LanguageModelService } from '@theia/ai-core';
import { LanguageModelSession } from '@theia/ai-core/lib/common/language-model-interaction-model';
import { ChatService } from '../common/chat-service.js';
import { ChatSessionIndex } from '../common/chat-session-store.js';
import { CHAT_DATA_VERSION, ChatSessionImportInfo, SerializedChatData } from '../common/chat-model-serialization.js';
import { PERSISTED_SESSION_LIMIT_PREF } from '../common/ai-chat-preferences.js';
import { ChatSessionArchive, ChatSessionArchiveError, ChatSessionArchiveErrorReason } from '../common/chat-session-archive.js';
import { ChatSessionArchiveService, ChatSessionArchiveServiceImpl } from './chat-session-archive-service.js';

disableJSDOM();

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';

function serialized(id: string, title: string | undefined, parent?: string): SerializedChatData {
    return {
        version: CHAT_DATA_VERSION,
        title,
        saveDate: 1,
        ...(parent ? { rootSessionId: A, parentSessionId: parent } : {}),
        model: {
            sessionId: id,
            location: 'panel',
            hierarchy: { rootBranchId: 'root', branches: {} },
            requests: [],
            responses: []
        }
    } as unknown as SerializedChatData;
}

const tree: SerializedChatData[] = [serialized(A, 'Root title'), serialized(B, 'Child', A)];
const exchange = { id: 'x', requests: [], metadata: {} } as unknown as LanguageModelSession['exchanges'][number];

class TestableService extends ChatSessionArchiveServiceImpl {
    maxBytesOverride?: number;
    calls: string[] = [];
    protected override validateArchive(archive: ChatSessionArchive): void {
        this.calls.push('validate');
        super.validateArchive(archive);
    }
    protected override prepareArchiveForImport(archive: ChatSessionArchive): SerializedChatData[] {
        this.calls.push('prepare');
        return super.prepareArchiveForImport(archive);
    }
    protected override get maxBytes(): number {
        return this.maxBytesOverride ?? super.maxBytes;
    }
    unzipForTest(content: Uint8Array): Record<string, Uint8Array> {
        return this.unzip(content);
    }
    protected override getApplicationDisplayName(): string | undefined {
        return 'Theia Browser Example';
    }
}

function expectReason(fn: () => unknown, reason: ChatSessionArchiveErrorReason): void {
    try {
        fn();
    } catch (error) {
        expect(error).to.be.instanceOf(ChatSessionArchiveError);
        expect((error as ChatSessionArchiveError).reason).to.equal(reason);
        return;
    }
    expect.fail('expected an error');
}

describe('ChatSessionArchiveService', () => {
    let service: TestableService;
    let importCalls: SerializedChatData[][];
    let languageModelService: { sessions: LanguageModelSession[] };
    let applicationInfo: { name: string; version: string } | undefined;
    let limit: number;
    let persisted: ChatSessionIndex;
    let openSessions: Array<{ id: string; title?: string; importedFrom?: ChatSessionImportInfo }>;

    beforeEach(() => {
        importCalls = [];
        languageModelService = { sessions: [] };
        applicationInfo = { name: '@theia/example-browser', version: '1.77.0' };
        limit = 25;
        persisted = {};
        openSessions = [];
        const chatService = {
            getSerializedSessionTree: async () => tree.map(data => JSON.parse(JSON.stringify(data)) as SerializedChatData),
            importSessions: async (sessions: SerializedChatData[]) => {
                importCalls.push(sessions);
                return sessions.map(s => ({ id: s.model.sessionId }));
            },
            getPersistedSessions: async () => persisted,
            getSessions: () => openSessions
        };
        const applicationServer = {
            getApplicationInfo: async () => applicationInfo,
            getApplicationPlatform: async () => 'darwin-arm64'
        };
        const preferenceService = {
            get: (name: string, fallback: unknown) => name === PERSISTED_SESSION_LIMIT_PREF ? limit : fallback
        };
        const container = new Container();
        container.bind(ChatService).toConstantValue(chatService as unknown as ChatService);
        container.bind(LanguageModelService).toConstantValue(languageModelService as unknown as LanguageModelService);
        container.bind(ApplicationServer).toConstantValue(applicationServer as unknown as ApplicationServer);
        container.bind(PreferenceService).toConstantValue(preferenceService as unknown as PreferenceService);
        container.bind(TestableService).toSelf().inSingletonScope();
        service = container.get(TestableService);
    });

    const exportArchive = async (includeModelLog: boolean): Promise<ChatSessionArchive> =>
        service.readArchive((await service.exportSession(A, { includeModelLog })).content);

    describe('exportSession', () => {
        it('exports a readable archive without the model log by default', async () => {
            languageModelService.sessions = [{ id: A, exchanges: [exchange] }];
            const file = await service.exportSession(A, { includeModelLog: false });
            expect(file.fileName).to.match(/^chat-root-title-a{8}-\d{8}-\d{6}\.zip$/);
            expect(Object.keys(unzipSync(file.content)).sort()).to.deep.equal(['manifest.json', `sessions/${A}.json`, `sessions/${B}.json`]);
            const archive = service.readArchive(file.content);
            expect(archive.manifest).to.deep.include({ formatVersion: 1, chatDataVersion: CHAT_DATA_VERSION, rootSessionId: A, backendPlatform: 'darwin-arm64' });
            expect(archive.manifest.application).to.deep.equal({ name: '@theia/example-browser', displayName: 'Theia Browser Example', version: '1.77.0' });
            expect(Object.keys(archive.manifest).sort()).to.deep.equal(
                ['application', 'backendPlatform', 'chatDataVersion', 'exportDate', 'formatVersion', 'rootSessionId', 'sessions']);
            expect(archive.sessions).to.deep.equal(tree);
            expect(archive.modelLogs).to.be.empty;
        });

        it('includes the model log only for sessions that have one, when asked', async () => {
            languageModelService.sessions = [{ id: A, exchanges: [exchange] }, { id: B, exchanges: [] }];
            const file = await service.exportSession(A, { includeModelLog: true });
            expect(Object.keys(unzipSync(file.content))).to.include(`model-log/${A}.json`).and.not.include(`model-log/${B}.json`);
            const archive = service.readArchive(file.content);
            expect(archive.manifest.sessions[0].modelLog).to.deep.equal({ file: `model-log/${A}.json`, mayBePartial: true });
            expect(archive.manifest.sessions[1].modelLog).to.be.undefined;
            expect(archive.modelLogs.map(log => log.id)).to.deep.equal([A]);
        });

        it('omits application name and version when the application info is unavailable', async () => {
            applicationInfo = undefined;
            const file = await service.exportSession(A, { includeModelLog: false });
            expect(service.readArchive(file.content).manifest.application).to.deep.equal({ displayName: 'Theia Browser Example' });
        });
    });

    describe('hasModelLog', () => {
        it('reports a model log on a delegated session', async () => {
            languageModelService.sessions = [{ id: B, exchanges: [exchange] }];
            expect(await service.hasModelLog(A)).to.be.true;
            languageModelService.sessions = [{ id: B, exchanges: [] }];
            expect(await service.hasModelLog(A)).to.be.false;
        });
    });

    describe('readArchive', () => {
        it('rejects data that is not a zip', () => expectReason(() => service.readArchive(strToU8('{"not":"a zip"}')), 'notAnArchive'));
        it('rejects a zip without a manifest', () => expectReason(() => service.readArchive(zipSync({ 'readme.txt': strToU8('x') })), 'notAnArchive'));
        it('rejects a manifest that is not valid JSON', () => expectReason(() => service.readArchive(zipSync({ 'manifest.json': strToU8('{') })), 'invalidContent'));

        it('ignores entries outside the known layout', async () => {
            const files = unzipSync((await service.exportSession(A, { includeModelLog: false })).content);
            files['../evil.json'] = strToU8('{}');
            files['sessions/nested/x.json'] = strToU8('{}');
            files['notes.txt'] = strToU8('x');
            expect(service.readArchive(zipSync(files)).sessions).to.have.lengthOf(2);
        });

        it('rejects an archive larger than the size cap', async () => {
            const { content } = await service.exportSession(A, { includeModelLog: false });
            service.maxBytesOverride = 10;
            expectReason(() => service.readArchive(content), 'tooLarge');
        });

        it('counts stored entries by their real size, not by the recorded uncompressed size', async () => {
            const files = unzipSync((await service.exportSession(A, { includeModelLog: false })).content);
            const stored = zipSync(files, { level: 0 });
            const view = new DataView(stored.buffer, stored.byteOffset, stored.byteLength);
            for (let i = 0; i + 28 < stored.length; i++) {
                if (view.getUint32(i, true) === 0x02014b50) {
                    view.setUint32(i + 24, 0, true);
                }
            }
            service.maxBytesOverride = files[`sessions/${A}.json`].length - 1;
            let error: unknown;
            try {
                service.unzipForTest(stored);
            } catch (e) {
                error = e;
            }
            expect(error).to.be.instanceOf(ChatSessionArchiveError);
            expect((error as ChatSessionArchiveError).reason).to.equal('tooLarge');
        });

        it('rejects a file that is larger than the size cap', () => {
            service.maxBytesOverride = 10;
            expectReason(() => service.readArchive(new Uint8Array(11)), 'tooLarge');
        });

        it('rejects two manifest entries that name the same file', async () => {
            const files = unzipSync((await service.exportSession(A, { includeModelLog: false })).content);
            const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
            manifest.sessions[1].file = manifest.sessions[0].file;
            files['manifest.json'] = strToU8(JSON.stringify(manifest));
            expectReason(() => service.readArchive(zipSync(files)), 'invalidContent');
        });

        it('rejects two model logs that name the same file', async () => {
            languageModelService.sessions = [{ id: A, exchanges: [exchange] }, { id: B, exchanges: [exchange] }];
            const files = unzipSync((await service.exportSession(A, { includeModelLog: true })).content);
            const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
            manifest.sessions[1].modelLog.file = manifest.sessions[0].modelLog.file;
            files['manifest.json'] = strToU8(JSON.stringify(manifest));
            expectReason(() => service.readArchive(zipSync(files)), 'invalidContent');
        });

        it('rejects a manifest entry whose session file is missing', async () => {
            const files = unzipSync((await service.exportSession(A, { includeModelLog: false })).content);
            delete files[`sessions/${B}.json`];
            expectReason(() => service.readArchive(zipSync(files)), 'invalidContent');
        });

        it('rejects a manifest entry whose model log file is missing', async () => {
            languageModelService.sessions = [{ id: A, exchanges: [exchange] }];
            const files = unzipSync((await service.exportSession(A, { includeModelLog: true })).content);
            delete files[`model-log/${A}.json`];
            expectReason(() => service.readArchive(zipSync(files)), 'invalidContent');
        });

        it('reports another format version before it reads the archive by the known layout', async () => {
            const files = unzipSync((await service.exportSession(A, { includeModelLog: false })).content);
            // A later format may list and place the sessions differently.
            const manifest = { formatVersion: 2, chatDataVersion: CHAT_DATA_VERSION, chats: [{ id: A, path: `chats/${A}.json` }] };
            expectReason(() => service.readArchive(zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)), [`chats/${A}.json`]: files[`sessions/${A}.json`] })),
                'unsupportedFormat');
        });

        it('reports a newer chat data version before it reads the sessions', async () => {
            const files = unzipSync((await service.exportSession(A, { includeModelLog: false })).content);
            const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
            manifest.chatDataVersion = CHAT_DATA_VERSION + 1;
            files['manifest.json'] = strToU8(JSON.stringify(manifest));
            delete files[`sessions/${B}.json`];
            expectReason(() => service.readArchive(zipSync(files)), 'newerDataVersion');
        });

        it('rejects a manifest file reference outside the known layout', async () => {
            const files = unzipSync((await service.exportSession(A, { includeModelLog: false })).content);
            const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
            manifest.sessions[0].file = '../evil.json';
            files['manifest.json'] = strToU8(JSON.stringify(manifest));
            expectReason(() => service.readArchive(zipSync(files)), 'invalidContent');
        });

        it('returns the root session first when its manifest entry is last', async () => {
            const files = unzipSync((await service.exportSession(A, { includeModelLog: false })).content);
            const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
            manifest.sessions.reverse();
            files['manifest.json'] = strToU8(JSON.stringify(manifest));
            const archive = service.readArchive(zipSync(files));
            expect(archive.manifest.sessions[0].id).to.equal(B);
            expect(archive.sessions.map(session => session.model.sessionId)).to.deep.equal([A, B]);
        });

        it('validates and prepares through the protected methods', async () => {
            const { content } = await service.exportSession(A, { includeModelLog: false });
            service.readArchive(content);
            expect(service.calls).to.deep.equal(['validate']);
        });

        it('rejects session data that is not valid JSON', async () => {
            const files = unzipSync((await service.exportSession(A, { includeModelLog: false })).content);
            files[`sessions/${A}.json`] = strToU8('{');
            expectReason(() => service.readArchive(zipSync(files)), 'invalidContent');
        });
    });

    describe('importArchive', () => {
        it('imports with new IDs, twice independently', async () => {
            languageModelService.sessions = [{ id: A, exchanges: [exchange] }];
            const archive = await exportArchive(true);
            const first = await service.importArchive(archive);
            const second = await service.importArchive(archive);
            const [firstCall, secondCall] = importCalls;
            expect(first.id).to.equal(firstCall[0].model.sessionId);
            expect(second.id).to.equal(secondCall[0].model.sessionId);
            expect(new Set([A, B, ...firstCall.map(s => s.model.sessionId), ...secondCall.map(s => s.model.sessionId)]).size).to.equal(6);
            expect(firstCall[0].importedFrom!.originalSessionId).to.equal(A);
            expect(languageModelService.sessions.map(s => s.id)).to.deep.equal([A]);
        });

        it('validates the archive itself and imports nothing when it is invalid', async () => {
            const archive = await exportArchive(false);
            archive.manifest.rootSessionId = 'x';
            let error: unknown;
            try {
                await service.importArchive(archive);
            } catch (e) {
                error = e;
            }
            expect(error).to.be.instanceOf(ChatSessionArchiveError);
            expect((error as ChatSessionArchiveError).reason).to.equal('invalidContent');
            expect(importCalls).to.be.empty;
        });

        it('validates and prepares through the protected methods', async () => {
            const archive = await exportArchive(false);
            service.calls = [];
            await service.importArchive(archive);
            expect(service.calls).to.deep.equal(['validate', 'prepare']);
        });
    });

    describe('checkSessionLimit', () => {
        const storedSessions = (count: number): ChatSessionIndex => {
            const index: ChatSessionIndex = {};
            for (let i = 0; i < count; i++) {
                index[`stored-${i}`] = { sessionId: `stored-${i}` } as ChatSessionIndex[string];
            }
            return index;
        };

        it('is ok when unlimited', async () => {
            limit = -1;
            expect(await service.checkSessionLimit(await exportArchive(false))).to.deep.equal({ kind: 'ok' });
        });
        it('is not persisted when the limit is 0', async () => {
            limit = 0;
            expect(await service.checkSessionLimit(await exportArchive(false))).to.deep.equal({ kind: 'notPersisted' });
        });
        it('exceeds when the archive alone is larger', async () => {
            limit = 1;
            expect(await service.checkSessionLimit(await exportArchive(false))).to.deep.equal({ kind: 'exceedsLimit', limit: 1 });
        });
        it('evicts when stored plus archive exceed', async () => {
            persisted = storedSessions(24);
            expect(await service.checkSessionLimit(await exportArchive(false))).to.deep.equal({ kind: 'evicts', count: 1, limit: 25 });
        });
        it('is ok when it fits', async () => {
            persisted = storedSessions(23);
            expect(await service.checkSessionLimit(await exportArchive(false))).to.deep.equal({ kind: 'ok' });
        });
    });

    describe('findEarlierImports', () => {
        const importedFrom = (originalSessionId: string): ChatSessionImportInfo => ({ exportDate: '2026-12-02T12:00:00.000Z', originalSessionId });
        const stored = (sessionId: string, title: string, origin?: string): ChatSessionIndex[string] =>
            ({ sessionId, title, importedFrom: origin ? importedFrom(origin) : undefined } as ChatSessionIndex[string]);

        it('finds nothing when the chat was not imported before', async () => {
            persisted = { x: stored('x', 'Own chat'), y: stored('y', 'Other import', 'some-other-original-id') };
            openSessions = [{ id: 'z', title: 'Open chat' }];
            expect(await service.findEarlierImports(await exportArchive(false))).to.deep.equal([]);
        });

        it('finds stored chats imported from the same original chat', async () => {
            persisted = { x: stored('x', 'First copy', A), y: stored('y', 'Second copy', A), z: stored('z', 'Own chat') };
            expect(await service.findEarlierImports(await exportArchive(false))).to.deep.equal([
                { sessionId: 'x', title: 'First copy' }, { sessionId: 'y', title: 'Second copy' }
            ]);
        });

        it('finds an open chat that is not stored, and reports a chat that is both open and stored once with its current title', async () => {
            persisted = { x: stored('x', 'Stored title', A) };
            openSessions = [{ id: 'x', title: 'Renamed', importedFrom: importedFrom(A) }, { id: 'y', title: 'Not stored', importedFrom: importedFrom(A) }];
            expect(await service.findEarlierImports(await exportArchive(false))).to.deep.equal([
                { sessionId: 'x', title: 'Renamed' }, { sessionId: 'y', title: 'Not stored' }
            ]);
        });

        it('does not count a copy of a delegated session of the archive', async () => {
            persisted = { x: stored('x', 'Child copy', B) };
            expect(await service.findEarlierImports(await exportArchive(false))).to.deep.equal([]);
        });
    });

    it('is exported as an interface symbol', () => {
        expect(ChatSessionArchiveService).to.be.a('symbol');
    });
});
