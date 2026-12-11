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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import * as sinon from 'sinon';
import { ILogger, URI } from '@theia/core';
import { EditorPreferences } from '@theia/editor/lib/common/editor-preferences';
import { LabelProvider, MessageLoop, Widget } from '@theia/core/lib/browser';
import { Container } from '@theia/core/shared/inversify';
import { MonacoTextModelService } from '@theia/monaco/lib/browser/monaco-text-model-service';
import { Emitter as MonacoEmitter } from '@theia/monaco-editor-core/esm/vs/base/common/event.js';
import { observableValue, transaction } from '@theia/monaco-editor-core/esm/vs/base/common/observable.js';
import { DiffItemSource, IDocumentDiffItem, IMultiDiffEditorModel } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/multiDiffEditor/model.js';
import { DocumentDiffItemViewModel, MultiDiffEditorViewModel } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/multiDiffEditor/multiDiffEditorViewModel.js';
import { MultiDiffEditorWidget } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/multiDiffEditor/multiDiffEditorWidget.js';
import { RefCounted } from '@theia/monaco-editor-core/esm/vs/editor/browser/widget/diffEditor/utils.js';
import {
    MultiDiffEditor,
    MultiDiffEditorData,
    MultiDiffEditorLabelProvider,
    MultiDiffEditorOpenHandler
} from './multi-diff-editor.js';
import { MultiDiffEditorResourcePair, MultiDiffEditorUri, MultiDiffEditorUriData } from './multi-diff-editor-uri.js';
import { MultiDiffEditorWidgetFactory } from './multi-diff-editor-widget-factory.js';

disableJSDOM();

