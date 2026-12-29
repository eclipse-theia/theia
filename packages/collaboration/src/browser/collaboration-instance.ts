// *****************************************************************************
// Copyright (C) 2024 TypeFox and others.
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

import * as types from 'open-collaboration-protocol';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';

import { Disposable, DisposableCollection, Emitter, Event, MessageService, URI, nls, ILogger } from '@theia/core';
import { Container, inject, injectable, interfaces, postConstruct, named } from '@theia/core/shared/inversify';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { EditorManager } from '@theia/editor/lib/browser/editor-manager';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { MonacoTextModelService } from '@theia/monaco/lib/browser/monaco-text-model-service';
import { CollaborationWorkspaceService } from './collaboration-workspace-service.js';
import { Range as MonacoRange } from '@theia/monaco-editor-core';
import { MonacoEditorModel } from '@theia/monaco/lib/browser/monaco-editor-model';
import { MonacoEditor } from '@theia/monaco/lib/browser/monaco-editor';
import { Deferred, timeout } from '@theia/core/lib/common/promise-util';
import { EditorDecoration, EditorWidget, Selection, TextEditorDocument, TrackedRangeStickiness } from '@theia/editor/lib/browser';
import { DecorationStyle, OpenerService, SaveReason } from '@theia/core/lib/browser';
import { CollaborationFileSystemProvider, CollaborationURI } from './collaboration-file-system-provider.js';
import { Range } from '@theia/core/shared/vscode-languageserver-protocol';
import { CollaborationColorService } from './collaboration-color-service.js';
import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { FileChange, FileChangeType, FileOperation } from '@theia/filesystem/lib/common/files';
import { OpenCollaborationYjsProvider } from 'open-collaboration-yjs';
import { createMutex } from 'lib0/mutex';
import { CollaborationUtils } from './collaboration-utils.js';
import { ServerCloseAwareTransport } from './collaboration-socket-io-transport.js';
import { yTextDeltaToEdits } from './yjs-delta.js';
import debounce from '@theia/core/shared/lodash.debounce';

export const CollaborationInstanceFactory = Symbol('CollaborationInstanceFactory');
export type CollaborationInstanceFactory = (connection: CollaborationInstanceOptions) => CollaborationInstance;

export const CollaborationInstanceOptions = Symbol('CollaborationInstanceOptions');
export interface CollaborationInstanceOptions {
    role: 'host' | 'guest';
    connection: types.ProtocolBroadcastConnection;
}

export function createCollaborationInstanceContainer(parent: interfaces.Container, options: CollaborationInstanceOptions): Container {
    const child = new Container();
    child.parent = parent;
    child.bind(CollaborationInstance).toSelf().inTransientScope();
    child.bind(CollaborationInstanceOptions).toConstantValue(options);
    return child;
}

export interface DisposablePeer extends Disposable {
    peer: types.Peer;
}

export const COLLABORATION_SELECTION = 'theia-collaboration-selection';
export const COLLABORATION_SELECTION_MARKER = 'theia-collaboration-selection-marker';
export const COLLABORATION_SELECTION_INVERTED = 'theia-collaboration-selection-inverted';

@injectable()
export class CollaborationInstance implements Disposable {

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(CollaborationWorkspaceService)
    protected readonly workspaceService: CollaborationWorkspaceService;

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(MonacoTextModelService)
    protected readonly monacoModelService: MonacoTextModelService;

    @inject(EditorManager)
    protected readonly editorManager: EditorManager;

    @inject(OpenerService)
    protected readonly openerService: OpenerService;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(CollaborationInstanceOptions)
    protected readonly options: CollaborationInstanceOptions;

    @inject(CollaborationColorService)
    protected readonly collaborationColorService: CollaborationColorService;

    @inject(CollaborationUtils)
    protected readonly utils: CollaborationUtils;

    @inject(ILogger) @named('collaboration:CollaborationInstance')
    protected readonly logger: ILogger;

