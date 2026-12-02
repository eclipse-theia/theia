// *****************************************************************************
// Copyright (C) 2024 EclipseSource GmbH.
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

import { Command, nls } from '@theia/core';
import { codicon } from '@theia/core/lib/browser';

export namespace ChatCommands {
    export const CHAT_CATEGORY = 'Chat';
    export const CHAT_CATEGORY_KEY = nls.getDefaultKey(CHAT_CATEGORY);

    export const SCROLL_LOCK_WIDGET = Command.toLocalizedCommand({
        id: 'chat:widget:lock',
        category: CHAT_CATEGORY,
        iconClass: codicon('unlock'),
        label: 'Lock Scroll'
    }, 'theia/ai-chat-ui/scroll-lock', CHAT_CATEGORY_KEY);

    export const SCROLL_UNLOCK_WIDGET = Command.toLocalizedCommand({
        id: 'chat:widget:unlock',
        category: CHAT_CATEGORY,
        iconClass: codicon('lock'),
        label: 'Unlock Scroll'
    }, 'theia/ai-chat-ui/scroll-unlock', CHAT_CATEGORY_KEY);

    export const EDIT_SESSION_SETTINGS = Command.toLocalizedCommand({
        id: 'chat:widget:session-settings',
        category: CHAT_CATEGORY,
        iconClass: codicon('bracket'),
        label: 'Set Session Settings'
    }, 'theia/ai-chat-ui/session-settings', CHAT_CATEGORY_KEY);

    export const AI_CHAT_NEW_WITH_TASK_CONTEXT: Command = {
        id: 'ai-chat.new-with-task-context',
    };

    export const AI_CHAT_INITIATE_SESSION_WITH_TASK_CONTEXT = Command.toLocalizedCommand({
        id: 'ai-chat.initiate-session-with-task-context',
        label: 'Task Context: Initiate Session',
        category: CHAT_CATEGORY
    }, 'theia/ai-chat-ui/initiate-session-task-context', CHAT_CATEGORY_KEY);

    export const AI_CHAT_SUMMARIZE_CURRENT_SESSION = Command.toLocalizedCommand({
        id: 'ai-chat-summary-current-session',
        iconClass: codicon('go-to-editing-session'),
        label: 'Summarize Current Session',
        category: CHAT_CATEGORY
    }, 'theia/ai-chat-ui/summarize-current-session', CHAT_CATEGORY_KEY);

    export const AI_CHAT_OPEN_SUMMARY_FOR_CURRENT_SESSION = Command.toLocalizedCommand({
        id: 'ai-chat-open-current-session-summary',
        iconClass: codicon('note'),
        label: 'Open Current Session Summary',
        category: CHAT_CATEGORY
    }, 'theia/ai-chat-ui/open-current-session-summary', CHAT_CATEGORY_KEY);

    export const AI_CHAT_RENAME_SESSION = Command.toLocalizedCommand({
        id: 'ai-chat-ui.rename-session',
        iconClass: codicon('edit'),
        label: 'Rename Chat',
        category: CHAT_CATEGORY
    }, 'theia/ai-chat-ui/renameChat', CHAT_CATEGORY_KEY);

    export const AI_CHAT_DELETE_SESSION = Command.toLocalizedCommand({
        id: 'ai-chat-ui.delete-session',
        iconClass: codicon('remove-close'),
        label: 'Delete Chat',
        category: CHAT_CATEGORY
    }, 'theia/ai-chat-ui/deleteChat', CHAT_CATEGORY_KEY);

    export const AI_CHAT_EXPORT_SESSION = Command.toLocalizedCommand({
        id: 'ai-chat-ui.export-session',
        iconClass: codicon('export'),
        label: 'Export Chat...',
        category: CHAT_CATEGORY
    }, 'theia/ai-chat-ui/exportChat', CHAT_CATEGORY_KEY);

    export const AI_CHAT_IMPORT_SESSION = Command.toLocalizedCommand({
        id: 'ai-chat-ui.import-session',
        iconClass: codicon('desktop-download'),
        label: 'Import Chat...',
        category: CHAT_CATEGORY
    }, 'theia/ai-chat-ui/importChat', CHAT_CATEGORY_KEY);
}

/**
 * Returns to the chat overview (home view) by starting a fresh, empty session. Programmatic
 * callers (e.g. the coder agent's "Start new chat" link, the token-usage warning, the Claude Code
 * `/clear` mapping) reuse this command since starting a new chat also lands the user on the overview.
 */
export const AI_CHAT_HOME = Command.toLocalizedCommand({
    id: 'ai-chat-ui.home',
    iconClass: codicon('home'),
    category: ChatCommands.CHAT_CATEGORY,
    label: 'Home'
}, 'theia/ai-chat-ui/home', ChatCommands.CHAT_CATEGORY_KEY);

export const AI_CHAT_SHOW_CHATS_COMMAND = Command.toLocalizedCommand({
    id: 'ai-chat-ui.show-chats',
    iconClass: codicon('history'),
    category: ChatCommands.CHAT_CATEGORY,
    label: 'Browse all chats...'
}, 'theia/ai-chat-ui/browseAllChats');

export const AI_CHAT_OPEN_SESSION = Command.toLocalizedCommand({
    id: 'ai-chat-ui.open-session',
    category: ChatCommands.CHAT_CATEGORY,
    label: 'Open Chat Session'
}, 'theia/ai-chat-ui/openSession', ChatCommands.CHAT_CATEGORY_KEY);
