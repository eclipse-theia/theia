// *****************************************************************************
// Copyright (C) 2026 EclipseSource and others.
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

import { Container, inject, injectable, interfaces, named, unmanaged } from '@theia/core/shared/inversify';
import { Disposable, ILogger, URI } from '@theia/core';
import { EditorPreferences } from '@theia/editor/lib/common/editor-preferences';
import * as monaco from '@theia/monaco-editor-core';
import { MonacoEditorModel } from '@theia/monaco/lib/browser/monaco-editor-model';
import { MonacoTextModelService } from '@theia/monaco/lib/browser/monaco-text-model-service';
import { Emitter as MonacoEmitter, IValueWithChangeEvent } from '@theia/monaco-editor-core/esm/vs/base/common/event.js';
import { DisposableStore } from '@theia/monaco-editor-core/esm/vs/base/common/lifecycle.js';
import { DiffItemSource, IDocumentDiffItem, IMultiDiffEditorModel } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/multiDiffEditor/model.js';
import { RefCounted } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/diffEditor/utils.js';
import { MultiDiffEditor, MultiDiffEditorData, MultiDiffEditorUri } from './multi-diff-editor.js';
import { MultiDiffEditorResourcePair, MultiDiffEditorUriData } from './multi-diff-editor-uri.js';

@injectable()
export class MultiDiffEditorWidgetFactory {

    @inject(MonacoTextModelService)
    protected readonly textModelService: MonacoTextModelService;

    @inject(ILogger) @named('scm:MultiDiffEditorWidgetFactory')
    protected readonly logger: ILogger;

    @inject(EditorPreferences)
    protected readonly editorPreferences: EditorPreferences;

    constructor(
        @unmanaged() protected readonly container: interfaces.Container,
    ) { }

    createMultiDiffEditor(uri: URI): MultiDiffEditor {
        const data = MultiDiffEditorUri.decode(uri);
        const editor = this.instantiateMultiDiffEditor(data);

        const modelStore = new DisposableStore();
        const documentsChangeEmitter = modelStore.add(new MonacoEmitter<void>());
        let currentDocuments: readonly RefCounted<IDocumentDiffItem>[] | 'loading' = 'loading';

        const documents: IValueWithChangeEvent<readonly RefCounted<IDocumentDiffItem>[] | 'loading'> = {
            get value(): readonly RefCounted<IDocumentDiffItem>[] | 'loading' {
                return currentDocuments;
            },
            onDidChange: documentsChangeEmitter.event
        };

        const model: IMultiDiffEditorModel = { documents };
        let disposed = false;
        const modelDisposable = Disposable.create(() => {
            disposed = true;
            modelStore.dispose();
        });
        editor.setModel(model, modelDisposable);

        this.resolveDiffItems(data.resources, modelStore).then(({ items, modifiedModels }) => {
            if (!disposed) {
                editor.setSaveables(modifiedModels);
                currentDocuments = items;
                documentsChangeEmitter.fire();
            }
        }, error => {
            this.logger.error('Failed to load multi-diff editor models', error);
            if (!disposed) {
                currentDocuments = [];
                documentsChangeEmitter.fire();
            }
        });

        return editor;
    }

    protected instantiateMultiDiffEditor(data: MultiDiffEditorUriData): MultiDiffEditor {
        const child = new Container({ defaultScope: 'Singleton' });
        child.parent = this.container;
        child.bind(MultiDiffEditorData).toConstantValue(data);
        child.bind(MultiDiffEditor).toSelf();
        return child.get(MultiDiffEditor);
    }

    private async resolveDiffItems(
        resources: readonly MultiDiffEditorResourcePair[],
        store: DisposableStore
    ): Promise<{ items: readonly RefCounted<IDocumentDiffItem>[]; modifiedModels: MonacoEditorModel[] }> {
        const modifiedModels: MonacoEditorModel[] = [];
        const rawItems = await Promise.all(resources.map(async resource => {
            if (store.isDisposed) {
                return undefined;
            }
            const itemStore = new DisposableStore();
            store.add(itemStore);

            const [originalRef, modifiedRef] = await Promise.all([
                this.tryCreateModelReference(resource.originalUri, itemStore),
                this.tryCreateModelReference(resource.modifiedUri, itemStore)
            ]);

            if (store.isDisposed || itemStore.isDisposed) {
                itemStore.dispose();
                return undefined;
            }
            if (modifiedRef) {
                modifiedModels.push(modifiedRef.object);
            }

            const optionsEmitter = itemStore.add(new MonacoEmitter<void>());
            const prefDisposable = this.editorPreferences.onPreferenceChanged(() => optionsEmitter.fire());
            itemStore.add({ dispose: () => prefDisposable.dispose() });

            const diffItem: IDocumentDiffItem = {
                original: originalRef
                    ? new DiffItemSource(originalRef.object.textEditorModel.uri, originalRef.object.textEditorModel)
                    : undefined,
                modified: modifiedRef
                    ? new DiffItemSource(modifiedRef.object.textEditorModel.uri, modifiedRef.object.textEditorModel)
                    : undefined,
                get options(): IDocumentDiffItem['options'] {
                    return factoryCreateOptions(originalRef?.object, modifiedRef?.object);
                },
                onOptionsDidChange: optionsEmitter.event
            };
            return RefCounted.createOfNonDisposable(diffItem, itemStore);
        }));
        const factoryCreateOptions = (original?: MonacoEditorModel, modified?: MonacoEditorModel): IDocumentDiffItem['options'] =>
            this.createDiffOptions(original, modified);
        const items = rawItems.filter((item): item is RefCounted<IDocumentDiffItem> => item !== undefined);
        return { items, modifiedModels };
    }

    private createDiffOptions(original?: MonacoEditorModel, modified?: MonacoEditorModel): IDocumentDiffItem['options'] {
        const options: Record<string, unknown> = {
            minimap: { enabled: false },
            folding: false,
            codeLens: false,
            stickyScroll: { enabled: false }
        };
        const uri = modified?.uri;
        const overrideIdentifier = modified?.languageId;
        for (const preferenceName of Object.keys(this.editorPreferences)) {
            if (preferenceName.startsWith('editor.') || preferenceName.startsWith('diffEditor.')) {
                const key = preferenceName.slice(preferenceName.indexOf('.') + 1);
                const value = (this.editorPreferences as unknown as {
                    get(spec: { preferenceName: string; overrideIdentifier?: string }, defaultValue?: unknown, resourceUri?: string): unknown;
                }).get({ preferenceName, overrideIdentifier }, undefined, uri);
                const parts = key.split('.');
                let target = options;
                for (let i = 0; i < parts.length - 1; i++) {
                    const part = parts[i];
                    if (typeof target[part] !== 'object' || target[part] === undefined) {
                        target[part] = {};
                    }
                    target = target[part] as Record<string, unknown>;
                }
                target[parts[parts.length - 1]] = value;
            }
        }
        options.readOnly = modified ? Boolean(modified.readOnly) : true;
        options.originalEditable = original ? !original.readOnly : false;
        return options as IDocumentDiffItem['options'];
    }

    private async tryCreateModelReference(
        uri: URI,
        store: DisposableStore
    ): Promise<Awaited<ReturnType<MonacoTextModelService['createModelReference']>> | undefined> {
        try {
            const ref = await this.textModelService.createModelReference(monaco.Uri.parse(uri.toString()));
            if (store.isDisposed) {
                ref.dispose();
                return undefined;
            }
            store.add(ref);
            return ref;
        } catch (error) {
            this.logger.error(`Failed to load model for ${uri.toString()}`, error);
            return undefined;
        }
    }
}