    protected identity = new Deferred<types.Peer>();
    protected peers = new Map<string, DisposablePeer>();
    protected yjs = new Y.Doc();
    protected yjsAwareness = new awarenessProtocol.Awareness(this.yjs);
    protected sharedSelectionWidget?: EditorWidget;
    protected yjsProvider: OpenCollaborationYjsProvider;
    protected colorIndex = 0;
    protected editorDecorations = new Map<EditorWidget, string[]>();
    protected fileSystem?: CollaborationFileSystemProvider;
    protected permissions: types.Permissions = {
        readonly: false
    };

    protected onDidCloseEmitter = new Emitter<void>();

    get onDidClose(): Event<void> {
        return this.onDidCloseEmitter.event;
    }

    protected toDispose = new DisposableCollection();
    protected disposed = false;
    protected _readonly = false;

    get readonly(): boolean {
        return this._readonly;
    }

    set readonly(value: boolean) {
        if (value !== this.readonly) {
            if (this.options.role === 'guest' && this.fileSystem) {
                this.fileSystem.readonly = value;
            } else if (this.options.role === 'host') {
                this.options.connection.room.updatePermissions({
                    ...(this.permissions ?? {}),
                    readonly: value
                });
            }
            if (this.permissions) {
                this.permissions.readonly = value;
            }
            this._readonly = value;
        }
    }

    get isHost(): boolean {
        return this.options.role === 'host';
    }

    get host(): types.Peer {
        return Array.from(this.peers.values()).find(e => e.peer.host)!.peer;
    }

    @postConstruct()
    protected init(): void {
        const connection = this.options.connection;
        connection.onDisconnect(() => this.dispose());
        connection.onConnectionError(message => {
            this.messageService.error(message);
            this.dispose();
        });
        // Repairs updates this peer missed; the other Open Collaboration Tools clients use the same interval.
        this.yjsProvider = new OpenCollaborationYjsProvider(connection, this.yjs, this.yjsAwareness, {
            resyncTimer: 10_000
        });
        this.yjsProvider.connect();
        this.toDispose.push(Disposable.create(() => this.yjs.destroy()));
        this.toDispose.push(this.yjsProvider);
        this.toDispose.push(connection);
        this.toDispose.push(this.onDidCloseEmitter);

        this.registerProtocolEvents(connection);
        this.registerEditorEvents(connection);
        this.registerFileSystemEvents(connection);

        if (this.isHost) {
            this.registerFileSystemChanges();
        }
    }

    protected registerProtocolEvents(connection: types.ProtocolBroadcastConnection): void {
        connection.peer.onJoinRequest((_, user) => this.handleJoinRequest(user));
        connection.room.onJoin(async (_, peer) => {
            this.addPeer(peer);
            if (this.isHost) {
                const workspace = await this.getSharedWorkspace();
                const data: types.InitData = {
                    protocol: types.VERSION,
                    host: await this.identity.promise,
                    guests: Array.from(this.peers.values()).map(e => e.peer),
                    capabilities: {},
                    permissions: this.permissions,
                    workspace
                };
                connection.peer.init(peer.id, data);
            }
        });
        connection.room.onLeave((_, peer) => {
            this.peers.get(peer.id)?.dispose();
            // Cursors are otherwise redrawn only when the awareness states change, so the peer's
            // cursor would stay until its awareness state times out.
            this.rerenderPresence();
        });
        connection.room.onClose(() => {
            this.dispose();
        });
        connection.room.onPermissions((_, permissions) => {
            if (this.fileSystem) {
                this.fileSystem.readonly = permissions.readonly;
            }
        });
        connection.peer.onInfo((_, peer) => {
            this.yjsAwareness.setLocalStateField('peer', peer.id);
            this.identity.resolve(peer);
        });
        connection.peer.onInit(async (_, data) => {
            await this.initialize(data);
        });
    }

    /**
     * Decides whether a user may join the session: returns a join response to let them in, or `undefined` to turn them away.
     * By default, the host is asked.
     */
    protected async handleJoinRequest(user: types.User): Promise<types.JoinResponse | undefined> {
        const allow = nls.localizeByDefault('Allow');
        const deny = nls.localizeByDefault('Deny');
        const result = await this.messageService.info(
            nls.localize('theia/collaboration/userWantsToJoin', "User '{0}' wants to join the collaboration room", user.email ? `${user.name} (${user.email})` : user.name),
            allow,
            deny
        );
        return result === allow ? { workspace: await this.getSharedWorkspace() } : undefined;
    }

