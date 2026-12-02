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
import { expect } from 'chai';
import { ChatAgentLocation } from './chat-agents.js';
import { CHAT_DATA_VERSION, SerializableChatResponseContentData, SerializedChatData } from './chat-model-serialization.js';
import { ChatSessionArchive, ChatSessionArchiveError, ChatSessionArchiveErrorReason } from './chat-session-archive.js';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const OUT = 'cccccccc-0000-4000-8000-000000000003';
const OUT2 = 'dddddddd-0000-4000-8000-000000000004';

function createSession(id: string, extra: Partial<SerializedChatData> = {}, content: SerializableChatResponseContentData[] = []): SerializedChatData {
    return {
        version: CHAT_DATA_VERSION,
        title: `Session ${id}`,
        saveDate: 1,
        model: {
            sessionId: id,
            location: ChatAgentLocation.Panel,
            hierarchy: { rootBranchId: 'branch', branches: {} },
            requests: [{ id: `request-${id.substring(0, 3)}`, text: 'hi' }],
            responses: [{ id: `response-${id.substring(0, 3)}`, requestId: `request-${id.substring(0, 3)}`, isComplete: true, isError: false, content }]
        },
        ...extra
    };
}

function createArchive(): ChatSessionArchive {
    return {
        manifest: {
            formatVersion: 1,
            chatDataVersion: CHAT_DATA_VERSION,
            exportDate: '2026-12-02T12:00:00.000Z',
            application: { name: 'Theia Browser Example', displayName: undefined, version: '1.77.0' },
            rootSessionId: A,
            sessions: [
                { id: A, file: `sessions/${A}.json` },
                { id: B, file: `sessions/${B}.json` }
            ]
        },
        sessions: [
            createSession(A),
            createSession(B, { parentSessionId: A, rootSessionId: A })
        ],
        modelLogs: []
    };
}

function createIdFactory(): () => string {
    let counter = 0;
    return () => `new-${++counter}`;
}

