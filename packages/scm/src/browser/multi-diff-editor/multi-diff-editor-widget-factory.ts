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

import { inject, injectable, named } from '@theia/core/shared/inversify';
import { deepClone, Disposable, ILogger, URI } from '@theia/core';
import { MarkdownString } from '@theia/core/lib/common/markdown-rendering';
import { EditorPreferences } from '@theia/editor/lib/common/editor-preferences';
import * as monaco from '@theia/monaco-editor-core';
import { MonacoEditorModel } from '@theia/monaco/lib/browser/monaco-editor-model';
import { MonacoTextModelService } from '@theia/monaco/lib/browser/monaco-text-model-service';
import { Emitter as MonacoEmitter, IValueWithChangeEvent } from '@theia/monaco-editor-core/esm/vs/base/common/event.js';
import { DisposableStore } from '@theia/monaco-editor-core/esm/vs/base/common/lifecycle.js';
import { DiffItemSource, IDocumentDiffItem, IMultiDiffEditorModel } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/multiDiffEditor/model.js';
import { RefCounted } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/diffEditor/utils.js';
import { MultiDiffEditor, MultiDiffEditorUri } from './multi-diff-editor.js';
import { MultiDiffEditorResourcePair, MultiDiffEditorUriData } from './multi-diff-editor-uri.js';

export const MultiDiffEditorCreator = Symbol('MultiDiffEditorCreator');

const MAX_CONCURRENT_MODEL_LOADS = 6;
const MODEL_LOAD_TIMEOUT_MS = 10_000;

interface ResolvedModelResult {
    uri: monaco.Uri;
    model?: MonacoEditorModel;
}

@injectable()
export class MultiDiffEditorWidgetFactory {

    @inject(MonacoTextModelService)
    protected readonly textModelService: MonacoTextModelService;

    @inject(ILogger) @named('scm:MultiDiffEditorWidgetFactory')
    protected readonly logger: ILogger;

    @inject(EditorPreferences)
    protected readonly editorPreferences: EditorPreferences;

    @inject(MultiDiffEditorCreator)
    protected readonly createEditor: (data: MultiDiffEditorUriData) => MultiDiffEditor;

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

        this.loadDiffItemsIncrementally(data.resources, modelStore, (items, newModifiedModels) => {
            if (!disposed) {
                for (const modifiedModel of newModifiedModels) {
                    editor.addSaveable(modifiedModel);
                }
                currentDocuments = items;
                documentsChangeEmitter.fire();
            }
        }).catch(error => {
            this.logger.error('Failed to load multi-diff editor models', error);
            if (!disposed) {
                currentDocuments = [];
                documentsChangeEmitter.fire();
            }
        });