    /**
     * The workspace sent to a guest when they join, also used in the default join response.
     */
    protected async getSharedWorkspace(): Promise<types.Workspace> {
        const roots = await this.workspaceService.roots;
        return {
            name: this.workspaceService.workspace?.name ?? nls.localize('theia/collaboration/collaboration', 'Collaboration'),
            folders: roots.map(e => e.name)
        };
    }

    protected registerEditorEvents(connection: types.ProtocolBroadcastConnection): void {
        for (const model of this.monacoModelService.models) {
            if (this.isSharedResource(new URI(model.uri))) {
                this.registerModelUpdate(model);
            }
        }
        this.toDispose.push(this.monacoModelService.onDidCreate(newModel => {
            if (this.isSharedResource(new URI(newModel.uri))) {
                this.registerModelUpdate(newModel);
            }
        }));
        this.toDispose.push(this.editorManager.onCreated(widget => {
            if (this.isSharedResource(widget.getResourceUri())) {
                this.registerPresenceUpdate(widget);
            }
        }));
        this.getOpenEditors().forEach(widget => {
            if (this.isSharedResource(widget.getResourceUri())) {
                this.registerPresenceUpdate(widget);
            }
        });
        this.shell.onDidChangeActiveWidget(e => {
            if (e.newValue instanceof EditorWidget) {
                this.updateEditorPresence(e.newValue);
            }
        });

        this.yjsAwareness.on('change', () => {
            this.rerenderPresence();
        });

        connection.editor.onOpen(async (_, path) => {
            const uri = this.utils.getResourceUri(path);
            if (uri) {
                await this.openUri(uri);
            } else {
                throw new Error('Could find file: ' + path);
            }
            return undefined;
        });
    }

    protected isSharedResource(resource?: URI): boolean {
        if (!resource) {
            return false;
        }
        return this.isHost ? resource.scheme === 'file' : resource.scheme === CollaborationURI.scheme;
    }

    protected registerFileSystemEvents(connection: types.ProtocolBroadcastConnection): void {
        connection.fs.onReadFile(async (_, path) => {
            const uri = this.utils.getResourceUri(path);
            if (uri) {
                const content = await this.fileService.readFile(uri);
                return {
                    content: content.value.buffer
                };
            } else {
                throw new Error('Could find file: ' + path);
            }
        });
        connection.fs.onReaddir(async (_, path) => {
            const uri = this.utils.getResourceUri(path);
            if (uri) {
                const resolved = await this.fileService.resolve(uri);
                if (resolved.children) {
                    const dir: Record<string, types.FileType> = {};
                    for (const child of resolved.children) {
                        dir[child.name] = child.isDirectory ? types.FileType.Directory : types.FileType.File;
                    }
                    return dir;
                } else {
                    return {};
                }
            } else {
                throw new Error('Could find directory: ' + path);
            }
        });
        connection.fs.onStat(async (_, path) => {
            const uri = this.utils.getResourceUri(path);
            if (uri) {
                const content = await this.fileService.resolve(uri, {
                    resolveMetadata: true
                });
                return {
                    type: content.isDirectory ? types.FileType.Directory : types.FileType.File,
                    ctime: content.ctime,
                    mtime: content.mtime,
                    size: content.size,
                    permissions: content.isReadonly ? types.FilePermission.Readonly : undefined
                };
            } else {
                throw new Error('Could find file: ' + path);
            }
        });
        connection.fs.onWriteFile(async (_, path, data) => {
            const uri = this.utils.getResourceUri(path);
            if (uri) {
                const model = this.getModel(uri);
                if (model) {
                    const content = new TextDecoder().decode(data.content);
                    if (content !== model.getText()) {
                        model.textEditorModel.setValue(content);
                    }
                    await model.save({ saveReason: SaveReason.Manual });
                } else {
                    await this.fileService.createFile(uri, BinaryBuffer.wrap(data.content));
                }
            } else {
                throw new Error('Could find file: ' + path);
            }
        });
        connection.fs.onMkdir(async (_, path) => {
            const uri = this.utils.getResourceUri(path);
            if (uri) {
                await this.fileService.createFolder(uri);
            } else {
                throw new Error('Could find path: ' + path);
            }
        });
        connection.fs.onDelete(async (_, path) => {
            const uri = this.utils.getResourceUri(path);
            if (uri) {
                await this.fileService.delete(uri);
            } else {
                throw new Error('Could find entry: ' + path);
            }
        });
        connection.fs.onRename(async (_, from, to) => {
            const fromUri = this.utils.getResourceUri(from);
            const toUri = this.utils.getResourceUri(to);
            if (fromUri && toUri) {
                await this.fileService.move(fromUri, toUri);
            } else {
                throw new Error('Could find entries: ' + from + ' -> ' + to);
            }
        });
        connection.fs.onChange(async (_, event) => {
            // Only guests need to handle file system changes
            if (!this.isHost && this.fileSystem) {
                const changes: FileChange[] = [];
                for (const change of event.changes) {
                    const uri = this.utils.getResourceUri(change.path);
                    if (uri) {
                        if (change.type === types.FileChangeEventType.Update) {
                            await this.syncSavedModel(uri, change.path);
                        }
                        changes.push({
                            type: change.type === types.FileChangeEventType.Create
                                ? FileChangeType.ADDED
                                : change.type === types.FileChangeEventType.Update
                                    ? FileChangeType.UPDATED
                                    : FileChangeType.DELETED,
                            resource: uri
                        });
                    }
                }
                if (!this.disposed && changes.length) {
                    this.fileSystem.triggerEvent(changes);
                }
            }
        });
    }

