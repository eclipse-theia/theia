// *****************************************************************************
// Copyright (C) 2026 CodeSignal and others.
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
let disableJSDOM = enableJSDOM();

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as types from 'open-collaboration-protocol';
import { Emitter, ILogger, MessageService, URI } from '@theia/core';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { EditorWidget, Range } from '@theia/editor/lib/browser';
import { FileChange, FileChangeType } from '@theia/filesystem/lib/common/files';
import { MonacoEditorModel } from '@theia/monaco/lib/browser/monaco-editor-model';
import { MonacoTextModelService } from '@theia/monaco/lib/browser/monaco-text-model-service';
import { CollaborationFileSystemProvider, CollaborationURI } from './collaboration-file-system-provider.js';
import { CollaborationInstance, CollaborationInstanceOptions } from './collaboration-instance.js';
import { CollaborationUtils } from './collaboration-utils.js';
import { CollaborationWorkspaceService } from './collaboration-workspace-service.js';

disableJSDOM();

class FakeEditorWidget {
    readonly onDidDisposeEmitter = new Emitter<void>();
    readonly onDidDispose = this.onDidDisposeEmitter.event;
    readonly editor = {
        selection: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, direction: 'ltr' },
        onSelectionChanged: new Emitter<Range>().event,
        document: { offsetAt: () => 0 },
        deltaDecorations: () => []
    };

    constructor(readonly uri: URI) { }

    getResourceUri(): URI {
        return this.uri;
    }
}

type JoinRequestHandler = (origin: string, user: types.User) => Promise<types.JoinResponse | undefined>;
type JoinHandler = (origin: string, peer: types.Peer) => Promise<void>;
type FsChangeHandler = (origin: string, event: types.FileChangeEvent) => Promise<void>;

class FakeEditorModel {
    readonly onDidChangeContentEmitter = new Emitter<unknown>();
    readonly onDidChangeContent = this.onDidChangeContentEmitter.event;
    readonly onDidSaveModelEmitter = new Emitter<unknown>();
    readonly onDidSaveModel = this.onDidSaveModelEmitter.event;
    readonly onDisposeEmitter = new Emitter<void>();
    readonly onDispose = this.onDisposeEmitter.event;
    readonly textEditorModel = {
        getValue: () => this.content
    };
    dirty = false;
    revertCalls = 0;

    constructor(readonly uri: string, public content = '') { }

    getText(): string {
        return this.content;
    }

    async revert(): Promise<void> {
        this.revertCalls++;
        this.dirty = false;
    }
}

class TestCollaborationInstance extends CollaborationInstance {
    protected override options = { role: 'host' } as CollaborationInstanceOptions;
    protected override readonly utils = {
        getProtocolPath: (uri?: URI) => uri?.path.base,
        getResourceUri: (path: string) => this.isHost
            ? new URI(`file:///${path}`)
            : new URI(`${CollaborationURI.scheme}:///${path}`)
    } as CollaborationUtils;
    protected override readonly workspaceService = {
        roots: Promise.resolve([{ name: 'project' }]),
        workspace: undefined
    } as unknown as CollaborationWorkspaceService;
    protected override readonly messageService = {
        info: async (message: string) => {
            this.prompts.push(message);
            return this.answer;
        }
    } as unknown as MessageService;
    protected override readonly logger = {
        error: (err: unknown) => this.loggedErrors.push(err)
    } as unknown as ILogger;
    protected readonly models: MonacoEditorModel[] = [];
    protected override readonly monacoModelService = {
        models: this.models
    } as unknown as MonacoTextModelService;

    readonly prompts: string[] = [];
    readonly loggedErrors: unknown[] = [];
    answer: string | undefined;

    protected override getOpenEditors(): EditorWidget[] {
        return [];
    }

    readonly peerAwarenesses: awarenessProtocol.Awareness[] = [];

    open(widget: FakeEditorWidget): void {
        this.registerPresenceUpdate(widget as unknown as EditorWidget);
        this.activate(widget);
    }

    /** What the shell's active widget listener does for any editor, shared or not. */
    activate(widget: FakeEditorWidget): void {
        this.updateEditorPresence(widget as unknown as EditorWidget);
    }

    share(path: string): void {
        this.setSharedSelection({ path });
    }

