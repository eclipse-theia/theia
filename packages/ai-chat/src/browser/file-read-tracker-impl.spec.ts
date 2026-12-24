// *****************************************************************************
// Copyright (C) 2026 Ehab Younes.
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

import { Emitter, Event, URI } from '@theia/core';
import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { FileChangesEvent, FileChangeType, FileOperationError, FileOperationResult, FileStat } from '@theia/filesystem/lib/common/files';
import { MonacoWorkspace } from '@theia/monaco/lib/browser/monaco-workspace';
import { withWorkspaceServiceDefaults } from '@theia/workspace/lib/browser/test/with-workspace-service-defaults';
import { expect } from 'chai';
import { FileReadTrackerImpl } from './file-read-tracker-impl.js';

disableJSDOM();

const SESSION = 'session-1';
const OTHER_SESSION = 'session-2';
const ROOT = new URI('file:///workspace');
const FILE = ROOT.resolve('a.ts');
/** As `resolveRelativePath` expects it back: root name plus path within that root. */
const FILE_LABEL = 'workspace/a.ts';

/** Drives the tracker against in-memory content: `contents` stands in for the files on disk. */
class TestFileReadTracker extends FileReadTrackerImpl {
    readonly contents = new Map<string, string>([[FILE.toString(), 'original']]);
    /** Makes reading fail as a file too large to compare would, rather than as a missing one. */
    readFails = false;
    /** Runs once inside a read, to change the file while the tracker is still reading it. */
    duringNextRead?: () => void;
    /** The encoding the files are stored in: `read` decodes with it, `readFile` hands back their bytes. */
    encoding: BufferEncoding = 'utf8';
    protected override readonly maxFilesPerSession = 2;
    protected override readonly maxSyncTime = 20;
    /** The workspace roots labels are built against. */
    readonly roots = [ROOT];
    protected override readonly workspaceService = withWorkspaceServiceDefaults({
        tryGetRoots: () => this.roots.map(resource => ({ resource } as FileStat))
    });
    /** The open editor documents: their text is what the agent is handed instead of `contents`. */
    readonly documents = new Map<string, TestDocument>();
    protected override readonly monacoWorkspace = { getTextDocument: (uri: string) => this.documents.get(uri) } as unknown as MonacoWorkspace;
    /** Both decoders, so that a test can tell which one the tracker reads through. */
    protected override readonly fileService = {
        read: async (uri: URI) => ({ value: this.contentOf(uri) }),
        readFile: async (uri: URI) => ({ value: BinaryBuffer.wrap(Buffer.from(this.contentOf(uri), this.encoding)) })
    } as unknown as FileService;
    protected readonly fileChangeEmitter = new Emitter<FileChangesEvent>();
    protected readonly documentChangeEmitter = new Emitter<string>();

    constructor() {
        super();
        // `@postConstruct` only runs on container resolution, so wire the listeners here.
        this.init();
    }

    protected override get fileChanges(): Event<FileChangesEvent> {
        return this.fileChangeEmitter.event;
    }

    protected override get documentChanges(): Event<string> {
        return this.documentChangeEmitter.event;
    }

    /** Stands in for the file on disk, failing the way the file service would. */
    protected contentOf(uri: URI): string {
        if (this.readFails) {
            throw new FileOperationError(`${uri} is too large`, FileOperationResult.FILE_TOO_LARGE);
        }
        const content = this.contents.get(uri.toString());
        if (content === undefined) {
            throw new FileOperationError(`${uri} does not exist`, FileOperationResult.FILE_NOT_FOUND);
        }
        const during = this.duringNextRead;
        this.duringNextRead = undefined;
        during?.();
        return content;
    }

    /** Records what the agent saw, as `getFileContent` does: the open document's text, else the file. */
    agentRead(uri = FILE, sessionId = SESSION): Promise<void> {
        const document = this.documents.get(uri.toString());
        return this.recordRead(sessionId, uri, document ? document.getText() : this.contents.get(uri.toString()));
    }

    /** Opens `uri` in an editor showing its current content, which then only changes when synced or typed into. */
    openEditor(uri = FILE): TestDocument {
        const document = new TestDocument(() => this.contentOf(uri), this.contentOf(uri));
        this.documents.set(uri.toString(), document);
        return document;
    }

    /** Changes the file on disk before the file watcher reports it, if it ever does. */
    somebodyElseChangesUnnoticed(content: string, uri = FILE): void {
        this.contents.set(uri.toString(), content);
    }

