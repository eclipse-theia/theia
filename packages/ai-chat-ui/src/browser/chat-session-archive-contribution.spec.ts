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

import 'reflect-metadata';

import { expect } from 'chai';
import markdownit from '@theia/core/shared/markdown-it';
import { ChatSessionArchive, ChatSessionArchiveError, ChatSessionMetadata } from '@theia/ai-chat';
import { ChatSessionArchiveFile, ChatSessionEarlierImport, ChatSessionLimitCheck } from '@theia/ai-chat/lib/browser/chat-session-archive-service';
import { Command, CommandHandler, CommandRegistry } from '@theia/core';
import { TabBarToolbarRegistry } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { ChatSessionArchiveContribution } from './chat-session-archive-contribution.js';
import { ChatCommands } from './chat-view-commands.js';

disableJSDOM();

type ExportOptions = { includeModelLog: boolean } | undefined;

class TestContribution extends ChatSessionArchiveContribution {
    answer: ExportOptions = { includeModelLog: false };
    askedWith: boolean[] = [];
    importConfirmed = true;
    evictionConfirmed = true;
    confirmImportCalls: ChatSessionArchive[] = [];
    confirmedWithEarlierImports: ChatSessionEarlierImport[][] = [];
    confirmEvictionCalls: Array<[number, number]> = [];

    protected override async confirmImport(archive: ChatSessionArchive, earlierImports: ChatSessionEarlierImport[] = []): Promise<boolean> {
        this.confirmImportCalls.push(archive);
        this.confirmedWithEarlierImports.push(earlierImports);
        return this.importConfirmed;
    }

    protected override async confirmEviction(count: number, limit: number): Promise<boolean> {
        this.confirmEvictionCalls.push([count, limit]);
        return this.evictionConfirmed;
    }

    protected override async askExportOptions(showModelLogOption: boolean): Promise<ExportOptions> {
        this.askedWith.push(showModelLogOption);
        return this.answer;
    }

    confirmationMessageFor(archive: ChatSessionArchive, earlierImports?: ChatSessionEarlierImport[]): string[] {
        return this.importConfirmationMessage(archive, earlierImports);
    }

    dialogMessageFor(paragraphs: string[]): HTMLElement {
        return this.createDialogMessage(paragraphs);
    }
}

/** Renders a message the way notifications render it. */
function renderNotification(message: string): string {
    return markdownit({ html: false }).renderInline(message);
}