describe('Multi-Diff Editor', () => {

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    const sampleResource: MultiDiffEditorResourcePair = {
        originalUri: new URI('file:///workspace/src/original.ts'),
        modifiedUri: new URI('file:///workspace/src/modified.ts')
    };

    const secondResource: MultiDiffEditorResourcePair = {
        originalUri: new URI('file:///workspace/src/second-orig.ts'),
        modifiedUri: new URI('file:///workspace/src/second-mod.ts')
    };

    const mockLabelProvider = {
        getIcon: (_: URI) => 'codicon codicon-file',
        getName: (uri: URI) => uri.path.base,
        getLongName: (uri: URI) => uri.path.dir.toString()
    } as unknown as LabelProvider;

    function createMockItemViewModel(resource: MultiDiffEditorResourcePair): DocumentDiffItemViewModel {
        const collapsed = observableValue('collapsed', false);
        return {
            originalUri: resource.originalUri,
            modifiedUri: resource.modifiedUri,
            collapsed,
            dispose: sinon.stub()
        } as unknown as DocumentDiffItemViewModel;
    }

    function createEditorWithMockWidget(resources: MultiDiffEditorResourcePair[] = [sampleResource, secondResource]): {
        editor: MultiDiffEditor;
        mockWidget: sinon.SinonStubbedInstance<MultiDiffEditorWidget> & {
            fireActiveControlChange: () => void;
            setItems: (newItems: DocumentDiffItemViewModel[]) => void;
            setActiveItem: (item: DocumentDiffItemViewModel | undefined) => void;
        };
        itemsObs: ReturnType<typeof observableValue<readonly DocumentDiffItemViewModel[]>>;
        activeObs: ReturnType<typeof observableValue<DocumentDiffItemViewModel | undefined>>;
    } {
        const activeControlEmitter = new MonacoEmitter<void>();
        const itemsObs = observableValue<readonly DocumentDiffItemViewModel[]>('items', resources.map(createMockItemViewModel));
        const activeObs = observableValue<DocumentDiffItemViewModel | undefined>('activeDiffItem', undefined);

        const mockViewModel = {
            items: itemsObs,
            activeDiffItem: activeObs,
            isLoading: observableValue('isLoading', false),
            collapseAll: () => transaction(tx => {
                for (const item of itemsObs.get()) {
                    item.collapsed.set(true, tx);
                }
            }),
            expandAll: () => transaction(tx => {
                for (const item of itemsObs.get()) {
                    item.collapsed.set(false, tx);
                }
            }),
            dispose: sinon.stub()
        } as unknown as MultiDiffEditorViewModel;

        const mockWidget = {
            createViewModel: sinon.stub().returns(mockViewModel),
            setViewModel: sinon.stub(),
            layout: sinon.stub(),
            reveal: sinon.stub(),
            goToNextChange: sinon.stub(),
            goToPreviousChange: sinon.stub(),
            getActiveControl: sinon.stub().returns(undefined),
            onDidChangeActiveControl: activeControlEmitter.event,
            dispose: sinon.stub(),
            fireActiveControlChange: () => activeControlEmitter.fire(),
            setItems: (newItems: DocumentDiffItemViewModel[]) => itemsObs.set(newItems, undefined),
            setActiveItem: (item: DocumentDiffItemViewModel | undefined) => activeObs.set(item, undefined)
        };

        class TestMultiDiffEditor extends MultiDiffEditor {
            protected override createMultiDiffEditorWidget(): MultiDiffEditorWidget {
                return mockWidget as unknown as MultiDiffEditorWidget;
            }
        }

        const container = new Container();
        container.bind(LabelProvider).toConstantValue(mockLabelProvider);
        container.bind(MultiDiffEditorData).toConstantValue({ title: 'Changes', resources });
        container.bind(TestMultiDiffEditor).toSelf();

        const editor = container.get(TestMultiDiffEditor);
        editor.setModel({
            documents: {
                value: [],
                onDidChange: new MonacoEmitter<void>().event
            }
        });

        return {
            editor,
            mockWidget: mockWidget as unknown as sinon.SinonStubbedInstance<MultiDiffEditorWidget> & {
                fireActiveControlChange: () => void;
                setItems: (newItems: DocumentDiffItemViewModel[]) => void;
                setActiveItem: (item: DocumentDiffItemViewModel | undefined) => void;
            },
            itemsObs,
            activeObs
        };
    }

    describe('MultiDiffEditor', () => {

        it('should opt out of persistence and ignore restore state', () => {
            const { editor } = createEditorWithMockWidget();
            expect(editor.storeState()).to.be.undefined;
            expect(() => editor.restoreState({})).to.not.throw();
            editor.dispose();
        });

        it('should return encoded URI from getResourceUri and undefined from createMoveToUri', () => {
            const { editor } = createEditorWithMockWidget();
            const uri = editor.getResourceUri();
            expect(uri).to.not.be.undefined;
            expect(MultiDiffEditorUri.isMultiDiffEditorUri(uri!)).to.be.true;
            expect(editor.createMoveToUri(new URI('file:///other'))).to.be.undefined;
            editor.dispose();
        });

        it('should forward resize and attach dimensions to MultiDiffEditorWidget.layout', () => {
            const { editor, mockWidget } = createEditorWithMockWidget();
            MessageLoop.sendMessage(editor, new Widget.ResizeMessage(800, 600));
            expect(mockWidget.layout.calledOnce).to.be.true;
            expect(mockWidget.layout.firstCall.args[0]).to.deep.include({ width: 800, height: 600 });
            editor.dispose();
        });

        it('should navigate between entries and reveal resources', () => {
            const { editor, mockWidget, itemsObs } = createEditorWithMockWidget();
            const items = itemsObs.get();

            expect(editor.hasPreviousEntry()).to.be.false;
            expect(editor.hasNextEntry()).to.be.true;

            editor.goToNextEntry();
            expect(mockWidget.reveal.calledOnce).to.be.true;
            expect(mockWidget.reveal.firstCall.args[0].modified?.toString()).to.equal(sampleResource.modifiedUri.toString());

            mockWidget.setActiveItem(items[0]);
            expect(editor.hasPreviousEntry()).to.be.false;
            expect(editor.hasNextEntry()).to.be.true;

            editor.goToNextEntry();
            expect(mockWidget.reveal.calledTwice).to.be.true;
            expect(mockWidget.reveal.secondCall.args[0].modified?.toString()).to.equal(secondResource.modifiedUri.toString());

            mockWidget.setActiveItem(items[1]);
            expect(editor.hasPreviousEntry()).to.be.true;
            expect(editor.hasNextEntry()).to.be.false;

            editor.goToPreviousEntry();
            expect(mockWidget.reveal.thirdCall.args[0].modified?.toString()).to.equal(sampleResource.modifiedUri.toString());

            editor.revealResource(secondResource.modifiedUri);
            expect(mockWidget.reveal.lastCall.args[0].modified?.toString()).to.equal(secondResource.modifiedUri.toString());

            editor.dispose();
        });

        it('should delegate collapseAll, expandAll, goToNextChange, and goToPreviousChange', () => {
            const { editor, mockWidget } = createEditorWithMockWidget();

            expect(editor.areAllEntriesCollapsed()).to.be.false;
            editor.collapseAll();
            expect(editor.areAllEntriesCollapsed()).to.be.true;
            editor.expandAll();
            expect(editor.areAllEntriesCollapsed()).to.be.false;

            editor.goToNextChange();
            expect(mockWidget.goToNextChange.calledOnce).to.be.true;
            editor.goToPreviousChange();
            expect(mockWidget.goToPreviousChange.calledOnce).to.be.true;

            editor.dispose();
        });

        it('should defer revealResource until items finish loading', () => {
            const { editor, mockWidget, itemsObs } = createEditorWithMockWidget([]);
            expect(editor.entryCount).to.equal(0);

            editor.revealResource(secondResource.modifiedUri);
            expect(mockWidget.reveal.called).to.be.false;

            const loadedItems = [createMockItemViewModel(sampleResource), createMockItemViewModel(secondResource)];
            itemsObs.set(loadedItems, undefined);

            expect(mockWidget.reveal.calledOnce).to.be.true;
            expect(mockWidget.reveal.firstCall.args[0].modified?.toString()).to.equal(secondResource.modifiedUri.toString());
            editor.dispose();
        });
    });

    describe('MultiDiffEditorWidgetFactory', () => {

        it('should create a MultiDiffEditor and resolve text models asynchronously', async () => {
            let capturedModel: IMultiDiffEditorModel | undefined;
            const fakeWidget = {
                createViewModel: (model: IMultiDiffEditorModel) => {
                    capturedModel = model;
                    return {
                        items: observableValue('items', []),
                        activeDiffItem: observableValue('active', undefined),
                        isLoading: observableValue('loading', false),
                        collapseAll: sinon.stub(),
                        expandAll: sinon.stub(),
                        dispose: sinon.stub()
                    } as unknown as MultiDiffEditorViewModel;
                },
                setViewModel: sinon.stub(),
                layout: sinon.stub(),
                onDidChangeActiveControl: new MonacoEmitter<void>().event,
                dispose: sinon.stub()
            };

            class TestMultiDiffEditor extends MultiDiffEditor {
                protected override createMultiDiffEditorWidget(): MultiDiffEditorWidget {
                    return fakeWidget as unknown as MultiDiffEditorWidget;
                }
            }

            const container = new Container();
            class TestFactory extends MultiDiffEditorWidgetFactory {
                protected override instantiateMultiDiffEditor(data: MultiDiffEditorUriData): MultiDiffEditor {
                    const child = new Container({ defaultScope: 'Singleton' });
                    child.parent = container;
                    child.bind(MultiDiffEditorData).toConstantValue(data);
                    child.bind(TestMultiDiffEditor).toSelf();
                    return child.get(TestMultiDiffEditor);
                }
            }

            const disposeOriginal = sinon.stub();
            const disposeModified = sinon.stub();
            const textModelService = {
                createModelReference: sinon.stub().callsFake(async (modelUri: { toString(): string }) => ({
                    object: { textEditorModel: { uri: modelUri } },
                    dispose: modelUri.toString().includes('original') ? disposeOriginal : disposeModified
                }))
            } as unknown as MonacoTextModelService;

            container.bind(LabelProvider).toConstantValue(mockLabelProvider);
            container.bind(MonacoTextModelService).toConstantValue(textModelService);
            const logger = { error: sinon.stub() } as unknown as ILogger;
            container.bind(ILogger).toConstantValue(logger).whenTargetNamed('scm:MultiDiffEditorWidgetFactory');
            const editorPreferences = {
                'editor.minimap.enabled': true,
                'editor.folding': true,
                'editor.codeLens': true,
                'editor.stickyScroll.enabled': true,
                get: ({ preferenceName }: { preferenceName: string }) =>
                    preferenceName.endsWith('.enabled') || preferenceName === 'editor.folding' || preferenceName === 'editor.codeLens',
                onPreferenceChanged: () => ({ dispose: () => { } })
            } as unknown as EditorPreferences;
            container.bind(EditorPreferences).toConstantValue(editorPreferences);
            container.bind(TestFactory).toSelf().inSingletonScope();
            const factory = container.get(TestFactory);
            const uri = MultiDiffEditorUri.encode({ title: 'Changes', resources: [sampleResource] });
            const editor = factory.createMultiDiffEditor(uri);

            expect(capturedModel).to.not.be.undefined;
            expect(capturedModel!.documents.value).to.equal('loading');

            await new Promise(resolve => setTimeout(resolve, 10));

            const docs = capturedModel!.documents.value as readonly RefCounted<IDocumentDiffItem>[];
            expect(docs).to.be.an('array').with.length(1);
            expect(docs[0].object.original).to.be.instanceOf(DiffItemSource);
            expect(docs[0].object.modified).to.be.instanceOf(DiffItemSource);
            expect((docs[0].object.original as DiffItemSource).textModel).to.not.be.undefined;
            expect((docs[0].object.modified as DiffItemSource).textModel).to.not.be.undefined;
            expect(docs[0].object.options?.originalEditable).to.be.false;
            expect(docs[0].object.options?.minimap).to.deep.equal({ enabled: false });
            expect(docs[0].object.options?.folding).to.be.false;
            expect(docs[0].object.options?.codeLens).to.be.false;
            expect(docs[0].object.options?.stickyScroll).to.deep.equal({ enabled: false });

            editor.dispose();
            expect(disposeOriginal.calledOnce).to.be.true;
            expect(disposeModified.calledOnce).to.be.true;
        });

        it('should dispose model references if editor is disposed while models are still loading', async () => {
            let modelDisposable: { dispose(): void } | undefined;
            class TestMultiDiffEditor extends MultiDiffEditor {
                protected override createMultiDiffEditorWidget(): unknown {
                    return {
                        layout: sinon.stub(),
                        dispose: sinon.stub(),
                        onDidChangeActiveControl: () => ({ dispose: () => { } }),
                        getActiveControl: () => undefined,
                        createViewModel: () => ({
                            items: { get: () => [] },
                            activeDiffItem: { get: () => undefined },
                            dispose: sinon.stub()
                        }),
                        setViewModel: sinon.stub()
                    };
                }
                override setModel(_model: unknown, disposable?: { dispose(): void }): void {
                    modelDisposable = disposable;
                }
                override dispose(): void {
                    modelDisposable?.dispose();
                    super.dispose();
                }
            }
            const container = new Container();
            class TestFactory extends MultiDiffEditorWidgetFactory {
                protected override instantiateMultiDiffEditor(data: MultiDiffEditorUriData): MultiDiffEditor {
                    const child = new Container({ defaultScope: 'Singleton' });
                    child.parent = container;
                    child.bind(MultiDiffEditorData).toConstantValue(data);
                    child.bind(TestMultiDiffEditor).toSelf();
                    return child.get(TestMultiDiffEditor);
                }
            }

            let resolveRef!: (ref: { object: { textEditorModel: { uri: unknown } }; dispose: sinon.SinonStub }) => void;
            const disposeRef = sinon.stub();
            const textModelService = {
                createModelReference: sinon.stub().callsFake(() => new Promise(resolve => {
                    resolveRef = resolve;
                }))
            } as unknown as MonacoTextModelService;

            container.bind(LabelProvider).toConstantValue(mockLabelProvider);
            container.bind(MonacoTextModelService).toConstantValue(textModelService);
            const logger = { error: sinon.stub() } as unknown as ILogger;
            container.bind(ILogger).toConstantValue(logger).whenTargetNamed('scm:MultiDiffEditorWidgetFactory');
            const editorPreferences = {
                'editor.minimap.enabled': true,
                'editor.folding': true,
                'editor.codeLens': true,
                'editor.stickyScroll.enabled': true,
                get: ({ preferenceName }: { preferenceName: string }) =>
                    preferenceName.endsWith('.enabled') || preferenceName === 'editor.folding' || preferenceName === 'editor.codeLens',
                onPreferenceChanged: () => ({ dispose: () => { } })
            } as unknown as EditorPreferences;
            container.bind(EditorPreferences).toConstantValue(editorPreferences);
            container.bind(TestFactory).toSelf().inSingletonScope();
            const factory = container.get(TestFactory);
            const uri = MultiDiffEditorUri.encode({ title: 'Changes', resources: [sampleResource] });
            const editor = factory.createMultiDiffEditor(uri);

            editor.dispose();
            resolveRef({ object: { textEditorModel: { uri: 'file:///a' } }, dispose: disposeRef });
            await new Promise(resolve => setTimeout(resolve, 10));

            expect(disposeRef.called).to.be.true;
        });

        it('should log load failures and keep URI with undefined textModel', async () => {
            let capturedModel: IMultiDiffEditorModel | undefined;
            class TestMultiDiffEditor extends MultiDiffEditor {
                protected override createMultiDiffEditorWidget(): unknown {
                    return {
                        layout: sinon.stub(),
                        dispose: sinon.stub(),
                        onDidChangeActiveControl: () => ({ dispose: () => { } }),
                        getActiveControl: () => undefined,
                        createViewModel: () => ({
                            items: { get: () => [] },
                            activeDiffItem: { get: () => undefined },
                            dispose: sinon.stub()
                        }),
                        setViewModel: sinon.stub()
                    };
                }
                override setModel(model: unknown): void {
                    capturedModel = model as IMultiDiffEditorModel;
                }
            }
            const container = new Container();
            class TestFactory extends MultiDiffEditorWidgetFactory {
                protected override instantiateMultiDiffEditor(data: MultiDiffEditorUriData): MultiDiffEditor {
                    const child = new Container({ defaultScope: 'Singleton' });
                    child.parent = container;
                    child.bind(MultiDiffEditorData).toConstantValue(data);
                    child.bind(TestMultiDiffEditor).toSelf();
                    return child.get(TestMultiDiffEditor);
                }
            }

            const textModelService = {
                createModelReference: sinon.stub().rejects(new Error('load failed'))
            } as unknown as MonacoTextModelService;

            container.bind(LabelProvider).toConstantValue(mockLabelProvider);
            container.bind(MonacoTextModelService).toConstantValue(textModelService);
            const logger = { error: sinon.stub() } as unknown as ILogger;
            container.bind(ILogger).toConstantValue(logger).whenTargetNamed('scm:MultiDiffEditorWidgetFactory');
            container.bind(EditorPreferences).toConstantValue({
                onPreferenceChanged: () => ({ dispose: () => { } })
            } as unknown as EditorPreferences);
            container.bind(TestFactory).toSelf().inSingletonScope();
            const factory = container.get(TestFactory);

            const uri = MultiDiffEditorUri.encode({ title: 'Changes', resources: [sampleResource] });
            const editor = factory.createMultiDiffEditor(uri);
            await new Promise(resolve => setTimeout(resolve, 10));

            const docs = capturedModel!.documents.value as readonly RefCounted<IDocumentDiffItem>[];
            expect(docs).to.be.an('array').with.length(1);
            expect(docs[0].object.original).to.be.instanceOf(DiffItemSource);
            expect((docs[0].object.original as DiffItemSource).textModel).to.be.undefined;
            expect((logger.error as sinon.SinonStub).called).to.be.true;
            editor.dispose();
        });

        it('should keep saveable identity, save only dirty models, and not revert shared models', async () => {
            const sharedDirtyModel = {
                dirty: true,
                onDirtyChanged: () => ({ dispose: () => { } }),
                onContentChanged: () => ({ dispose: () => { } }),
                save: sinon.stub().resolves(),
                revert: sinon.stub().resolves()
            };
            const ownDirtyModel = {
                dirty: true,
                onDirtyChanged: () => ({ dispose: () => { } }),
                onContentChanged: () => ({ dispose: () => { } }),
                save: sinon.stub().resolves(),
                revert: sinon.stub().resolves()
            };
            const cleanModel = {
                dirty: false,
                onDirtyChanged: () => ({ dispose: () => { } }),
                onContentChanged: () => ({ dispose: () => { } }),
                save: sinon.stub().resolves(),
                revert: sinon.stub().resolves()
            };
            const otherWidget = { saveable: sharedDirtyModel };
            const { editor } = createEditorWithMockWidget();
            (editor as unknown as { shell: unknown }).shell = { widgets: [otherWidget, editor] };
            editor.setSaveables([sharedDirtyModel, ownDirtyModel, cleanModel]);

            expect(editor.saveable).to.equal(editor.saveable);
            expect(editor.saveable.dirty).to.be.true;

            await editor.saveable.save();
            expect(sharedDirtyModel.save.calledOnce).to.be.true;
            expect(ownDirtyModel.save.calledOnce).to.be.true;
            expect(cleanModel.save.called).to.be.false;

            await editor.saveable.revert?.();
            expect(sharedDirtyModel.revert.called).to.be.false;
            expect(ownDirtyModel.revert.calledOnce).to.be.true;
            expect(cleanModel.revert.called).to.be.false;
            editor.dispose();
        });
    });

    describe('MultiDiffEditorLabelProvider', () => {

        it('should handle multi-diff-editor URIs and return the decoded title', () => {
            const provider = new MultiDiffEditorLabelProvider();
            const uri = MultiDiffEditorUri.encode({ title: 'Changes in feature/test', resources: [] });
            expect(provider.canHandle(uri)).to.equal(20);
            expect(provider.canHandle(new URI('file:///other'))).to.equal(0);
            expect(provider.getName(uri)).to.equal('Changes in feature/test');
            expect(provider.getLongName(uri)).to.equal('Changes in feature/test');
            expect(provider.getIcon()).to.include('diff-multiple');
        });
    });

    describe('MultiDiffEditorOpenHandler', () => {

        const handler = Object.create(MultiDiffEditorOpenHandler.prototype) as MultiDiffEditorOpenHandler;

        it('should return 1000 for multi-diff-editor URIs', () => {
            const uri = MultiDiffEditorUri.encode({ title: 'x', resources: [] });
            expect(handler.canHandle(uri)).to.equal(1000);
        });

        it('should return 0 for non-multi-diff-editor URIs', () => {
            expect(handler.canHandle(new URI('file:///some/file.ts'))).to.equal(0);
        });
    });
});