    /**
     * Clears a dirty guest editor model when the host saves matching content to disk.
     */
    protected async syncSavedModel(uri: URI, path: string): Promise<void> {
        const model = this.getModel(uri);
        if (!model?.dirty) {
            return;
        }
        try {
            const { content } = await this.options.connection.fs.readFile(this.host.id, path);
            if (this.disposed || !model.dirty) {
                return;
            }
            const savedContent = new TextDecoder().decode(content);
            if (savedContent === model.getText()) {
                await model.revert();
            }
        } catch (err) {
            this.logger.error(err);
        }
    }

    protected rerenderPresence(...widgets: EditorWidget[]): void {
        const decorations = new Map<string, EditorDecoration[]>();
        const states = this.yjsAwareness.getStates() as Map<number, types.ClientAwareness>;
        for (const [clientID, state] of states.entries()) {
            if (clientID === this.yjs.clientID) {
                // Ignore own awareness state
                continue;
            }
            const peer = state.peer;
            if (!state.selection || !this.peers.has(peer)) {
                continue;
            }
            if (!types.ClientTextSelection.is(state.selection)) {
                continue;
            }
            const { path, textSelections } = state.selection;
            const selection = textSelections[0];
            if (!selection) {
                continue;
            }
            const uri = this.utils.getResourceUri(path);
            if (uri) {
                const model = this.getModel(uri);
                if (model) {
                    let existing = decorations.get(path);
                    if (!existing) {
                        existing = [];
                        decorations.set(path, existing);
                    }
                    const forward = selection.direction === types.SelectionDirection.LeftToRight;
                    let startIndex = Y.createAbsolutePositionFromRelativePosition(selection.start, this.yjs);
                    let endIndex = Y.createAbsolutePositionFromRelativePosition(selection.end, this.yjs);
                    if (startIndex && endIndex) {
                        if (startIndex.index > endIndex.index) {
                            [startIndex, endIndex] = [endIndex, startIndex];
                        }
                        const start = model.positionAt(startIndex.index);
                        const end = model.positionAt(endIndex.index);
                        const inverted = (forward && end.line === 0) || (!forward && start.line === 0);
                        const range = {
                            start,
                            end
                        };
                        const contentClassNames: string[] = [COLLABORATION_SELECTION_MARKER, `${COLLABORATION_SELECTION_MARKER}-${peer}`];
                        if (inverted) {
                            contentClassNames.push(COLLABORATION_SELECTION_INVERTED);
                        }
                        const item: EditorDecoration = {
                            range,
                            options: {
                                className: `${COLLABORATION_SELECTION} ${COLLABORATION_SELECTION}-${peer}`,
                                beforeContentClassName: !forward ? contentClassNames.join(' ') : undefined,
                                afterContentClassName: forward ? contentClassNames.join(' ') : undefined,
                                stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
                            }
                        };
                        existing.push(item);
                    }
                }
            }
        }
        this.rerenderPresenceDecorations(decorations, ...widgets);
    }

