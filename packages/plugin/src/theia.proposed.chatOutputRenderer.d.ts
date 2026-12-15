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

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// code copied and modified from https://github.com/microsoft/vscode/blob/1.146.0/src/vscode-dts/vscode.proposed.chatOutputRenderer.d.ts

export module '@theia/plugin' {

    /**
     * Data returned from a tool.
     *
     * This is an opaque binary blob that can be rendered by a {@link ChatOutputRenderer}.
     */
    export interface ToolResultDataOutput {
        /**
         * The MIME type of the data.
         */
        mime: string;

        /**
         * The contents of the data.
         */
        value: Uint8Array;
    }

    // In VS Code, this extends `ExtendedLanguageModelToolResult` from the `chatParticipantPrivate` proposal,
    // which is not available in Theia. Extend `LanguageModelToolResult` instead.
    export interface ExtendedLanguageModelToolResult2 extends LanguageModelToolResult {
        // Temporary to allow `toolResultDetails` to return a ToolResultDataOutput
        // TODO: Should this live here? Or should we be able to mark each `content` items as user/lm specific?
        // TODO: Should we allow multiple per tool result?
        toolResultDetails2?: Array<Uri | Location> | ToolResultDataOutput;
    }

    /**
     * The data to be rendered by a {@link ChatOutputRenderer}.
     */
    export interface ChatOutputDataItem {
        /**
         * The MIME type of the data.
         */
        readonly mime: string;

        /**
         * The contents of the data.
         */
        readonly value: Uint8Array;
    }

    /**
     * A webview used to render chat output.
     */
    export interface ChatOutputWebview {
        /**
         * The webview to render content into.
         */
        readonly webview: Webview;

        /**
         * Fired when the webview is disposed.
         */
        readonly onDidDispose: Event<void>;
    }

    /**
     * Additional context for rendering chat output.
     */
    export interface ChatOutputRenderContext {
        /**
         * Context when a code block is being rendered.
         *
         * This is set when a renderer contributed through `chatOutputRenderers` renders
         * a completed fenced code block whose identifier matches one of the contributed
         * `codeBlockLanguageIdentifiers`.
         */
        readonly codeBlockContext?: {
            /**
             * The language identifier of the code block being rendered.
             */
            readonly languageIdentifier: string;
        };
    }

    export interface ChatOutputRenderer {
        /**
         * Given an output, render it into the provided webview.
         *
         * @param data The data to render.
         * @param webview The webview to render the data into.
         * @param ctx Additional context for rendering.
         * @param token A cancellation token that is cancelled if we no longer care about the rendering before this
         * call completes.
         *
         * @returns A promise that resolves when the webview has been initialized and is ready to be presented to the user.
         */
        renderChatOutput(data: ChatOutputDataItem, webview: ChatOutputWebview, ctx: ChatOutputRenderContext, token: CancellationToken): Thenable<void>;
    }

    export namespace chat {
        /**
         * Registers a new renderer for a given mime type.
         *
         * Note: To use this API, you should also add a contribution point in your extension's
         * package.json:
         *
         * ```json
         * "contributes": {
         *   "chatOutputRenderers": [
         *     {
         *       "viewType": "myExt.myChatOutputRenderer",
         *       "mimeTypes": ["application/your-mime-type"],
         *       "codeBlockLanguageIdentifiers": ["mermaid"]
         *     }
         *   ]
         * }
         * ```
         *
         * @param viewType Unique identifier for the renderer. This should match the `viewType` in your contribution point.
         * @param renderer The renderer to register.
         *
         * @stubbed
         */
        export function registerChatOutputRenderer(viewType: string, renderer: ChatOutputRenderer): Disposable;
    }
}