    /** Changes content behind the agent's back and notifies the tracker, as the workspace would. */
    somebodyElseChanges(content: string, uri = FILE): void {
        this.contents.set(uri.toString(), content);
        this.fileChanged(uri);
    }

    somebodyElseDeletes(uri = FILE): void {
        this.contents.delete(uri.toString());
        this.fileChanged(uri);
    }

    fileChanged(...uris: URI[]): void {
        this.fileChangeEmitter.fire(new FileChangesEvent(uris.map(resource => ({ resource, type: FileChangeType.UPDATED }))));
    }

    documentChanged(uri = FILE): void {
        this.documentChangeEmitter.fire(uri.toString());
    }
}

/** An open editor document: holds its own text, synced from the file only on request, as `MonacoEditorModel` does. */
class TestDocument {
    dirty = false;
    valid = true;
    syncs = 0;
    /** Replaces the outcome of a sync, which then leaves the text as it is. */
    syncResult?: () => Promise<boolean>;
    constructor(protected readonly readFile: () => string, protected text: string) { }

    getText(): string {
        return this.text;
    }

    getEncoding(): string | undefined {
        return undefined;
    }

    /** The user types into the document, leaving unsaved changes. */
    type(text: string): void {
        this.text = text;
        this.dirty = true;
    }

    /** Like `MonacoEditorModel.sync`: takes the file's content unless there are unsaved changes, and never rejects. */
    async sync(): Promise<boolean> {
        this.syncs++;
        if (this.syncResult) {
            return this.syncResult();
        }
        if (!this.dirty) {
            this.text = this.readFile();
        }
        return true;
    }
}