    protected rerenderPresenceDecorations(decorations: Map<string, EditorDecoration[]>, ...widgets: EditorWidget[]): void {
        for (const editor of new Set(this.getOpenEditors().concat(widgets))) {
            const uri = editor.getResourceUri();
            const path = this.utils.getProtocolPath(uri);
            if (path) {
                const old = this.editorDecorations.get(editor) ?? [];
                this.editorDecorations.set(editor, editor.editor.deltaDecorations({
                    newDecorations: decorations.get(path) ?? [],
                    oldDecorations: old
                }));
            }
        }
    }

    protected registerFileSystemChanges(): void {
        // Event listener for disk based events
        this.fileService.onDidFilesChange(event => {
            const changes: types.FileChange[] = [];
            for (const change of event.changes) {
                const path = this.utils.getProtocolPath(change.resource);
                if (path) {
                    let type: types.FileChangeEventType | undefined;
                    if (change.type === FileChangeType.ADDED) {
                        type = types.FileChangeEventType.Create;
                    } else if (change.type === FileChangeType.DELETED) {
                        type = types.FileChangeEventType.Delete;
                    }
                    // Updates to files on disk are not sent
                    if (type !== undefined) {
                        changes.push({
                            path,
                            type
                        });
                    }
                }
            }
            if (changes.length) {
                this.options.connection.fs.change({ changes });
            }
        });
        // Event listener for user based events
        this.fileService.onDidRunOperation(operation => {
            const path = this.utils.getProtocolPath(operation.resource);
            if (!path) {
                return;
            }
            let type = types.FileChangeEventType.Update;
            if (operation.isOperation(FileOperation.CREATE) || operation.isOperation(FileOperation.COPY)) {
                type = types.FileChangeEventType.Create;
            } else if (operation.isOperation(FileOperation.DELETE)) {
                type = types.FileChangeEventType.Delete;
            }
            this.options.connection.fs.change({
                changes: [{
                    path,
                    type
                }]
            });
        });
    }

    protected async registerPresenceUpdate(widget: EditorWidget): Promise<void> {
        const uri = widget.getResourceUri();
        const path = this.utils.getProtocolPath(uri);
        if (path) {
            if (!this.isHost) {
                this.options.connection.editor.open(this.host.id, path);
            }
            let currentSelection = widget.editor.selection;
            // // Update presence information when the selection changes
            const selectionChange = widget.editor.onSelectionChanged(selection => {
                if (!this.rangeEqual(currentSelection, selection)) {
                    this.updateEditorPresence(widget);
                    currentSelection = selection;
                }
            });
            const widgetDispose = widget.onDidDispose(() => {
                widgetDispose.dispose();
                selectionChange.dispose();
                // Remove presence information when the editor closes
                if (this.sharedSelectionWidget === widget) {
                    this.setSharedSelection(undefined);
                }
            });
            this.toDispose.push(selectionChange);
            this.toDispose.push(widgetDispose);
            this.rerenderPresence(widget);
        }
    }