    /**
     * The path of this instance's shared selection, as a peer receiving its awareness updates sees it.
     */
    peerView(): () => string | undefined {
        const peer = new awarenessProtocol.Awareness(new Y.Doc());
        this.peerAwarenesses.push(peer);
        const sync = (clients: number[]) => awarenessProtocol.applyAwarenessUpdate(peer, awarenessProtocol.encodeAwarenessUpdate(this.yjsAwareness, clients), 'test');
        sync([this.yjs.clientID]);
        this.yjsAwareness.on('update', ({ added, updated, removed }: Record<string, number[]>) => sync([...added, ...updated, ...removed]));
        return () => peer.getStates().get(this.yjs.clientID)?.selection?.path;
    }

    protected override addPeer(peer: types.Peer): void {
        this.peers.set(peer.id, { peer, dispose: () => { } });
    }

    resolveIdentity(peer: types.Peer): void {
        this.identity.resolve(peer);
    }

    /** Registers the protocol events on a connection that records the join handlers and the data sent to joining guests. */
    registerJoinHandlers(): { joinRequest: JoinRequestHandler, join: JoinHandler, initData: types.InitData[] } {
        const handlers: { joinRequest?: JoinRequestHandler, join?: JoinHandler } = {};
        const initData: types.InitData[] = [];
        const ignore = () => { };
        const connection = {
            peer: {
                onJoinRequest: (handler: JoinRequestHandler) => handlers.joinRequest = handler,
                onInfo: ignore,
                onInit: ignore,
                init: async (_target: string, data: types.InitData) => { initData.push(data); }
            },
            room: { onJoin: (handler: JoinHandler) => handlers.join = handler, onLeave: ignore, onClose: ignore, onPermissions: ignore }
        } as unknown as types.ProtocolBroadcastConnection;
        this.registerProtocolEvents(connection);
        if (!handlers.joinRequest || !handlers.join) {
            throw new Error('the join handlers were not registered');
        }
        return { joinRequest: handlers.joinRequest, join: handlers.join, initData };
    }

    registerHostSaveTest(): { fsChanges: types.FileChangeEvent[], registerModel: (model: FakeEditorModel) => void } {
        const fsChanges: types.FileChangeEvent[] = [];
        this.options = {
            role: 'host',
            connection: {
                fs: {
                    change: (event: types.FileChangeEvent) => fsChanges.push(event)
                }
            } as unknown as types.ProtocolBroadcastConnection
        };
        return {
            fsChanges,
            registerModel: model => this.registerModelUpdate(model as unknown as MonacoEditorModel)
        };
    }

    registerGuestSyncTest(readFile: (path: string) => Promise<string>): {
        onChange: FsChangeHandler,
        readCalls: string[],
        triggeredChanges: FileChange[][],
        addModel: (model: FakeEditorModel) => void
    } {
        const ignore = () => { };
        let onChangeHandler: FsChangeHandler | undefined;
        const readCalls: string[] = [];
        const triggeredChanges: FileChange[][] = [];
        this.addPeer({ id: 'host', name: 'Host', host: true } as types.Peer);
        this.fileSystem = {
            triggerEvent: (changes: FileChange[]) => triggeredChanges.push(changes)
        } as unknown as CollaborationFileSystemProvider;
        const connection = {
            fs: {
                onReadFile: ignore,
                onReaddir: ignore,
                onStat: ignore,
                onWriteFile: ignore,
                onMkdir: ignore,
                onDelete: ignore,
                onRename: ignore,
                onChange: (handler: FsChangeHandler) => onChangeHandler = handler,
                readFile: async (_target: string, path: string) => {
                    readCalls.push(path);
                    return { content: new TextEncoder().encode(await readFile(path)) };
                }
            },
            editor: {
                open: ignore
            }
        } as unknown as types.ProtocolBroadcastConnection;
        this.options = { role: 'guest', connection };
        this.registerFileSystemEvents(connection);
        if (!onChangeHandler) {
            throw new Error('the fs.onChange handler was not registered');
        }
        return {
            onChange: onChangeHandler,
            readCalls,
            triggeredChanges,
            addModel: model => this.models.push(model as unknown as MonacoEditorModel)
        };
    }
}