describe('FileReadTrackerImpl', () => {

    it('reports a file that changed after it was read', async () => {
        const tracker = new TestFileReadTracker();
        await tracker.agentRead();

        tracker.somebodyElseChanges('changed');

        expect(await tracker.getChangedFiles(SESSION)).to.deep.equal([FILE_LABEL]);
        expect(await tracker.isStale(SESSION, FILE)).to.be.true;
    });

    it('reports a file whose unsaved document changed', async () => {
        const tracker = new TestFileReadTracker();
        await tracker.agentRead();

        tracker.contents.set(FILE.toString(), 'the user typed something');
        tracker.documentChanged();

        expect(await tracker.getChangedFiles(SESSION)).to.deep.equal([FILE_LABEL]);
    });

    it('keeps reporting a change until the file is read again', async () => {
        const tracker = new TestFileReadTracker();
        await tracker.agentRead();
        tracker.somebodyElseChanges('changed');
        expect(await tracker.getChangedFiles(SESSION)).to.have.lengthOf(1);
        expect(await tracker.getChangedFiles(SESSION)).to.have.lengthOf(1);

        await tracker.agentRead();

        expect(await tracker.getChangedFiles(SESSION)).to.be.empty;
        expect(await tracker.isStale(SESSION, FILE)).to.be.false;
    });

    it('ignores files that were never read', async () => {
        const tracker = new TestFileReadTracker();

        tracker.somebodyElseChanges('changed');

        expect(await tracker.getChangedFiles(SESSION)).to.be.empty;
        expect(await tracker.isStale(SESSION, FILE)).to.be.false;
    });

    it('ignores a change that left the content untouched', async () => {
        const tracker = new TestFileReadTracker();
        await tracker.agentRead();

        // e.g. saving an unmodified document, or a formatter that had nothing to do
        tracker.fileChanged(FILE);

        expect(await tracker.getChangedFiles(SESSION)).to.be.empty;
        expect(await tracker.isStale(SESSION, FILE)).to.be.false;
    });

    it('stops reporting once an edit is undone', async () => {
        const tracker = new TestFileReadTracker();
        await tracker.agentRead();
        tracker.somebodyElseChanges('changed');
        expect(await tracker.getChangedFiles(SESSION)).to.have.lengthOf(1);

        tracker.somebodyElseChanges('original');

        expect(await tracker.getChangedFiles(SESSION)).to.be.empty;
    });

    it('reports a deleted file once, then forgets it and allows writing it', async () => {
        const tracker = new TestFileReadTracker();
        await tracker.agentRead();

        tracker.somebodyElseDeletes();

        expect(await tracker.getChangedFiles(SESSION)).to.deep.equal([FILE_LABEL]);
        expect(await tracker.getChangedFiles(SESSION)).to.be.empty;
        expect(await tracker.isStale(SESSION, FILE)).to.be.false;
    });

    it('forgets a file that no longer exists when it is recorded', async () => {
        const tracker = new TestFileReadTracker();
        await tracker.agentRead();
        tracker.somebodyElseDeletes();

        // as the change set element does after applying a deletion
        await tracker.recordRead(SESSION, FILE);

        expect(await tracker.getChangedFiles(SESSION)).to.be.empty;
    });

    it('keeps reporting a file it cannot read, and does not allow overwriting it', async () => {
        const tracker = new TestFileReadTracker();
        await tracker.agentRead();
        tracker.fileChanged(FILE);
        tracker.readFails = true;

        expect(await tracker.getChangedFiles(SESSION)).to.deep.equal([FILE_LABEL]);
        expect(await tracker.getChangedFiles(SESSION)).to.deep.equal([FILE_LABEL]);
        expect(await tracker.isStale(SESSION, FILE)).to.be.true;
    });

    it('allows writing a file it can no longer read when no change was reported, as reading it again would not help', async () => {
        const tracker = new TestFileReadTracker();
        await tracker.agentRead();
        tracker.readFails = true;

        expect(await tracker.isStale(SESSION, FILE)).to.be.false;
        expect(await tracker.getChangedFiles(SESSION)).to.be.empty;
    });

    it('reports a change made while the read recording it was still in flight', async () => {
        const tracker = new TestFileReadTracker();
        tracker.duringNextRead = () => {
            tracker.contents.set(FILE.toString(), 'the user typed something');
            tracker.documentChanged();
        };

        // no content handed in, so the tracker reads it itself
        await tracker.recordRead(SESSION, FILE);

        expect(await tracker.getChangedFiles(SESSION)).to.deep.equal([FILE_LABEL]);
        expect(await tracker.isStale(SESSION, FILE)).to.be.true;
    });

    it('records nothing when the content cannot be read', async () => {
        const tracker = new TestFileReadTracker();
        tracker.readFails = true;

        await tracker.recordRead(SESSION, FILE);

        expect(await tracker.getChangedFiles(SESSION)).to.be.empty;
    });

    it('treats a write by another session as an external change', async () => {
        const tracker = new TestFileReadTracker();
        await tracker.agentRead();
        await tracker.agentRead(FILE, OTHER_SESSION);

        tracker.somebodyElseChanges('written by the other session');
        await tracker.recordRead(OTHER_SESSION, FILE);

        expect(await tracker.getChangedFiles(OTHER_SESSION)).to.be.empty;
        expect(await tracker.getChangedFiles(SESSION)).to.deep.equal([FILE_LABEL]);
    });

    it('compares a file the read tools decode as UTF-16, not as UTF-8', async () => {
        const tracker = new TestFileReadTracker();
        tracker.encoding = 'utf16le'; // as a Windows-written `.ps1` is stored
        await tracker.agentRead();

        tracker.fileChanged(FILE);

        expect(await tracker.getChangedFiles(SESSION)).to.be.empty;
    });

    describe('a change the file watcher has not reported yet', () => {

        it('does not allow overwriting a file changed on disk before the change is reported', async () => {
            const tracker = new TestFileReadTracker();
            await tracker.agentRead();

            tracker.somebodyElseChangesUnnoticed('a script appended a line');

            expect(await tracker.isStale(SESSION, FILE)).to.be.true;
        });

        it('allows writing a file that is unchanged, without any change reported', async () => {
            const tracker = new TestFileReadTracker();
            await tracker.agentRead();

            expect(await tracker.isStale(SESSION, FILE)).to.be.false;
        });

        it('keeps reporting a change found by a write check until the file is read again', async () => {
            const tracker = new TestFileReadTracker();
            await tracker.agentRead();
            tracker.somebodyElseChangesUnnoticed('a script appended a line');
            expect(await tracker.isStale(SESSION, FILE)).to.be.true;

            // the agent hears of it, and the loop guard can name it, as for a change the watcher reported
            expect(await tracker.getChangedFiles(SESSION)).to.deep.equal([FILE_LABEL]);
            expect(await tracker.forceRefresh(SESSION, FILE)).to.deep.equal([FILE_LABEL]);
            expect(await tracker.isStale(SESSION, FILE)).to.be.true;

            await tracker.agentRead();
            expect(await tracker.isStale(SESSION, FILE)).to.be.false;
            expect(await tracker.getChangedFiles(SESSION)).to.be.empty;
        });

        it('allows writing while the read recording the file is still in flight', async () => {
            const tracker = new TestFileReadTracker();
            let isStale: Promise<boolean> | undefined;
            tracker.duringNextRead = () => isStale = tracker.isStale(SESSION, FILE);

            // no content handed in, so the tracker reads it itself
            await tracker.recordRead(SESSION, FILE);

            expect(await isStale).to.be.false;
        });
    });

    describe('a file open in an editor', () => {

        it('does not allow overwriting a file whose editor has not picked up a change on disk yet', async () => {
            const tracker = new TestFileReadTracker();
            const document = tracker.openEditor();
            await tracker.agentRead();

            tracker.somebodyElseChanges('a script appended a line');

            expect(await tracker.isStale(SESSION, FILE)).to.be.true;
            // the editor shows the file as it is now, so the agent's next read sees the change
            expect(document.getText()).to.equal('a script appended a line');
            await tracker.agentRead();
            expect(await tracker.isStale(SESSION, FILE)).to.be.false;
        });

        it('does not allow overwriting a change neither the watcher nor the editor has noticed yet', async () => {
            const tracker = new TestFileReadTracker();
            tracker.openEditor();
            await tracker.agentRead();

            tracker.somebodyElseChangesUnnoticed('a script appended a line');

            expect(await tracker.isStale(SESSION, FILE)).to.be.true;
        });

        it('allows writing a file whose editor and disk are unchanged, without syncing the editor', async () => {
            const tracker = new TestFileReadTracker();
            const document = tracker.openEditor();
            await tracker.agentRead();

            expect(await tracker.isStale(SESSION, FILE)).to.be.false;
            expect(document.syncs).to.equal(0);
        });

        it('does not sync an editor whose file can no longer be read as text, which would ask the user', async () => {
            const tracker = new TestFileReadTracker();
            const document = tracker.openEditor();
            await tracker.agentRead();

            tracker.readFails = true;
            tracker.fileChanged(FILE);

            expect(await tracker.isStale(SESSION, FILE)).to.be.true;
            expect(document.syncs).to.equal(0);
            await tracker.agentRead();
            expect(await tracker.isStale(SESSION, FILE)).to.be.false;
        });

        /** An editor still showing what the agent saw, although the file changed, as syncing it ends in `syncResult`. */
        async function outdatedEditor(syncResult: (document: TestDocument) => Promise<boolean>): Promise<{ tracker: TestFileReadTracker, document: TestDocument }> {
            const tracker = new TestFileReadTracker();
            const document = tracker.openEditor();
            await tracker.agentRead();
            tracker.somebodyElseChangesUnnoticed('a script appended a line');
            document.syncResult = () => syncResult(document);
            return { tracker, document };
        }

        it('does not allow overwriting when the sync is abandoned, until it succeeds and the file is read again', async () => {
            const { tracker, document } = await outdatedEditor(async () => false);

            expect(await tracker.isStale(SESSION, FILE)).to.be.true;
            expect(await tracker.getChangedFiles(SESSION)).to.deep.equal([FILE_LABEL]);

            document.syncResult = undefined;
            expect(await tracker.isStale(SESSION, FILE)).to.be.true;
            await tracker.agentRead();
            expect(await tracker.isStale(SESSION, FILE)).to.be.false;
        });

        it('does not wait for a file that keeps changing, and does not allow overwriting it', async () => {
            const { tracker } = await outdatedEditor(() => new Promise(() => { }));

            expect(await tracker.isStale(SESSION, FILE)).to.be.true;
            expect(await tracker.getChangedFiles(SESSION)).to.deep.equal([FILE_LABEL]);
        });

        it('does not allow overwriting when the editor failed to load the file', async () => {
            const { tracker } = await outdatedEditor(async document => {
                document.valid = false;
                return true;
            });

            expect(await tracker.isStale(SESSION, FILE)).to.be.true;
        });

        it('compares unsaved changes as they are, without taking the file on disk', async () => {
            const tracker = new TestFileReadTracker();
            const document = tracker.openEditor();
            document.type('the user typed something');
            await tracker.agentRead();

            tracker.somebodyElseChanges('a script appended a line');

            // the unsaved text is what the agent saw and what a write would replace
            expect(await tracker.isStale(SESSION, FILE)).to.be.false;
            expect(document.getText()).to.equal('the user typed something');
            expect(document.syncs).to.equal(0);
        });
    });

    describe('naming changed files', () => {

        /** How the notice names `file` after it changed, in a workspace with the given extra roots. */
        async function nameOf(file: URI, ...extraRoots: URI[]): Promise<string[]> {
            const tracker = new TestFileReadTracker();
            tracker.roots.push(...extraRoots);
            tracker.contents.set(file.toString(), 'original');
            await tracker.agentRead(file);
            tracker.somebodyElseChanges('changed', file);
            return tracker.getChangedFiles(SESSION);
        }

        it('names a file by the root it is in', async () => {
            expect(await nameOf(new URI('file:///elsewhere/lib/b.ts'), new URI('file:///elsewhere/lib'))).to.deep.equal(['lib/b.ts']);
        });

        it('names a file by its root when that root is listed twice', async () => {
            expect(await nameOf(FILE, ROOT)).to.deep.equal([FILE_LABEL]);
        });

        it('names a file by the unique root name when two roots share a basename', async () => {
            const elsewhere = new URI('file:///elsewhere/workspace');
            expect(await nameOf(FILE, elsewhere)).to.deep.equal([FILE_LABEL]);
            expect(await nameOf(elsewhere.resolve('a.ts'), elsewhere)).to.deep.equal(['elsewhere/workspace/a.ts']);
        });

        it('names a file by uri when it is outside every root', async () => {
            expect(await nameOf(new URI('file:///etc/hosts'))).to.deep.equal(['file:///etc/hosts']);
        });
    });

    it('evicts the least recently recorded file beyond the per-session limit', async () => {
        const tracker = new TestFileReadTracker();
        const files = ['a', 'b', 'c'].map(name => new URI(`file:///workspace/${name}.ts`));
        for (const uri of files) {
            tracker.contents.set(uri.toString(), 'original');
            await tracker.agentRead(uri);
        }

        files.forEach(uri => tracker.somebodyElseChanges('changed', uri));

        expect(await tracker.getChangedFiles(SESSION)).to.deep.equal(['workspace/b.ts', 'workspace/c.ts']);
    });

    describe('forceRefresh', () => {

        it('reports a stale file but keeps it protected until it is actually re-read', async () => {
            const tracker = new TestFileReadTracker();
            await tracker.agentRead();
            tracker.somebodyElseChanges('changed');
            expect(await tracker.isStale(SESSION, FILE)).to.be.true;

            const stale = await tracker.forceRefresh(SESSION);

            // the file is surfaced, but protection is preserved: it is still stale until a genuine read
            expect(stale).to.deep.equal([FILE_LABEL]);
            expect(await tracker.isStale(SESSION, FILE)).to.be.true;
            expect(await tracker.getChangedFiles(SESSION)).to.deep.equal([FILE_LABEL]);

            // only a real agent read clears the protection
            await tracker.agentRead();
            expect(await tracker.isStale(SESSION, FILE)).to.be.false;
        });

        it('checks only the given file when a uri is passed', async () => {
            const tracker = new TestFileReadTracker();
            const other = ROOT.resolve('b.ts');
            tracker.contents.set(other.toString(), 'original');
            await tracker.agentRead();
            await tracker.agentRead(other);
            tracker.somebodyElseChanges('changed', FILE);
            tracker.somebodyElseChanges('changed', other);

            const stale = await tracker.forceRefresh(SESSION, FILE);

            expect(stale).to.deep.equal([FILE_LABEL]);
            // both stay protected; the un-asked file is untouched
            expect(await tracker.isStale(SESSION, FILE)).to.be.true;
            expect(await tracker.isStale(SESSION, other)).to.be.true;
        });

        it('returns nothing for a session that was never tracked', async () => {
            const tracker = new TestFileReadTracker();
            expect(await tracker.forceRefresh('unknown-session')).to.be.empty;
        });

        it('ignores files that are not currently flagged as stale', async () => {
            const tracker = new TestFileReadTracker();
            await tracker.agentRead();

            expect(await tracker.forceRefresh(SESSION)).to.be.empty;
        });

        it('reports a stale file that has since been deleted, then forgets it', async () => {
            const tracker = new TestFileReadTracker();
            await tracker.agentRead();
            tracker.somebodyElseDeletes();

            const stale = await tracker.forceRefresh(SESSION);

            expect(stale).to.deep.equal([FILE_LABEL]);
            expect(await tracker.getChangedFiles(SESSION)).to.be.empty;
        });
    });

    it('keeps a re-read file tracked, evicting the one untouched for longest', async () => {
        const tracker = new TestFileReadTracker();
        const [a, b, c] = ['a', 'b', 'c'].map(name => new URI(`file:///workspace/${name}.ts`));
        [a, b, c].forEach(uri => tracker.contents.set(uri.toString(), 'original'));
        await tracker.agentRead(a);
        await tracker.agentRead(b);
        await tracker.agentRead(a);
        await tracker.agentRead(c);

        tracker.somebodyElseChanges('changed', a);
        tracker.somebodyElseChanges('changed', b);

        expect(await tracker.getChangedFiles(SESSION)).to.deep.equal(['workspace/a.ts']);
    });
});