    protected updateEditorPresence(widget: EditorWidget): void {
        const uri = widget.getResourceUri();
        if (!this.isSharedResource(uri)) {
            return;
        }
        const path = this.utils.getProtocolPath(uri);
        if (path) {
            const ytext = this.yjs.getText(path);
            const selection = widget.editor.selection;
            let start = widget.editor.document.offsetAt(selection.start);
            let end = widget.editor.document.offsetAt(selection.end);
            if (start > end) {
                [start, end] = [end, start];
            }
            const direction = selection.direction === 'ltr'
                ? types.SelectionDirection.LeftToRight
                : types.SelectionDirection.RightToLeft;
            const editorSelection: types.RelativeTextSelection = {
                start: Y.createRelativePositionFromTypeIndex(ytext, start),
                end: Y.createRelativePositionFromTypeIndex(ytext, end),
                direction
            };
            const textSelection: types.ClientTextSelection = {
                path,
                textSelections: [editorSelection]
            };
            this.setSharedSelection(textSelection);
            this.sharedSelectionWidget = widget;
        }
    }

    protected setSharedSelection(selection?: types.ClientSelection): void {
        this.sharedSelectionWidget = undefined;
        this.yjsAwareness.setLocalStateField('selection', selection);
    }

    protected rangeEqual(a: Range, b: Range): boolean {
        return a.start.line === b.start.line
            && a.start.character === b.start.character
            && a.end.line === b.end.line
            && a.end.character === b.end.character;
    }

    async initialize(data: types.InitData): Promise<void> {
        this.permissions = data.permissions;
        this.readonly = data.permissions.readonly;
        for (const peer of [...data.guests, data.host]) {
            this.addPeer(peer);
        }
        this.fileSystem = new CollaborationFileSystemProvider(this.options.connection, data.host, this.yjs);
        this.fileSystem.readonly = this.readonly;
        this.toDispose.push(this.fileService.registerProvider(CollaborationURI.scheme, this.fileSystem));
        const workspaceDisposable = await this.workspaceService.setHostWorkspace(data.workspace, this.options.connection);
        this.toDispose.push(workspaceDisposable);
    }

    protected addPeer(peer: types.Peer): void {
        const collection = new DisposableCollection();
        collection.push(this.createPeerStyleSheet(peer));
        collection.push(Disposable.create(() => this.peers.delete(peer.id)));
        const disposablePeer = {
            peer,
            dispose: () => collection.dispose()
        };
        this.peers.set(peer.id, disposablePeer);
    }

    protected createPeerStyleSheet(peer: types.Peer): Disposable {
        const style = DecorationStyle.createStyleElement(`${peer.id}-collaboration-selection`);
        const colors = this.collaborationColorService.getColors();
        const sheet = style.sheet!;
        const color = colors[this.colorIndex++ % colors.length];
        const colorString = `rgb(${color.r}, ${color.g}, ${color.b})`;
        sheet.insertRule(`
            .${COLLABORATION_SELECTION}-${peer.id} {
                opacity: 0.2;
                background: ${colorString};
            }
        `);
        sheet.insertRule(`
            .${COLLABORATION_SELECTION_MARKER}-${peer.id} {
                background: ${colorString};
                border-color: ${colorString};
            }`
        );
        sheet.insertRule(`
            .${COLLABORATION_SELECTION_MARKER}-${peer.id}::after {
                content: "${peer.name}";
                background: ${colorString};
                color: ${this.collaborationColorService.requiresDarkFont(color)
            ? this.collaborationColorService.dark
            : this.collaborationColorService.light};
                z-index: ${(100 + this.colorIndex).toFixed()}
            }`
        );
        return Disposable.create(() => style.remove());
    }

    protected getOpenEditors(uri?: URI): EditorWidget[] {
        const widgets = this.shell.widgets;
        let editors = widgets.filter(e => e instanceof EditorWidget) as EditorWidget[];
        if (uri) {
            const uriString = uri.toString();
            editors = editors.filter(e => e.getResourceUri()?.toString() === uriString);
        }
        return editors;
    }

    protected createSelectionFromRelative(selection: types.RelativeTextSelection, model: MonacoEditorModel): Selection | undefined {
        const start = Y.createAbsolutePositionFromRelativePosition(selection.start, this.yjs);
        const end = Y.createAbsolutePositionFromRelativePosition(selection.end, this.yjs);
        if (start && end) {
            return {
                start: model.positionAt(start.index),
                end: model.positionAt(end.index),
                direction: selection.direction === types.SelectionDirection.LeftToRight ? 'ltr' : 'rtl'
            };
        }
        return undefined;
    }