describe('ChatSessionArchiveContribution', () => {
    const file: ChatSessionArchiveFile = { fileName: 'f.zip', content: new Uint8Array([1]) };
    let exportCalls: Array<[string, { includeModelLog: boolean }]>;
    let saveCalls: Array<[string, Uint8Array]>;
    let errors: string[];
    let hasModelLog: boolean;
    let exportError: Error | undefined;
    let contribution: TestContribution;
    let infos: string[];
    let picked: Uint8Array | undefined;
    let readResult: ChatSessionArchive | Error;
    let readCalls: Uint8Array[];
    let limitCheck: ChatSessionLimitCheck;
    let importError: Error | undefined;
    let importCalls: ChatSessionArchive[];
    let activations: Array<[string, unknown]>;
    let activeSessionEmpty: boolean;
    let earlierImports: ChatSessionEarlierImport[];
    const archiveValue = {
        manifest: { exportDate: '2026-12-02T12:00:00.000Z', rootSessionId: 'root', sessions: [{ id: 'root', title: 'Root' }] },
        sessions: [{}],
        modelLogs: {}
    } as unknown as ChatSessionArchive;

    beforeEach(() => {
        exportCalls = [];
        saveCalls = [];
        errors = [];
        hasModelLog = false;
        exportError = undefined;
        infos = [];
        picked = new Uint8Array([9]);
        readResult = archiveValue;
        readCalls = [];
        limitCheck = { kind: 'ok' };
        importError = undefined;
        importCalls = [];
        activations = [];
        const archive = {
            readArchive: (content: Uint8Array) => {
                readCalls.push(content);
                if (readResult instanceof Error) {
                    throw readResult;
                }
                return readResult;
            },
            checkSessionLimit: async () => limitCheck,
            findEarlierImports: async () => earlierImports,
            importArchive: async (value: ChatSessionArchive) => {
                importCalls.push(value);
                if (importError) {
                    throw importError;
                }
                return { id: 'new-root', title: 'Root' };
            },
            hasModelLog: async () => hasModelLog,
            exportSession: async (sessionId: string, options: { includeModelLog: boolean }) => {
                exportCalls.push([sessionId, options]);
                if (exportError) {
                    throw exportError;
                }
                return file;
            }
        };
        const fileAccess = {
            save: async (fileName: string, content: Uint8Array) => {
                saveCalls.push([fileName, content]);
                return true;
            },
            pick: async () => picked
        };
        activeSessionEmpty = false;
        earlierImports = [];
        const activeSession = { id: 'active', model: { isEmpty: () => activeSessionEmpty } };
        const chatService = {
            getActiveSession: () => activeSession,
            getSession: (id: string) => id === 'active' ? activeSession : undefined,
            setActiveSession: (id: string, options: unknown) => { activations.push([id, options]); }
        };
        const messageService = {
            error: async (message: string) => { errors.push(message); return undefined; },
            info: async (message: string) => { infos.push(message); return undefined; }
        };
        contribution = new TestContribution();
        Object.assign(contribution, { archiveService: archive, fileAccess, chatService, messageService, activationService: { isActive: true, canRun: true } });
    });

    describe('chat view toolbar', () => {
        /** A toolbar passes the chat view, which names the session it shows. */
        const widget = { id: 'chat-view-widget', sessionId: 'active' };
        let handlers: Map<string, CommandHandler>;

        beforeEach(() => {
            handlers = new Map();
            contribution.registerCommands({
                registerCommand: (command: Command, handler: CommandHandler) => { handlers.set(command.id, handler); }
            } as unknown as CommandRegistry);
        });

        it('offers export before import in the menu of the chat view', () => {
            const items: Array<{ command?: string, group?: string, order?: string }> = [];
            contribution.registerToolbarItems({ registerItem: (item: { command?: string }) => { items.push(item); } } as unknown as TabBarToolbarRegistry);
            items.sort((left, right) => (left.order ?? '').localeCompare(right.order ?? ''));
            expect(items.map(item => item.command)).to.deep.equal([ChatCommands.AI_CHAT_EXPORT_SESSION.id, ChatCommands.AI_CHAT_IMPORT_SESSION.id]);
            expect(new Set(items.map(item => item.group)).size).to.equal(1);
        });

        it('exports the session of the chat view that the toolbar passes', async () => {
            await handlers.get(ChatCommands.AI_CHAT_EXPORT_SESSION.id)!.execute(widget);
            expect(exportCalls).to.deep.equal([['active', { includeModelLog: false }]]);
        });

        it('disables export while the session of the chat view is empty', () => {
            const handler = handlers.get(ChatCommands.AI_CHAT_EXPORT_SESSION.id)!;
            expect(handler.isEnabled!(widget)).to.be.true;
            expect(handler.isEnabled!()).to.be.true;
            activeSessionEmpty = true;
            expect(handler.isEnabled!(widget)).to.be.false;
            expect(handler.isEnabled!()).to.be.false;
            expect(handler.isEnabled!('active')).to.be.false;
        });

        it('enables export for a stored session that is not loaded', () => {
            const handler = handlers.get(ChatCommands.AI_CHAT_EXPORT_SESSION.id)!;
            activeSessionEmpty = true;
            expect(handler.isEnabled!('stored-session')).to.be.true;
            expect(handler.isEnabled!({ sessionId: 'stored-session' })).to.be.true;
        });
    });

    it('exports the active session when no argument is given', async () => {
        await contribution.exportSession();
        expect(exportCalls).to.deep.equal([['active', { includeModelLog: false }]]);
        expect(saveCalls).to.deep.equal([['f.zip', file.content]]);
    });

    it('accepts a session ID and session metadata', async () => {
        await contribution.exportSession('x');
        await contribution.exportSession({ sessionId: 'x' } as ChatSessionMetadata);
        expect(exportCalls.map(call => call[0])).to.deep.equal(['x', 'x']);
    });

    it('offers the model log option only when a log exists', async () => {
        await contribution.exportSession();
        hasModelLog = true;
        await contribution.exportSession();
        expect(contribution.askedWith).to.deep.equal([false, true]);
    });

    it('passes the chosen model log option on', async () => {
        contribution.answer = { includeModelLog: true };
        await contribution.exportSession();
        expect(exportCalls).to.deep.equal([['active', { includeModelLog: true }]]);
    });

    it('does nothing when the dialog is cancelled', async () => {
        contribution.answer = undefined;
        await contribution.exportSession();
        expect(exportCalls).to.be.empty;
        expect(saveCalls).to.be.empty;
    });

    it('reports an export failure', async () => {
        exportError = new Error('boom');
        await contribution.exportSession();
        expect(errors).to.have.length(1);
        expect(errors[0]).to.contain('boom');
        expect(saveCalls).to.be.empty;
    });

    describe('importSession', () => {
        it('imports, activates the root session and reports success', async () => {
            await contribution.importSession();
            expect(importCalls).to.have.length(1);
            expect(activations).to.deep.equal([['new-root', { focus: true }]]);
            expect(infos).to.have.length(1);
            expect(errors).to.be.empty;
        });

        it('does nothing when no file is picked', async () => {
            picked = undefined;
            await contribution.importSession();
            expect(readCalls).to.be.empty;
            expect(importCalls).to.be.empty;
        });

        it('reports a file that is not an archive and imports nothing', async () => {
            readResult = new ChatSessionArchiveError('notAnArchive', 'nope');
            await contribution.importSession();
            expect(errors).to.have.length(1);
            expect(contribution.confirmImportCalls).to.be.empty;
            expect(importCalls).to.be.empty;
        });

        it('names both versions when the archive is newer', async () => {
            readResult = new ChatSessionArchiveError('newerDataVersion', 'newer', { archive: 2, supported: 1 });
            await contribution.importSession();
            expect(errors).to.have.length(1);
            expect(errors[0]).to.contain('2').and.to.contain('1');
            expect(importCalls).to.be.empty;
        });

        it('imports nothing when the confirmation is declined', async () => {
            contribution.importConfirmed = false;
            await contribution.importSession();
            expect(importCalls).to.be.empty;
            expect(activations).to.be.empty;
        });

        it('names the root entry of the manifest, not the first one, in the success message', async () => {
            const manifest = { ...archiveValue.manifest, rootSessionId: 'b', sessions: [{ id: 'a', title: 'Delegated chat title' }, { id: 'b', title: 'Root chat title' }] };
            readResult = { ...archiveValue, manifest } as ChatSessionArchive;
            await contribution.importSession();
            expect(importCalls).to.have.length(1);
            expect(infos).to.have.length(1);
            expect(infos[0]).to.contain('Root chat title');
            expect(infos[0]).to.not.contain('Delegated chat title');
        });

        it('refuses an archive larger than the session limit', async () => {
            limitCheck = { kind: 'exceedsLimit', limit: 1 };
            await contribution.importSession();
            expect(errors).to.have.length(1);
            expect(errors[0]).to.contain('ai-features.chat.persistedSessionLimit');
            expect(importCalls).to.be.empty;
        });

        it('asks before evicting stored chats', async () => {
            limitCheck = { kind: 'evicts', count: 2, limit: 25 };
            contribution.evictionConfirmed = false;
            await contribution.importSession();
            expect(contribution.confirmEvictionCalls).to.deep.equal([[2, 25]]);
            expect(importCalls).to.be.empty;
            contribution.evictionConfirmed = true;
            await contribution.importSession();
            expect(importCalls).to.have.length(1);
        });

        it('mentions that the chat is not persisted when persistence is off', async () => {
            limitCheck = { kind: 'notPersisted' };
            await contribution.importSession();
            expect(importCalls).to.have.length(1);
            expect(infos).to.have.length(1);
            expect(infos[0]).to.contain('Chat persistence is turned off');
        });

        it('reports a failed import', async () => {
            importError = new Error('disk full');
            await contribution.importSession();
            expect(errors).to.have.length(1);
            expect(errors[0]).to.contain('disk full');
            expect(activations).to.be.empty;
        });

        const withManifest = (manifest: object): ChatSessionArchive => ({ ...archiveValue, manifest: { ...archiveValue.manifest, ...manifest } } as ChatSessionArchive);

        it('does not let the root title, application name or version of the archive render as links in the success message', async () => {
            readResult = withManifest({
                sessions: [{ id: 'root', title: '[x](command:foo)' }],
                application: { displayName: '<command:bar>', version: '[v](command:baz)' }
            });
            await contribution.importSession();
            expect(infos).to.have.length(1);
            expect(infos[0]).to.not.contain('[x](command:foo)');
            expect(renderNotification(infos[0])).to.not.contain('<a');
            expect(renderNotification(infos[0])).to.contain('[x](command:foo)').and.to.contain('&lt;command:bar&gt;');
        });

        it('does not let the text of an error render as a link', async () => {
            importError = new Error('see [details](command:foo) or <command:bar>');
            await contribution.importSession();
            expect(errors).to.have.length(1);
            expect(renderNotification(errors[0])).to.not.contain('<a');
            expect(renderNotification(errors[0])).to.contain('see [details](command:foo)');
        });

        it('names the application when only its name is known', async () => {
            readResult = withManifest({ application: { displayName: 'Theia Browser Example' } });
            await contribution.importSession();
            expect(infos[0]).to.equal('Imported the chat "Root" (exported from Theia Browser Example).');
        });

        it('names the application and its version when both are known', async () => {
            readResult = withManifest({ application: { name: '@theia/example', version: '1.77.0' } });
            await contribution.importSession();
            expect(renderNotification(infos[0])).to.equal('Imported the chat &quot;Root&quot; (exported from @theia/example 1.77.0).');
        });

        it('names no source when neither the application nor the version is known', async () => {
            await contribution.importSession();
            expect(infos[0]).to.equal('Imported the chat "Root".');
        });
    });

    describe('import confirmation message', () => {
        const withApplication = (application: object): ChatSessionArchive =>
            ({ ...archiveValue, manifest: { ...archiveValue.manifest, application } } as ChatSessionArchive);

        const trustNotice = 'Its content comes from this file. Only import chats from a source you trust.';

        it('asks in short paragraphs: the question, the source and the trust notice', () => {
            const message = contribution.confirmationMessageFor(withApplication({ name: 'Theia', version: '1.77.0' }));
            expect(message).to.have.length(3);
            expect(message[0]).to.equal('Import the chat "Root"?');
            expect(message[1]).to.match(/^Exported from Theia 1\.77\.0 on .+\.$/);
            expect(message[2]).to.equal(trustNotice);
        });

        it('names the application when only its name is known', () => {
            const message = contribution.confirmationMessageFor(withApplication({ displayName: 'Theia' }));
            expect(message[1]).to.match(/^Exported from Theia on .+\.$/);
        });

        it('names no source when nothing is known, and shows the title as plain text', () => {
            const manifest = { ...archiveValue.manifest, sessions: [{ id: 'root', title: '[x](command:foo)' }] };
            const message = contribution.confirmationMessageFor({ ...archiveValue, manifest } as ChatSessionArchive);
            expect(message[0]).to.equal('Import the chat "[x](command:foo)"?');
            expect(message[1]).to.match(/^Exported on .+\.$/);
        });

        it('does not mention earlier imports when there are none', () => {
            const message = contribution.confirmationMessageFor(withApplication({ name: 'Theia' }), []);
            expect(message).to.have.length(3);
            expect(message.join(' ')).to.not.contain('already imported');
        });

        it('warns before the trust notice when the chat was already imported, naming the copy', () => {
            const message = contribution.confirmationMessageFor(withApplication({ name: 'Theia' }), [{ sessionId: 'copy', title: 'My copy' }]);
            expect(message).to.have.length(4);
            expect(message[2]).to.equal('This chat was already imported as "My copy". Importing it again adds another copy.');
            expect(message[3]).to.equal(trustNotice);
        });

        it('names an untitled copy and counts several copies', () => {
            expect(contribution.confirmationMessageFor(archiveValue, [{ sessionId: 'copy' }])[2])
                .to.equal('This chat was already imported as "Untitled Chat". Importing it again adds another copy.');
            expect(contribution.confirmationMessageFor(archiveValue, [{ sessionId: 'a', title: 'A' }, { sessionId: 'b', title: 'B' }])[2])
                .to.equal('This chat was already imported 2 times. Importing it again adds another copy.');
        });

        it('passes the earlier imports of the archive to the confirmation', async () => {
            earlierImports = [{ sessionId: 'copy', title: 'My copy' }];
            await contribution.importSession();
            expect(contribution.confirmedWithEarlierImports).to.deep.equal([[{ sessionId: 'copy', title: 'My copy' }]]);
            expect(importCalls).to.have.length(1);
        });

        it('imports nothing when the user declines after the warning', async () => {
            earlierImports = [{ sessionId: 'copy', title: 'My copy' }];
            contribution.importConfirmed = false;
            await contribution.importSession();
            expect(importCalls).to.be.empty;
        });

        it('renders each paragraph as plain text', () => {
            const restore = enableJSDOM();
            try {
                const node = contribution.dialogMessageFor(['<b>bold</b>', '[x](command:foo)']);
                expect(Array.from(node.querySelectorAll('p')).map(paragraph => paragraph.textContent)).to.deep.equal(['<b>bold</b>', '[x](command:foo)']);
                expect(node.querySelectorAll('b, a')).to.have.length(0);
            } finally {
                restore();
            }
        });
    });

    it('does not let the text of an export failure render as a link', async () => {
        exportError = new Error('[boom](command:foo)');
        await contribution.exportSession();
        expect(errors).to.have.length(1);
        expect(renderNotification(errors[0])).to.not.contain('<a');
        expect(renderNotification(errors[0])).to.contain('[boom](command:foo)');
    });
});