        return editor;
    }

    protected instantiateMultiDiffEditor(data: MultiDiffEditorUriData): MultiDiffEditor {
        return this.createEditor(data);
    }

    private async loadDiffItemsIncrementally(
        resources: readonly MultiDiffEditorResourcePair[],
        store: DisposableStore,
        onUpdate: (items: readonly RefCounted<IDocumentDiffItem>[], newModifiedModels: readonly MonacoEditorModel[]) => void
    ): Promise<void> {
        if (resources.length === 0) {
            onUpdate([], []);
            return;
        }

        const resolved = new Array<boolean>(resources.length).fill(false);
        const resolvedItems: (RefCounted<IDocumentDiffItem> | undefined)[] = new Array(resources.length);
        const resolvedModels: (MonacoEditorModel | undefined)[] = new Array(resources.length);
        const published: RefCounted<IDocumentDiffItem>[] = [];
        let publishedPrefixEnd = 0;
        let nextIndex = 0;

        const worker = async (): Promise<void> => {
            while (nextIndex < resources.length && !store.isDisposed) {
                const index = nextIndex++;
                const result = await this.resolveDiffItem(resources[index], store);
                if (store.isDisposed) {
                    return;
                }
                resolved[index] = true;
                if (result) {
                    resolvedItems[index] = result.item;
                    resolvedModels[index] = result.modifiedModel;
                }

                let prefixAdvanced = false;
                const newModels: MonacoEditorModel[] = [];
                while (publishedPrefixEnd < resources.length && resolved[publishedPrefixEnd]) {
                    const item = resolvedItems[publishedPrefixEnd];
                    if (item) {
                        published.push(item);
                    }
                    const model = resolvedModels[publishedPrefixEnd];
                    if (model) {
                        newModels.push(model);
                    }
                    publishedPrefixEnd++;
                    prefixAdvanced = true;
                }
                if (prefixAdvanced) {
                    onUpdate(published.slice(), newModels);
                }
            }
        };

        const concurrency = Math.min(MAX_CONCURRENT_MODEL_LOADS, resources.length);
        await Promise.all(Array.from({ length: concurrency }, () => worker()));
    }

    private async resolveDiffItem(
        resource: MultiDiffEditorResourcePair,
        store: DisposableStore
    ): Promise<{ item: RefCounted<IDocumentDiffItem>; modifiedModel?: MonacoEditorModel } | undefined> {
        if (store.isDisposed) {
            return undefined;
        }
        const itemStore = new DisposableStore();
        store.add(itemStore);

        const [originalResult, modifiedResult] = await Promise.all([
            this.tryCreateModelReference(resource.originalUri, itemStore),
            this.tryCreateModelReference(resource.modifiedUri, itemStore)
        ]);

        if (store.isDisposed || itemStore.isDisposed) {
            itemStore.dispose();
            return undefined;
        }

        const originalModel = originalResult.model;
        const modifiedModel = modifiedResult.model;

        const optionsEmitter = itemStore.add(new MonacoEmitter<void>());
        let cachedOptions = this.createDiffOptions(modifiedModel);
        const recomputeOptions = (): void => {
            cachedOptions = this.createDiffOptions(modifiedModel);
            optionsEmitter.fire();
        };

        const prefDisposable = this.editorPreferences.onPreferenceChanged(recomputeOptions);
        itemStore.add({ dispose: () => prefDisposable.dispose() });
        if (modifiedModel) {
            const readOnlyDisposable = modifiedModel.onDidChangeReadOnly(recomputeOptions);
            itemStore.add({ dispose: () => readOnlyDisposable.dispose() });
        }

        const diffItem: IDocumentDiffItem = {
            original: new DiffItemSource(originalResult.uri, originalModel?.textEditorModel),
            modified: new DiffItemSource(modifiedResult.uri, modifiedModel?.textEditorModel),
            get options(): IDocumentDiffItem['options'] {
                return cachedOptions;
            },
            onOptionsDidChange: optionsEmitter.event
        };
        return {
            item: RefCounted.createOfNonDisposable(diffItem, itemStore),
            modifiedModel
        };
    }

    private createDiffOptions(modified?: MonacoEditorModel): IDocumentDiffItem['options'] {
        const options: Record<string, unknown> = {};
        const uri = modified?.uri;
        const overrideIdentifier = modified?.languageId;
        for (const preferenceName of Object.keys(this.editorPreferences)) {
            if (preferenceName.startsWith('editor.') || preferenceName.startsWith('diffEditor.')) {
                const key = preferenceName.slice(preferenceName.indexOf('.') + 1);
                const value = deepClone((this.editorPreferences as unknown as {
                    get(spec: { preferenceName: string; overrideIdentifier?: string }, defaultValue?: unknown, resourceUri?: string): unknown;
                }).get({ preferenceName, overrideIdentifier }, undefined, uri));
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
        options.minimap = { enabled: false };
        options.folding = false;
        options.codeLens = false;
        options.stickyScroll = { enabled: false };
        options.readOnly = modified ? Boolean(modified.readOnly) : true;
        options.readOnlyMessage = modified && MarkdownString.is(modified.readOnly) ? modified.readOnly : undefined;
        options.originalEditable = false;
        return options as IDocumentDiffItem['options'];
    }

    protected getModelLoadTimeoutMs(): number {
        return MODEL_LOAD_TIMEOUT_MS;
    }

    private async tryCreateModelReference(
        uri: URI,
        store: DisposableStore
    ): Promise<ResolvedModelResult> {
        const monacoUri = monaco.Uri.parse(uri.toString());
        const timeoutMs = this.getModelLoadTimeoutMs();
        let timedOut = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const refPromise = this.textModelService.createModelReference(monacoUri).then(
                resolvedRef => {
                    if (timedOut || store.isDisposed) {
                        resolvedRef.dispose();
                        return undefined;
                    }
                    return resolvedRef;
                },
                error => {
                    if (!timedOut) {
                        throw error;
                    }
                    return undefined;
                }
            );
            const timeoutPromise = new Promise<undefined>(resolve => {
                timer = setTimeout(() => {
                    timedOut = true;
                    this.logger.warn?.(`Timed out after ${timeoutMs}ms loading model for ${uri.toString()}`);
                    resolve(undefined);
                }, timeoutMs);
                store.add({ dispose: () => clearTimeout(timer) });
            });
            const ref = await Promise.race([refPromise, timeoutPromise]);
            if (!ref) {
                return { uri: monacoUri };
            }
            store.add(ref);
            return {
                uri: ref.object.textEditorModel.uri,
                model: ref.object
            };
        } catch (error) {
            if (!timedOut) {
                this.logger.error(`Failed to load model for ${uri.toString()}`, error);
            }
            return { uri: monacoUri };
        } finally {
            clearTimeout(timer);
        }
    }
}