    protected createRelativeSelection(selection: Selection, model: TextEditorDocument, ytext: Y.Text): types.RelativeTextSelection {
        const start = Y.createRelativePositionFromTypeIndex(ytext, model.offsetAt(selection.start));
        const end = Y.createRelativePositionFromTypeIndex(ytext, model.offsetAt(selection.end));
        return {
            start,
            end,
            direction: selection.direction === 'ltr'
                ? types.SelectionDirection.LeftToRight
                : types.SelectionDirection.RightToLeft
        };
    }

    protected readonly yjsMutex = createMutex();

    protected registerModelUpdate(model: MonacoEditorModel): void {
        let updating = false;
        const modelPath = this.utils.getProtocolPath(new URI(model.uri));
        if (!modelPath) {
            return;
        }
        const unknownModel = !this.yjs.share.has(modelPath);
        const ytext = this.yjs.getText(modelPath);
        const modelText = model.textEditorModel.getValue();
        if (this.isHost && unknownModel) {
            // If we are hosting the room, set the initial content
            // First off, reset the shared content to be empty
            // This has the benefit of effectively clearing the memory of the shared content across all peers
            // This is important because the shared content accumulates changes/memory usage over time
            this.resetYjsText(ytext, modelText);
        } else {
            this.options.connection.editor.open(this.host.id, modelPath);
        }
        // The Ytext instance is our source of truth for the model content
        // Sometimes (especially after a lot of sequential undo/redo operations) our model content can get out of sync
        // This resyncs the model content with the Ytext content after a delay
        const resyncDebounce = debounce(() => {
            this.yjsMutex(() => {
                const newContent = ytext.toString();
                if (model.textEditorModel.getValue() !== newContent) {
                    updating = true;
                    this.softReplaceModel(model, newContent);
                    updating = false;
                }
            });
        }, 200);
        const disposable = new DisposableCollection();
        this.toDispose.push(disposable);
        disposable.push(model.onDidChangeContent(e => {
            if (updating) {
                return;
            }
            this.yjsMutex(() => {
                this.yjs.transact(() => {
                    for (const change of e.contentChanges) {
                        ytext.delete(change.rangeOffset, change.rangeLength);
                        ytext.insert(change.rangeOffset, change.text);
                    }
                });
                resyncDebounce();
            });
        }));

        const observer = (textEvent: Y.YTextEvent) => {
            if (textEvent.transaction.local || model.getText() === ytext.toString()) {
                // Ignore local changes and changes that are already reflected in the model
                return;
            }
            this.yjsMutex(() => {
                updating = true;
                try {
                    const operations = yTextDeltaToEdits(textEvent.delta).map(edit => {
                        const startPos = model.textEditorModel.getPositionAt(edit.start);
                        const endPos = edit.end === edit.start
                            ? startPos
                            : model.textEditorModel.getPositionAt(edit.end);
                        return {
                            range: new MonacoRange(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column),
                            text: edit.text
                        };
                    });
                    this.pushChangesToModel(model, operations);
                } catch (err) {
                    this.logger.error(err);
                }
                resyncDebounce();
                updating = false;
            });
        };

        if (this.isHost) {
            disposable.push(model.onDidSaveModel(() => {
                if (!this.disposed && !model.dirty) {
                    this.options.connection.fs.change({
                        changes: [{
                            path: modelPath,
                            type: types.FileChangeEventType.Update
                        }]
                    });
                }
            }));
        }

        ytext.observe(observer);
        disposable.push(Disposable.create(() => ytext.unobserve(observer)));
        disposable.push(model.onDispose(() => disposable.dispose()));
    }

    protected resetYjsText(yjsText: Y.Text, text: string): void {
        this.yjs.transact(() => {
            yjsText.delete(0, yjsText.length);
            yjsText.insert(0, text);
        });
    }

    protected getModel(uri: URI): MonacoEditorModel | undefined {
        const existing = this.monacoModelService.models.find(e => e.uri === uri.toString());
        if (existing) {
            return existing;
        } else {
            return undefined;
        }
    }