class AutoAcceptingCollaborationInstance extends TestCollaborationInstance {
    protected override async handleJoinRequest(user: types.User): Promise<types.JoinResponse | undefined> {
        return user.name === 'Alice' ? { workspace: await this.getSharedWorkspace() } : undefined;
    }
}

describe('CollaborationInstance', () => {

    let instance: TestCollaborationInstance;

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    beforeEach(() => instance = new TestCollaborationInstance());
    afterEach(() => {
        instance['yjsAwareness'].destroy();
        instance.peerAwarenesses.forEach(peer => peer.destroy());
    });

    it('should stop sharing the selection of an editor when it closes', () => {
        const sharedPath = instance.peerView();
        const widget = new FakeEditorWidget(new URI('file:///a.txt'));
        instance.open(widget);
        expect(sharedPath()).to.equal('a.txt');

        widget.onDidDisposeEmitter.fire();

        expect(sharedPath()).to.be.undefined;
    });

    it('should keep sharing the selection of another editor when one closes', () => {
        const sharedPath = instance.peerView();
        const closing = new FakeEditorWidget(new URI('file:///a.txt'));
        const remaining = new FakeEditorWidget(new URI('file:///b.txt'));
        instance.open(closing);
        instance.open(remaining);

        closing.onDidDisposeEmitter.fire();

        expect(sharedPath()).to.equal('b.txt');
    });

    it('should keep sharing the selection when another editor on the same file closes', () => {
        const sharedPath = instance.peerView();
        const closing = new FakeEditorWidget(new URI('file:///a.txt'));
        const remaining = new FakeEditorWidget(new URI('file:///a.txt'));
        instance.open(closing);
        instance.open(remaining);

        closing.onDidDisposeEmitter.fire();

        expect(sharedPath()).to.equal('a.txt');
    });

    it('should stop sharing the selection when its editor closes after an editor that is not shared was active', () => {
        const sharedPath = instance.peerView();
        const shared = new FakeEditorWidget(new URI('file:///a.txt'));
        const notShared = new FakeEditorWidget(new URI('git:///a.txt'));
        instance.open(shared);
        instance.activate(notShared);

        notShared.onDidDisposeEmitter.fire();
        shared.onDidDisposeEmitter.fire();

        expect(sharedPath()).to.be.undefined;
    });

    it('should keep a selection that was shared after the editor', () => {
        const sharedPath = instance.peerView();
        const widget = new FakeEditorWidget(new URI('file:///a.txt'));
        instance.open(widget);
        instance.share('b.txt');

        widget.onDidDisposeEmitter.fire();

        expect(sharedPath()).to.equal('b.txt');
    });

    describe('join requests', () => {

        const HOST = { id: 'host', name: 'Host', host: true } as types.Peer;
        const GUEST = { id: 'guest', name: 'Bob', host: false } as types.Peer;
        const ALICE: types.User = { name: 'Alice' };
        const BOB: types.User = { name: 'Bob', email: 'bob@example.com' };
        const WORKSPACE = { name: 'Collaboration', folders: ['project'] };

        it('should share the workspace when the host allows the user to join', async () => {
            instance.answer = 'Allow';

            const response = await instance.registerJoinHandlers().joinRequest('peer', BOB);

            expect(response).to.deep.equal({ workspace: WORKSPACE });
            expect(instance.prompts).to.deep.equal(["User 'Bob (bob@example.com)' wants to join the collaboration room"]);
        });

        it('should turn the user away when the host denies the request', async () => {
            instance.answer = 'Deny';

            expect(await instance.registerJoinHandlers().joinRequest('peer', ALICE)).to.be.undefined;
        });

        it('should let a subclass decide join requests without asking the host', async () => {
            instance['yjsAwareness'].destroy();
            instance = new AutoAcceptingCollaborationInstance();
            const { joinRequest } = instance.registerJoinHandlers();

            expect(await joinRequest('peer', ALICE)).to.deep.equal({ workspace: WORKSPACE });
            expect(await joinRequest('peer', BOB)).to.be.undefined;
            expect(instance.prompts).to.be.empty;
        });

        it('should send the shared workspace to a guest that joins', async () => {
            instance.resolveIdentity(HOST);
            const { join, initData } = instance.registerJoinHandlers();

            await join('peer', GUEST);

            expect(initData.map(data => data.workspace)).to.deep.equal([WORKSPACE]);
            expect(initData.map(data => data.guests.map(guest => guest.id))).to.deep.equal([['guest']]);
        });
    });

    describe('host save synchronization', () => {

        it('broadcasts a file update event when a shared host model saves cleanly', () => {
            const { fsChanges, registerModel } = instance.registerHostSaveTest();
            const model = new FakeEditorModel('file:///a.txt', 'hello');
            registerModel(model);

            model.onDidSaveModelEmitter.fire(model.textEditorModel);

            expect(fsChanges).to.deep.equal([{
                changes: [{
                    path: 'a.txt',
                    type: types.FileChangeEventType.Update
                }]
            }]);
        });

        it('does not broadcast an update while the host model remains dirty or after dispose', () => {
            const { fsChanges, registerModel } = instance.registerHostSaveTest();
            const model = new FakeEditorModel('file:///a.txt', 'hello');
            registerModel(model);

            model.dirty = true;
            model.onDidSaveModelEmitter.fire(model.textEditorModel);
            expect(fsChanges).to.be.empty;

            model.dirty = false;
            model.onDisposeEmitter.fire();
            model.onDidSaveModelEmitter.fire(model.textEditorModel);
            expect(fsChanges).to.be.empty;
        });

        it('clears guest dirty state when host saved content matches the open model', async () => {
            const { onChange, readCalls, triggeredChanges, addModel } = instance.registerGuestSyncTest(async () => 'saved content');
            const modelUri = new URI(`${CollaborationURI.scheme}:///a.txt`);
            const model = new FakeEditorModel(modelUri.toString(), 'saved content');
            model.dirty = true;
            addModel(model);

            await onChange('host', {
                changes: [{ path: 'a.txt', type: types.FileChangeEventType.Update }]
            });

            expect(readCalls).to.deep.equal(['a.txt']);
            expect(model.revertCalls).to.equal(1);
            expect(model.dirty).to.be.false;
            expect(triggeredChanges).to.deep.equal([[{
                type: FileChangeType.UPDATED,
                resource: modelUri
            }]]);
        });

        it('preserves guest dirty state when content changes before or during host read', async () => {
            const pendingRead = new Deferred<string>();
            const { onChange, triggeredChanges, addModel } = instance.registerGuestSyncTest(() => pendingRead.promise);
            const model = new FakeEditorModel(new URI(`${CollaborationURI.scheme}:///a.txt`).toString(), 'saved content');
            model.dirty = true;
            addModel(model);

            const handling = onChange('host', {
                changes: [{ path: 'a.txt', type: types.FileChangeEventType.Update }]
            });
            model.content = 'saved content with newer guest edit';
            pendingRead.resolve('saved content');
            await handling;

            expect(model.revertCalls).to.equal(0);
            expect(model.dirty).to.be.true;
            expect(triggeredChanges).to.have.lengthOf(1);
        });

        it('skips host reads for clean models and still propagates changes if reading fails', async () => {
            const { onChange, readCalls, triggeredChanges, addModel } = instance.registerGuestSyncTest(async path => {
                if (path === 'broken.txt') {
                    throw new Error('read failed');
                }
                return '';
            });
            const clean = new FakeEditorModel(new URI(`${CollaborationURI.scheme}:///clean.txt`).toString(), 'ok');
            const broken = new FakeEditorModel(new URI(`${CollaborationURI.scheme}:///broken.txt`).toString(), 'dirty');
            broken.dirty = true;
            addModel(clean);
            addModel(broken);

            await onChange('host', {
                changes: [
                    { path: 'clean.txt', type: types.FileChangeEventType.Update },
                    { path: 'broken.txt', type: types.FileChangeEventType.Update }
                ]
            });

            expect(readCalls).to.deep.equal(['broken.txt']);
            expect(clean.revertCalls).to.equal(0);
            expect(broken.revertCalls).to.equal(0);
            expect(broken.dirty).to.be.true;
            expect(instance.loggedErrors).to.have.lengthOf(1);
            expect(triggeredChanges).to.have.lengthOf(1);
            expect(triggeredChanges[0]).to.have.lengthOf(2);
        });
    });
});