describe('ChatSessionArchive.fileName', () => {
    const date = new Date(2026, 11, 2, 14, 15, 30);

    it('builds the full name', () => expect(ChatSessionArchive.fileName(
        { title: 'Fix login redirect!', sessionId: '3f9a1c2e-1111-2222-3333-444455556666', date }))
        .to.equal('chat-fix-login-redirect-3f9a1c2e-20261202-141530.zip'));
    it('drops a missing title', () => expect(ChatSessionArchive.fileName(
        { sessionId: '3f9a1c2e-1111', date })).to.equal('chat-3f9a1c2e-20261202-141530.zip'));
    it('keeps Unicode letters', () => expect(ChatSessionArchive.fileName(
        { title: 'תיקון באג', sessionId: '3f9a1c2e-1111', date })).to.equal('chat-תיקון-באג-3f9a1c2e-20261202-141530.zip'));
    it('drops a title with no letters or digits', () => expect(ChatSessionArchive.fileName(
        { title: '🚀 / : *', sessionId: '3f9a1c2e-1111', date })).to.equal('chat-3f9a1c2e-20261202-141530.zip'));
    it('limits the slug to 40 characters without a trailing dash', () => {
        const name = ChatSessionArchive.fileName({ title: 'a'.repeat(39) + ' bcd', sessionId: '3f9a1c2e-1111', date });
        expect(name).to.equal(`chat-${'a'.repeat(39)}-3f9a1c2e-20261202-141530.zip`);
    });
    it('counts the slug length in code points and does not split a surrogate pair', () => {
        // Emoji are not letters and are dropped from the slug; U+20000 is a CJK letter outside the Basic Multilingual Plane.
        const letter = '\u{20000}';
        const name = ChatSessionArchive.fileName({ title: letter.repeat(41), sessionId: '3f9a1c2e-1111', date });
        expect(name).to.equal(`chat-${letter.repeat(40)}-3f9a1c2e-20261202-141530.zip`);
        expect(name).to.not.match(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    });
});

describe('ChatSessionArchive.validate', () => {
    function expectReason(mutate: (archive: ChatSessionArchive) => void, reason: ChatSessionArchiveErrorReason): ChatSessionArchiveError {
        const archive = createArchive();
        mutate(archive);
        try {
            ChatSessionArchive.validate(archive);
        } catch (error) {
            expect(error).to.be.instanceOf(ChatSessionArchiveError);
            expect((error as ChatSessionArchiveError).reason).to.equal(reason);
            return error as ChatSessionArchiveError;
        }
        throw new Error('Expected validate to throw');
    }

    it('accepts a valid archive', () => {
        expect(() => ChatSessionArchive.validate(createArchive())).to.not.throw();
    });
    it('ignores manifest fields it does not know', () => {
        const archive = createArchive();
        Object.assign(archive.manifest, { extensions: [{ name: '@theia/ai-chat', version: '1.77.0' }] });
        expect(() => ChatSessionArchive.validate(archive)).to.not.throw();
    });
    it('rejects an unsupported format version', () => {
        expectReason(a => { a.manifest.formatVersion = 2; }, 'unsupportedFormat');
    });
    it('rejects a newer manifest data version and reports the versions', () => {
        const error = expectReason(a => { a.manifest.chatDataVersion = CHAT_DATA_VERSION + 1; }, 'newerDataVersion');
        expect(error.versions).to.deep.equal({ archive: CHAT_DATA_VERSION + 1, supported: CHAT_DATA_VERSION });
    });
    it('rejects a session with a newer data version', () => {
        expectReason(a => { a.sessions[1].version = CHAT_DATA_VERSION + 1; }, 'newerDataVersion');
    });
    it('rejects a manifest entry without a session', () => {
        expectReason(a => { a.sessions.pop(); }, 'invalidContent');
    });
    it('rejects a session without a manifest entry', () => {
        expectReason(a => { a.manifest.sessions.pop(); }, 'invalidContent');
    });
    it('rejects a manifest entry whose ID differs from the session ID', () => {
        expectReason(a => { a.manifest.sessions[1].id = OUT; }, 'invalidContent');
    });
    it('rejects duplicate IDs', () => {
        expectReason(a => { a.manifest.sessions[1].id = A; }, 'invalidContent');
    });
    it('rejects a root that is not in the archive', () => {
        expectReason(a => { a.manifest.rootSessionId = OUT; }, 'invalidContent');
    });
    it('rejects a session without requests', () => {
        expectReason(a => { (a.sessions[0].model as { requests?: unknown }).requests = undefined; }, 'invalidContent');
    });
    it('rejects session IDs that are too short or contain unsafe characters', () => {
        expectReason(a => {
            a.manifest.rootSessionId = 'e';
            a.manifest.sessions = [{ id: 'e', file: 'sessions/e.json' }];
            a.sessions = [createSession('e')];
        }, 'invalidContent');
        expectReason(a => {
            const unsafe = 'aaaaaaaa.*bbbbbbbbbbbb';
            a.manifest.rootSessionId = unsafe;
            a.manifest.sessions = [{ id: unsafe, file: 'x' }];
            a.sessions = [createSession(unsafe)];
        }, 'invalidContent');
    });
    it('checks the ID of a manifest entry on its own', () => {
        const error = expectReason(a => { a.manifest.sessions.push({ id: 'short', file: 'sessions/short.json' }); }, 'invalidContent');
        expect(error.message).to.equal('A session ID in the manifest is invalid.');
    });
    it('checks the ID in the session data on its own', () => {
        const error = expectReason(a => { a.sessions[1].model.sessionId = 'bbbbbbbb.*bbbbbbbbbb'; }, 'invalidContent');
        expect(error.message).to.equal('A session ID in the session data is invalid.');
    });

    type Mutation = [string, (archive: ChatSessionArchive) => void];
    const set = (target: object, key: string, value: unknown): void => {
        (target as Record<string, unknown>)[key] = value;
    };
    const rejectedShapes: Mutation[] = [
        ['a missing export date', a => set(a.manifest, 'exportDate', undefined)],
        ['an export date that is not a string', a => set(a.manifest, 'exportDate', 1764676800000)],
        ['an export date that cannot be parsed', a => set(a.manifest, 'exportDate', 'yesterday')],
        ['application information that is not a record', a => set(a.manifest, 'application', 'Theia')],
        ['application information that is an array', a => set(a.manifest, 'application', [])],
        ['an application name that is not a string', a => set(a.manifest.application!, 'name', 1)],
        ['an application display name that is not a string', a => set(a.manifest.application!, 'displayName', { text: 'x' })],
        ['an application version that is not a string', a => set(a.manifest.application!, 'version', 1.77)],
        ['a backend platform that is not a string', a => set(a.manifest, 'backendPlatform', 1)],
        ['a manifest entry title that is not a string', a => set(a.manifest.sessions[0], 'title', { text: 'x' })],
        ['a session title that is not a string', a => set(a.sessions[0], 'title', ['x'])],
        ['a pinned agent ID that is not a string', a => set(a.sessions[0], 'pinnedAgentId', 5)],
        ['a missing save date', a => set(a.sessions[0], 'saveDate', undefined)],
        ['a save date that is not finite', a => set(a.sessions[0], 'saveDate', Infinity)],
        ['a save date that is a string', a => set(a.sessions[0], 'saveDate', '1')],
        ['a request that is not a record', a => set(a.sessions[0].model, 'requests', ['hi'])],
        ['a response that is not a record', a => set(a.sessions[0].model, 'responses', [undefined])],
        ['a change set that is not a record', a => set(a.sessions[0].model.requests[0], 'changeSet', 'changes')],
        ['a change set without elements', a => set(a.sessions[0].model.requests[0], 'changeSet', { title: 'changes' })],
        ['a change set element that is not a record', a => set(a.sessions[0].model.requests[0], 'changeSet', { title: 'changes', elements: ['file:///a'] })],
        ['response content that is missing', a => set(a.sessions[0].model.responses[0], 'content', undefined)],
        ['response content that is not an array', a => set(a.sessions[0].model.responses[0], 'content', { kind: 'text' })],
        ['response content that holds a value that is not a record', a => set(a.sessions[0].model.responses[0], 'content', [1])]
    ];
    for (const [description, mutate] of rejectedShapes) {
        it(`rejects ${description}`, () => {
            expectReason(mutate, 'invalidContent');
        });
    }

    it('accepts an archive without application information and backend platform, and prepares it without error', () => {
        const archive = createArchive();
        set(archive.manifest, 'application', undefined);
        delete archive.manifest.backendPlatform;
        expect(() => ChatSessionArchive.validate(archive)).to.not.throw();
        const [root] = ChatSessionArchive.prepareForImport(archive, { createId: createIdFactory(), now: 1 });
        expect(root.importedFrom).to.deep.equal({ applicationName: undefined, applicationVersion: undefined, exportDate: archive.manifest.exportDate, originalSessionId: A });
    });

    it('accepts a session without title and pinned agent and a request with a change set', () => {
        const archive = createArchive();
        delete archive.sessions[0].title;
        archive.sessions[0].model.requests[0].changeSet = { title: 'changes', elements: [{ uri: 'file:///a' }] };
        expect(() => ChatSessionArchive.validate(archive)).to.not.throw();
    });
});

describe('ChatSessionArchive.prepareForImport', () => {
    it('assigns new IDs, links the sessions, records the import and does not mutate the input', () => {
        const archive = createArchive();
        const [root, child] = ChatSessionArchive.prepareForImport(archive, { createId: createIdFactory(), now: 1000 });
        expect(root.model.sessionId).to.equal('new-1');
        expect(root.rootSessionId).to.be.undefined;
        expect(root.parentSessionId).to.be.undefined;
        expect(child.model.sessionId).to.equal('new-2');
        expect(child.parentSessionId).to.equal('new-1');
        expect(child.rootSessionId).to.equal('new-1');
        expect(root.saveDate).to.equal(1000);
        expect(root.importedFrom).to.deep.equal({
            applicationName: 'Theia Browser Example',
            applicationVersion: '1.77.0',
            exportDate: archive.manifest.exportDate,
            originalSessionId: A
        });
        expect(archive.sessions[0].model.sessionId).to.equal(A);
        expect(archive.sessions[1].parentSessionId).to.equal(A);
        expect(archive.sessions[0].importedFrom).to.be.undefined;
    });

    it('drops links that point outside the archive from the root', () => {
        const archive = createArchive();
        archive.sessions[0].parentSessionId = OUT;
        archive.sessions[0].rootSessionId = OUT2;
        archive.sessions[1].rootSessionId = OUT2;
        const [root, child] = ChatSessionArchive.prepareForImport(archive, { createId: createIdFactory(), now: 1000 });
        expect(root.parentSessionId).to.be.undefined;
        expect(root.rootSessionId).to.be.undefined;
        expect(child.rootSessionId).to.equal('new-1');
        expect(child.parentSessionId).to.equal('new-1');
    });

    it('uses the display name of the application when present and falls back to the name otherwise', () => {
        const archive = createArchive();
        archive.manifest.application!.displayName = 'Display';
        expect(ChatSessionArchive.prepareForImport(archive, { createId: createIdFactory(), now: 1 })[0].importedFrom?.applicationName).to.equal('Display');
        archive.manifest.application!.displayName = undefined;
        expect(ChatSessionArchive.prepareForImport(archive, { createId: createIdFactory(), now: 1 })[0].importedFrom?.applicationName).to.equal('Theia Browser Example');
    });

    it('replaces session IDs that occur inside response content', () => {
        const archive = createArchive();
        archive.sessions[0] = createSession(A, {}, [{ kind: 'toolCall', data: { result: `delegated to ${B}` } }]);
        const [root] = ChatSessionArchive.prepareForImport(archive, { createId: createIdFactory(), now: 1 });
        expect(root.model.responses[0].content[0].data).to.deep.equal({ result: 'delegated to new-2' });
    });

    it('keeps request and response IDs', () => {
        const [root] = ChatSessionArchive.prepareForImport(createArchive(), { createId: createIdFactory(), now: 1 });
        expect(root.model.requests[0].id).to.equal('request-aaa');
        expect(root.model.responses[0].id).to.equal('response-aaa');
    });

    it('marks every change set element read-only', () => {
        const archive = createArchive();
        archive.sessions[0].model.requests[0].changeSet = {
            title: 'changes',
            elements: [
                { uri: 'file:///a', state: 'pending' },
                { uri: 'file:///b', state: 'applied' },
                { uri: 'file:///c', state: 'stale' },
                { uri: 'file:///d' }
            ]
        };
        const [root] = ChatSessionArchive.prepareForImport(archive, { createId: createIdFactory(), now: 1 });
        const elements = root.model.requests[0].changeSet!.elements;
        expect(elements).to.have.length(4);
        expect(elements.every(element => element.readOnly === true)).to.be.true;
    });

    it('disables command content at top level and nested, and leaves other content alone', () => {
        const archive = createArchive();
        const text: SerializableChatResponseContentData = { kind: 'text', data: { content: 'hello' } };
        archive.sessions[0] = createSession(A, {}, [
            { kind: 'command', data: { commandId: 'y' } },
            { kind: 'horizontal', data: { content: [{ kind: 'command', data: { commandId: 'x' } }] } },
            text
        ]);
        const [root] = ChatSessionArchive.prepareForImport(archive, { createId: createIdFactory(), now: 1 });
        const content = root.model.responses[0].content;
        expect((content[0].data as { disabled?: boolean }).disabled).to.be.true;
        const nested = (content[1].data as { content: Array<{ data: { disabled?: boolean } }> }).content[0];
        expect(nested.data.disabled).to.be.true;
        expect(content[2]).to.deep.equal(text);
    });

    it('does not throw when change sets or response content are absent', () => {
        const archive = createArchive();
        delete (archive.sessions[0].model.responses[0] as { content?: unknown }).content;
        expect(() => ChatSessionArchive.prepareForImport(archive, { createId: createIdFactory(), now: 1 })).to.not.throw();
    });
});

describe('ChatSessionArchive.serializeModelLog', () => {
    it('tolerates functions, cancellation tokens and cyclic references', () => {
        const shared = { role: 'user', text: 'hi' };
        const cyclic: Record<string, unknown> = { name: 'c' };
        cyclic.self = cyclic;
        const log = {
            id: 'A', exchanges: [{
                id: 'e', metadata: {}, requests: [{
                    id: 'r', languageModel: 'm', metadata: {},
                    request: {
                        messages: [shared, shared], tools: [{ name: 't', handler: () => 1 }],
                        cancellationToken: { isCancellationRequested: false }, cyclic
                    },
                    response: { parts: [{ content: 'ok' }] }
                }]
            }]
        } as unknown as LanguageModelSession;
        const parsed = JSON.parse(ChatSessionArchive.serializeModelLog(log));
        const request = parsed.exchanges[0].requests[0].request;
        expect(request.messages).to.deep.equal([shared, shared]);
        expect(request.tools[0]).to.deep.equal({ name: 't' });
        expect(request).to.not.have.property('cancellationToken');
        expect(request.cyclic).to.deep.equal({ name: 'c' });
    });

    it('keeps the name, message and stack of an error', () => {
        const error = new TypeError('broken');
        const log = { id: 'A', exchanges: [], error } as unknown as LanguageModelSession;
        expect(JSON.parse(ChatSessionArchive.serializeModelLog(log)).error).to.deep.equal({ name: 'TypeError', message: 'broken', stack: error.stack });
    });

    describe('streamed responses', () => {
        const serializedParts = (parts: unknown[]): unknown[] => {
            const log = {
                id: 'A', exchanges: [{ id: 'e', metadata: {}, requests: [{ id: 'r', languageModel: 'm', metadata: {}, request: { messages: [] }, response: { parts } }] }]
            } as unknown as LanguageModelSession;
            return JSON.parse(ChatSessionArchive.serializeModelLog(log)).exchanges[0].requests[0].response.parts;
        };

        it('joins consecutive text chunks into one part', () => {
            expect(serializedParts([{ content: '' }, { content: 'Hi! I' }, { content: "'m " }, { content: 'ready.' }]))
                .to.deep.equal([{ content: "Hi! I'm ready." }]);
        });

        it('joins consecutive thinking chunks with their signature', () => {
            expect(serializedParts([{ thought: 'Let me ', signature: '' }, { thought: 'think.', signature: '' }, { thought: '', signature: 'sig' }]))
                .to.deep.equal([{ thought: 'Let me think.', signature: 'sig' }]);
        });

        it('keeps other parts and the order of the parts', () => {
            const toolCall = { tool_calls: [{ id: 't1', function: { name: 'read', arguments: '{}' } }] };
            const usage = { input_tokens: 1, output_tokens: 2 };
            expect(serializedParts([{ thought: 'a', signature: 's' }, { content: 'b' }, { content: 'c' }, toolCall, toolCall, { content: 'd' }, { content: 'e' }, usage]))
                .to.deep.equal([{ thought: 'a', signature: 's' }, { content: 'bc' }, toolCall, toolCall, { content: 'de' }, usage]);
        });

        it('does not join a text part that carries further data', () => {
            const parts = [{ content: 'a' }, { content: 'b', extra: true }, { content: 'c' }];
            expect(serializedParts(parts)).to.deep.equal(parts);
        });

        it('leaves the recorded log untouched', () => {
            const parts = [{ content: 'a' }, { content: 'b' }];
            serializedParts(parts);
            expect(parts).to.deep.equal([{ content: 'a' }, { content: 'b' }]);
        });

        it('leaves a response that was not streamed as it is', () => {
            const log = {
                id: 'A', exchanges: [{ id: 'e', metadata: {}, requests: [{ id: 'r', languageModel: 'm', metadata: {}, request: { messages: [] }, response: { text: 'whole' } }] }]
            } as unknown as LanguageModelSession;
            expect(JSON.parse(ChatSessionArchive.serializeModelLog(log)).exchanges[0].requests[0].response).to.deep.equal({ text: 'whole' });
        });
    });

    it('converts bigint values to strings', () => {
        const log = { id: 'A', exchanges: [], big: BigInt(5) } as unknown as LanguageModelSession;
        expect(JSON.parse(ChatSessionArchive.serializeModelLog(log)).big).to.equal('5');
    });
});