    protected pushChangesToModel(model: MonacoEditorModel, changes: { range: MonacoRange, text: string, forceMoveMarkers?: boolean }[]): void {
        const editor = MonacoEditor.findByDocument(this.editorManager, model)[0];
        const cursorState = editor?.getControl().getSelections() ?? [];
        model.textEditorModel.pushStackElement();
        try {
            model.textEditorModel.pushEditOperations(cursorState, changes, () => cursorState);
            model.textEditorModel.pushStackElement();
        } catch (err) {
            this.logger.error(err);
        }
    }

    protected softReplaceModel(model: MonacoEditorModel, text: string): void {
        this.pushChangesToModel(model, [{
            range: model.textEditorModel.getFullModelRange(),
            text,
            forceMoveMarkers: false
        }]);
    }

    protected async openUri(uri: URI): Promise<void> {
        const ref = await this.monacoModelService.createModelReference(uri);
        if (ref.object) {
            this.toDispose.push(ref);
        } else {
            ref.dispose();
        }
    }

    /**
     * How long {@link leave} waits for the server to handle the leave message before it disposes anyway.
     */
    protected readonly leaveTimeout: number = 2_000;

    protected leaving?: Promise<void>;

    /**
     * Leaves the session and disposes this instance. When the host leaves, the session ends for everyone.
     *
     * Unlike {@link dispose}, this tells the server before closing the connection. The server keeps a peer
     * whose connection closed for a reconnect grace period, so after a plain {@link dispose} the other
     * participants keep seeing this one, and the guests of a host keep the session, until that period ends.
     *
     * Resolves once the server has handled the leave message and closed the connection, the instance closes, or
     * {@link leaveTimeout} passes, and the instance is disposed. It never rejects. Calling it again while leaving
     * returns the same promise.
     */
    leave(): Promise<void> {
        if (!this.leaving) {
            this.leaving = this.doLeave();
        }
        return this.leaving;
    }

    protected async doLeave(): Promise<void> {
        if (this.toDispose.disposed) {
            return;
        }
        // Stop waiting if the connection closes or the room ends in the meantime.
        const closed = new Promise<'closed'>(resolve => this.onDidClose(() => resolve('closed')));
        try {
            const result = await Promise.race([
                this.sendLeave().then(() => 'sent' as const),
                timeout(this.leaveTimeout).then(() => 'timeout' as const),
                closed
            ]);
            if (result === 'timeout') {
                this.logger.warn(`Leaving the collaboration session took longer than ${this.leaveTimeout} ms, closing the connection anyway`);
            }
        } catch (error) {
            this.logger.warn('Could not tell the collaboration server that this peer left', error);
        }
        if (!this.toDispose.disposed) {
            this.dispose();
        }
    }

    /**
     * Sends `Room.Leave` and resolves once the server has closed the connection, which it does after it handles the
     * message. Closing the connection from this side first can lose the message: socket.io on the server dispatches
     * each message on the next tick and drops it if the connection closed in the meantime.
     */
    protected async sendLeave(): Promise<void> {
        const serverClosed = this.whenServerCloses();
        await this.options.connection.room.leave();
        await serverClosed;
    }

    /**
     * Resolves when the server closes the connection. Transports that don't report a close by the server
     * report it through `onDisconnect`; the stock socket.io transport delays that by 30 s, so {@link leave}
     * then waits for {@link leaveTimeout}.
     */
    protected whenServerCloses(): Promise<void> {
        const transport = this.getTransport();
        return new Promise(resolve => {
            if (ServerCloseAwareTransport.is(transport)) {
                transport.onServerClose(() => resolve());
            } else {
                transport?.onDisconnect(() => resolve());
            }
        });
    }

    protected getTransport(): types.MessageTransport | undefined {
        const connection = this.options.connection;
        return connection instanceof types.AbstractBroadcastConnection ? connection.options.transport : undefined;
    }

    dispose(): void {
        this.disposed = true;
        for (const peer of this.peers.values()) {
            peer.dispose();
        }
        this.onDidCloseEmitter.fire();
        this.toDispose.dispose();
    }
}
