// *****************************************************************************
// Copyright (C) 2026 Yash Kakade and others.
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

/**
 * Describes where an edit applied to a text model comes from.
 * Listeners of the model's content changes can use it to tell, for example, AI chat edits apart from user edits.
 */
export type MonacoEditSource = MonacoEditSource.ChatApplyEdits | MonacoEditSource.ChatUndoEdits | MonacoEditSource.Unknown;
export namespace MonacoEditSource {
    /** Changes of an AI chat that are applied to a file. */
    export interface ChatApplyEdits {
        kind: 'chatApplyEdits';
        sessionId?: string;
        requestId?: string;
        modelId?: string;
    }
    /** Changes of an AI chat that are reverted. */
    export interface ChatUndoEdits {
        kind: 'chatUndoEdits';
    }
    /** Any other source, optionally identified by a name. */
    export interface Unknown {
        kind: 'unknown';
        name?: string;
    }
}
