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

import { expect } from 'chai';
import URI from '@theia/core/lib/common/uri';
import { Emitter } from '@theia/core/lib/common/event';
import { Resource } from '@theia/core/lib/common/resource';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { StandaloneServices } from '@theia/monaco-editor-core/esm/vs/editor/standalone/browser/standaloneServices.js';
import { IInstantiationService } from '@theia/monaco-editor-core/esm/vs/platform/instantiation/common/instantiation.js';
import type { MonacoEditorModel as MonacoEditorModelType } from './monaco-editor-model.js';
import type { MonacoToProtocolConverter as MonacoToProtocolConverterType } from './monaco-to-protocol-converter.js';
import type { ProtocolToMonacoConverter as ProtocolToMonacoConverterType } from './protocol-to-monaco-converter.js';

disableJSDOM();

describe('MonacoEditorModel', () => {
    let MonacoEditorModel: typeof MonacoEditorModelType;
    let MonacoToProtocolConverter: typeof MonacoToProtocolConverterType;
    let ProtocolToMonacoConverter: typeof ProtocolToMonacoConverterType;

    before(async () => {
        disableJSDOM = enableJSDOM();
        StandaloneServices.get(IInstantiationService);
        ({ MonacoEditorModel } = await import('./monaco-editor-model.js'));
        ({ MonacoToProtocolConverter } = await import('./monaco-to-protocol-converter.js'));
        ({ ProtocolToMonacoConverter } = await import('./protocol-to-monaco-converter.js'));
    });
    after(() => disableJSDOM());

    let files = 0;

    class SlowResource implements Resource {
        readonly uri = new URI(`file:///workspace/notes-${++files}.txt`);
        content = '';
        writing?: Deferred<void>;
        readonly writeStarted = new Deferred<void>();
        /** Holds reads until resolved; `readStarted` resolves once one waits on it. */
        reading?: Deferred<void>;
        readStarted = new Deferred<void>();

        async readContents(): Promise<string> {
            const content = this.content;
            const reading = this.reading;
            if (reading) {
                this.readStarted.resolve();
                await reading.promise;
            }
            return content;
        }

        /** Holds the reads that start from now on, until the returned deferred is resolved. */
        holdReads(): Deferred<void> {
            this.readStarted = new Deferred<void>();
            return this.reading = new Deferred<void>();
        }

        async saveContents(content: string): Promise<void> {
            this.writeStarted.resolve();
            await this.writing?.promise;
            this.content = content;
        }

        dispose(): void { }
    }

    async function createModel(resource: SlowResource): Promise<MonacoEditorModelType> {
        const model = new MonacoEditorModel(resource, new MonacoToProtocolConverter(), new ProtocolToMonacoConverter());
        await model.load();
        return model;
    }

    function type(model: MonacoEditorModelType, text: string): void {
        const end = model.textEditorModel.getFullModelRange().getEndPosition();
        model.textEditorModel.pushEditOperations([], [{
            range: { startLineNumber: end.lineNumber, startColumn: end.column, endLineNumber: end.lineNumber, endColumn: end.column },
            text
        }], () => []);
        model.textEditorModel.pushStackElement();
    }

    it('stays dirty when edited while a save is being written, and the next save writes the edit', async () => {
        const resource = new SlowResource();
        const model = await createModel(resource);
        let saves = 0;
        model.onDidSaveModel(() => saves++);
        type(model, 'a');
        resource.writing = new Deferred<void>();

        const saving = model.save();
        await resource.writeStarted.promise;
        type(model, 'b');
        resource.writing.resolve();
        await saving;

        expect(resource.content).to.equal('a');
        expect(model.dirty).to.be.true;
        expect(saves).to.equal(1);

        await model.save();

        expect(resource.content).to.equal('ab');
        expect(model.dirty).to.be.false;
        model.dispose();
    });

    it('is clean after a save when nothing changed during it', async () => {
        const resource = new SlowResource();
        const model = await createModel(resource);
        type(model, 'a');

        await model.save();

        expect(resource.content).to.equal('a');
        expect(model.dirty).to.be.false;
        model.dispose();
    });

    it('is clean again when an edit made during the save is undone', async () => {
        const resource = new SlowResource();
        const model = await createModel(resource);
        type(model, 'a');
        resource.writing = new Deferred<void>();

        const saving = model.save();
        await resource.writeStarted.promise;
        type(model, 'b');
        resource.writing.resolve();
        await saving;
        model.textEditorModel.undo();

        expect(model.textEditorModel.getValue()).to.equal('a');
        expect(model.dirty).to.be.false;
        model.dispose();
    });

    it('is clean after a revert during the save, which cancels it', async () => {
        const resource = new SlowResource();
        const model = await createModel(resource);
        let saves = 0;
        model.onDidSaveModel(() => saves++);
        type(model, 'a');
        resource.writing = new Deferred<void>();

        const saving = model.save();
        await resource.writeStarted.promise;
        type(model, 'b');
        const reverting = model.revert();
        resource.writing.resolve();
        await Promise.all([saving, reverting]);

        expect(model.textEditorModel.getValue()).to.equal('a');
        expect(model.dirty).to.be.false;
        expect(saves).to.equal(0);
        model.dispose();
    });

    describe('sync', () => {

        it('resolves once the model is synced when a later sync cancels it', async () => {
            const resource = new SlowResource();
            resource.content = 'one';
            const model = await createModel(resource);
            resource.content = 'one\ntwo';
            resource.reading = new Deferred<void>();

            const first = model.sync();
            await resource.readStarted.promise;
            // as the file resource does when the file watcher reports the change
            const second = model.sync();
            resource.reading.resolve();

            expect(await first).to.be.true;
            expect(model.textEditorModel.getValue()).to.equal('one\ntwo');
            await second;
            model.dispose();
        });

        it('reverts when a sync starts during the revert', async () => {
            const resource = new SlowResource();
            resource.content = 'one';
            const model = await createModel(resource);
            type(model, 'x');
            resource.reading = new Deferred<void>();

            const reverting = model.revert();
            await resource.readStarted.promise;
            const syncing = model.sync();
            resource.reading.resolve();
            await reverting;

            expect(model.textEditorModel.getValue()).to.equal('one');
            expect(model.dirty).to.be.false;
            await syncing;
            model.dispose();
        });

        it('waits for as long as the resource keeps changing', async () => {
            const resource = new SlowResource();
            resource.content = 'one';
            const model = await createModel(resource);
            resource.content = 'one\ntwo';
            const firstRead = resource.holdReads();

            let resolved = false;
            const first = model.sync().finally(() => resolved = true);
            await resource.readStarted.promise;
            // the resource changes again before the read completes
            resource.content = 'one\ntwo\nthree';
            const secondRead = resource.holdReads();
            const second = model.sync();
            firstRead.resolve();
            await resource.readStarted.promise;

            expect(resolved).to.be.false;
            expect(model.textEditorModel.getValue()).to.equal('one');
            secondRead.resolve();
            expect(await first).to.be.true;
            expect(model.textEditorModel.getValue()).to.equal('one\ntwo\nthree');
            expect(await second).to.be.true;
            model.dispose();
        });

        it('waits for the later sync when it was skipped for it', async () => {
            const resource = new SlowResource();
            resource.content = 'one';
            const model = await createModel(resource);
            const read = resource.holdReads();

            const running = model.sync();
            await resource.readStarted.promise;
            const skipped = model.sync();
            resource.content = 'one\ntwo';
            const latest = model.sync();
            read.resolve();

            expect(await skipped).to.be.true;
            expect(model.textEditorModel.getValue()).to.equal('one\ntwo');
            await Promise.all([running, latest]);
            model.dispose();
        });

        it('keeps text appended to the model while a resource backed by the model is read', async () => {
            // as the output channels do
            class ModelBackedResource extends SlowResource {
                model?: MonacoEditorModelType;
                readonly onDidChangeContentsEmitter = new Emitter<void>();
                readonly onDidChangeContents = this.onDidChangeContentsEmitter.event;
                override async readContents(): Promise<string> {
                    this.content = this.model?.textEditorModel.getValue() ?? this.content;
                    return super.readContents();
                }
            }
            class NeverDirtyModel extends MonacoEditorModel {
                protected override setDirty(): void { }
            }
            const resource = new ModelBackedResource();
            resource.content = 'one';
            const model = new NeverDirtyModel(resource, new MonacoToProtocolConverter(), new ProtocolToMonacoConverter());
            await model.load();
            resource.model = model;
            model.textEditorModel.onDidChangeContent(() => resource.onDidChangeContentsEmitter.fire());
            const read = resource.holdReads();

            const syncing = model.sync();
            await resource.readStarted.promise;
            type(model, '\ntwo');
            read.resolve();
            const synced = await syncing;

            expect(model.textEditorModel.getValue()).to.equal('one\ntwo');
            expect(synced).to.be.true;
            model.dispose();
        });

        it('resolves to false when the model is edited meanwhile, and keeps the edit', async () => {
            const resource = new SlowResource();
            resource.content = 'one';
            const model = await createModel(resource);
            resource.content = 'one\ntwo';
            const read = resource.holdReads();

            const syncing = model.sync();
            await resource.readStarted.promise;
            type(model, 'x');
            read.resolve();

            expect(await syncing).to.be.false;
            // runs after the abandoned sync
            await model.sync();
            expect(model.textEditorModel.getValue()).to.equal('onex');
            expect(model.dirty).to.be.true;
            model.dispose();
        });

        it('resolves to false when the model is disposed during a read that never settles', async () => {
            const resource = new SlowResource();
            const model = await createModel(resource);
            resource.holdReads();

            const superseded = model.sync();
            await resource.readStarted.promise;
            const latest = model.sync();
            model.dispose();

            expect(await superseded).to.be.false;
            expect(await latest).to.be.false;
            expect(await model.sync()).to.be.false;
        });
    });
});
