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

// code copied and modified from https://github.com/microsoft/vscode/blob/1.146.0/src/vscode-dts/vscode.proposed.workspaceTrust.d.ts
// `requestWorkspaceTrust` and `WorkspaceTrustRequestOptions` of this proposal are declared in `theia.d.ts`.

export module '@theia/plugin' {

    // https://github.com/microsoft/vscode/issues/120173

    export interface ResourceTrustRequestOptions {
        /**
         * An resource related to the trust request.
         */
        readonly uri: Uri;

        /**
         * Custom message describing the user action that requires resource
         * trust. If omitted, a generic message will be displayed in the resource
         * trust request dialog.
         */
        readonly message?: string;
    }

    export namespace workspace {
        /**
         * Event fired when the list of workspace trusted folders changes.
         *
         * In Theia, this event fires when the trust of the workspace changes.
         */
        export const onDidChangeWorkspaceTrustedFolders: Event<void>;

        /**
         * Check whether the given resource is trusted
         *
         * In Theia, a resource is trusted if the workspace is trusted.
         * @param resource
         */
        export function isResourceTrusted(resource: Uri): Thenable<boolean>;

        /**
         * Prompt the user to chose whether to trust the specified resource (ex: folder)
         *
         * In Theia, this requests the trust of the workspace.
         * @param options Object describing the properties of the resource trust request.
         */
        export function requestResourceTrust(options: ResourceTrustRequestOptions): Thenable<boolean | undefined>;
    }
}
