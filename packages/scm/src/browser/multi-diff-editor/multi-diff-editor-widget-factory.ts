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

import { Container, interfaces } from '@theia/core/shared/inversify';
import { Disposable, ILogger, URI } from '@theia/core';
import * as monaco from '@theia/monaco-editor-core';
import { MonacoTextModelService } from '@theia/monaco/lib/browser/monaco-text-model-service';
import { Emitter as MonacoEmitter, IValueWithChangeEvent } from '@theia/monaco-editor-core/esm/vs/base/common/event.js';
import { DisposableStore } from '@theia/monaco-editor-core/esm/vs/base/common/lifecycle.js';
import { IDocumentDiffItem, IMultiDiffEditorModel } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/multiDiffEditor/model.js';
import { RefCounted } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/diffEditor/utils.js';
import { MultiDiffEditor, MultiDiffEditorData, MultiDiffEditorUri } from './multi-diff-editor.js';
import { MultiDiffEditorResourcePair, MultiDiffEditorUriData } from './multi-diff-editor-uri.js';

export class MultiDiffEditorWidgetFactory {

    constructor(
        protected readonly container: interfaces.Container,
        protected readonly textModelService = container.get(MonacoTextModelService),
        protected readonly logger = container.get<ILogger>(ILogger),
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

        this.resolveDiffItems(data.resources, modelStore).then(items => {
            if (!disposed) {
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

    protected async resolveDiffItems(
        resources: readonly MultiDiffEditorResourcePair[],
        store: DisposableStore
    ): Promise<readonly RefCounted<IDocumentDiffItem>[]> {
        return Promise.all(resources.map(async resource => {
            const itemStore = new DisposableStore();
            store.add(itemStore);

            const [originalRef, modifiedRef] = await Promise.all([
                this.tryCreateModelReference(resource.originalUri, itemStore),
                this.tryCreateModelReference(resource.modifiedUri, itemStore)
            ]);

            const diffItem: IDocumentDiffItem = {
                original: originalRef?.object.textEditorModel as unknown as IDocumentDiffItem['original'],
                modified: modifiedRef?.object.textEditorModel as unknown as IDocumentDiffItem['modified']
            };
            return RefCounted.createOfNonDisposable(diffItem, itemStore);
        }));
    }

    protected async tryCreateModelReference(
        uri: URI,
        store: DisposableStore
    ): Promise<Awaited<ReturnType<MonacoTextModelService['createModelReference']>> | undefined> {
        try {
            const ref = await this.textModelService.createModelReference(monaco.Uri.parse(uri.toString()));
            store.add(ref);
            return ref;
        } catch {
            return undefined;
        }
    }
}
