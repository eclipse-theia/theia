// *****************************************************************************
// Copyright (C) 2020 Red Hat, Inc. and others.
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
import * as monaco from '@theia/monaco-editor-core';
import { CommentingRangeDecorator } from './comments-decorator.js';
import { EditorManager, EditorWidget } from '@theia/editor/lib/browser';
import { MonacoDiffEditor } from '@theia/monaco/lib/browser/monaco-diff-editor';
import { CommentThreadWidget } from './comment-thread-widget.js';
import { CommentsService, CommentInfoMain } from './comments-service.js';
import { CommentThread, CommentThreadChangedEventMain } from '../../../common/plugin-api-rpc-model.js';
import { CommandRegistry, DisposableCollection, MenuModelRegistry } from '@theia/core/lib/common';
import { URI } from '@theia/core/shared/vscode-uri';
import { ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { Uri } from '@theia/plugin';
import { ILogger } from '@theia/core';
import { MarkdownRenderer } from '@theia/core/lib/browser';
import { CommentsContext } from './comments-context.js';

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// some code copied and modified from https://github.com/microsoft/vscode/blob/1.49.3/src/vs/workbench/contrib/comments/browser/comments.contribution.ts

/** The side of a diff editor a comment thread is displayed on. */
enum DiffSide {
    Original = 'original',
    Modified = 'modified'
}

interface CommentThreadRegistration {
    readonly side: DiffSide;
    readonly widget: CommentThreadWidget;
}

interface DiffEditorCommentState {
    readonly widget: EditorWidget;
    readonly editor: MonacoDiffEditor;
    readonly threadWidgets: Map<string, CommentThreadRegistration>;
    readonly disposables: DisposableCollection;
}

@injectable()
export class CommentsContribution {

    protected readonly states = new Map<EditorWidget, DiffEditorCommentState>();
    protected addInProgress = false;
    protected readonly emptyThreadsToAddQueue: [DiffEditorCommentState, DiffSide, number][] = [];

    @inject(MenuModelRegistry) protected readonly menus: MenuModelRegistry;
    @inject(CommentsContext) protected readonly commentsContext: CommentsContext;
    @inject(ContextKeyService) protected readonly contextKeyService: ContextKeyService;
    @inject(CommandRegistry) protected readonly commands: CommandRegistry;
    @inject(ILogger) @named('plugin-ext:CommentsContribution') protected readonly logger: ILogger;
    @inject(MarkdownRenderer) protected readonly markdownRenderer: MarkdownRenderer;

    constructor(
        @inject(CommentingRangeDecorator) protected readonly rangeDecorator: CommentingRangeDecorator,
        @inject(CommentsService) protected readonly commentService: CommentsService,
        @inject(EditorManager) protected readonly editorManager: EditorManager
    ) {
        this.editorManager.onCreated(widget => this.registerEditor(widget));
        this.commentService.onDidUpdateCommentThreads(e => this.onDidUpdateCommentThreads(e));
    }

    protected registerEditor(widget: EditorWidget): void {
        const editor = widget.editor;
        if (!(editor instanceof MonacoDiffEditor)) {
            return;
        }
        const state: DiffEditorCommentState = {
            widget,
            editor,
            threadWidgets: new Map(),
            disposables: new DisposableCollection(widget.onDispose(() => this.unregisterEditor(widget)))
        };
        this.states.set(widget, state);
        state.disposables.push(editor.diffEditor.getOriginalEditor().onMouseDown(e => this.onEditorMouseDown(state, DiffSide.Original, e)));
        state.disposables.push(editor.diffEditor.getModifiedEditor().onMouseDown(e => this.onEditorMouseDown(state, DiffSide.Modified, e)));
        this.initializeSide(state, DiffSide.Original).catch(e => this.logger.error(e));
        this.initializeSide(state, DiffSide.Modified).catch(e => this.logger.error(e));
    }

    protected unregisterEditor(widget: EditorWidget): void {
        const state = this.states.get(widget);
        if (!state) {
            return;
        }
        this.states.delete(widget);
        state.disposables.dispose();
        for (const side of [DiffSide.Original, DiffSide.Modified]) {
            this.rangeDecorator.remove(this.getSideEditor(state, side));
        }
        for (const registration of state.threadWidgets.values()) {
            registration.widget.dispose();
        }
        state.threadWidgets.clear();
    }

    protected async initializeSide(state: DiffEditorCommentState, side: DiffSide): Promise<void> {
        const sideEditor = this.getSideEditor(state, side);
        const model = sideEditor.getModel();
        if (!model) {
            return;
        }
        // need to cast because of vscode issue https://github.com/microsoft/vscode/issues/190584
        const comments = await this.commentService.getComments(model.uri as Uri);
        if (this.states.get(state.widget) !== state) {
            // the editor was disposed while waiting for the comments
            return;
        }
        const infos = comments.filter((info): info is CommentInfoMain => !!info);
        this.rangeDecorator.update(sideEditor, infos);
        for (const info of infos) {
            for (const thread of info.threads) {
                this.displayThread(state, side, info.owner, thread);
            }
        }
    }

    protected onDidUpdateCommentThreads(e: CommentThreadChangedEventMain): void {
        for (const state of this.states.values()) {
            for (const thread of e.removed) {
                this.removeThread(state, e.owner, thread);
            }
            for (const thread of e.changed) {
                this.updateThread(state, e.owner, thread);
            }
            for (const thread of e.added) {
                for (const side of [DiffSide.Original, DiffSide.Modified]) {
                    if (this.matchesSide(state, side, thread)) {
                        this.displayThread(state, side, e.owner, thread);
                    }
                }
            }
        }
    }

    protected matchesSide(state: DiffEditorCommentState, side: DiffSide, thread: CommentThread): boolean {
        if (!thread.resource) {
            return false;
        }
        return thread.resource === this.getSideModelUri(state, side);
    }

    protected displayThread(state: DiffEditorCommentState, side: DiffSide, owner: string, thread: CommentThread): void {
        const key = this.threadKey(owner, thread);
        if (state.threadWidgets.has(key)) {
            return;
        }
        const provider = this.commentService.getCommentController(owner);
        if (provider) {
            this.commentsContext.commentController.set(provider.id);
        }
        const widget = new CommentThreadWidget(this.getSideEditor(state, side), owner, thread, this.commentService,
            this.menus, this.commentsContext, this.contextKeyService, this.commands, this.markdownRenderer);
        widget.display({ afterLineNumber: thread.range?.startLineNumber ?? 0, heightInLines: 5 });
        state.threadWidgets.set(key, { side, widget });
    }

    protected updateThread(state: DiffEditorCommentState, owner: string, thread: CommentThread): void {
        state.threadWidgets.get(this.threadKey(owner, thread))?.widget.update();
    }

    protected removeThread(state: DiffEditorCommentState, owner: string, thread: CommentThread): void {
        const key = this.threadKey(owner, thread);
        const registration = state.threadWidgets.get(key);
        if (registration) {
            state.threadWidgets.delete(key);
            registration.widget.dispose();
        }
    }

    protected threadKey(owner: string, thread: CommentThread): string {
        return `${owner}:${thread.threadId}`;
    }

    protected getSideEditor(state: DiffEditorCommentState, side: DiffSide): monaco.editor.IStandaloneCodeEditor {
        return side === DiffSide.Original ? state.editor.diffEditor.getOriginalEditor() : state.editor.diffEditor.getModifiedEditor();
    }

    protected getSideModelUri(state: DiffEditorCommentState, side: DiffSide): string | undefined {
        return this.getSideEditor(state, side).getModel()?.uri.toString();
    }

    protected onEditorMouseDown(state: DiffEditorCommentState, side: DiffSide, e: monaco.editor.IEditorMouseEvent): void {
        const range = e.target.range;
        if (!range) {
            return;
        }
        if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS) {
            return;
        }
        const data = e.target.detail;
        const gutterOffsetX = data.offsetX - data.glyphMarginWidth - data.lineNumbersWidth - data.glyphMarginLeft;
        // don't collide with folding and git decorations
        if (gutterOffsetX > 14) {
            return;
        }
        const element = e.target.element;
        if (!element || !element.className.includes('comment-diff-added')) {
            return;
        }
        this.addOrToggleCommentAtLine(state, side, e.target.position?.lineNumber ?? range.startLineNumber);
    }

    public addOrToggleCommentAtLine(state: DiffEditorCommentState, side: DiffSide, lineNumber: number): void {
        if (this.addInProgress) {
            // queue the next add and process it after the current one finishes to
            // prevent empty comment threads from being added to the same line
            this.emptyThreadsToAddQueue.push([state, side, lineNumber]);
            return;
        }
        this.addInProgress = true;
        // The widget's position is undefined until the widget has been displayed, so rely on the glyph position instead
        const existingRegistrations = [...state.threadWidgets.values()]
            .filter(registration => registration.side === side && registration.widget.getGlyphPosition() === lineNumber);
        if (existingRegistrations.length) {
            existingRegistrations.forEach(registration => registration.widget.toggleExpand(lineNumber));
        } else {
            this.addCommentAtLine(state, side, lineNumber);
        }
        this.processNextThreadToAdd();
    }

    protected processNextThreadToAdd(): void {
        this.addInProgress = false;
        const next = this.emptyThreadsToAddQueue.shift();
        if (next) {
            this.addOrToggleCommentAtLine(next[0], next[1], next[2]);
        }
    }

    protected addCommentAtLine(state: DiffEditorCommentState, side: DiffSide, lineNumber: number): void {
        const sideEditor = this.getSideEditor(state, side);
        const newCommentInfos = this.rangeDecorator.getMatchedCommentAction(sideEditor, lineNumber);
        const model = sideEditor.getModel();
        if (!newCommentInfos.length || !model) {
            return;
        }
        const { ownerId } = newCommentInfos[0];
        this.commentService.createCommentThreadTemplate(ownerId, URI.parse(model.uri.toString()), {
            startLineNumber: lineNumber,
            endLineNumber: lineNumber,
            startColumn: 1,
            endColumn: 1
        });
    }
}
