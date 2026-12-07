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

import {
    BuiltInPreferenceScopeDescriptor, GenericPreferenceService, InMemoryPreferenceProvider, PreferenceScopeDescriptor
} from '@theia/core/lib/common/preferences';

/**
 * The scope that holds the settings of one chat, above the application's scopes.
 */
export const CHAT_PREFERENCE_SCOPE = 'chat';

/**
 * The scopes of the preference service of a chat: the application's scopes and {@link CHAT_PREFERENCE_SCOPE}.
 */
export type ChatPreferenceScopeDescriptor = BuiltInPreferenceScopeDescriptor | PreferenceScopeDescriptor<typeof CHAT_PREFERENCE_SCOPE, 'chat'>;

/**
 * The preferences of one chat. They are owned by its chat model, live as long as the model, and are not persisted.
 */
export interface ChatModelPreferences {
    /**
     * Holds the values that apply only to this chat. Write to it to change them.
     */
    readonly layer: InMemoryPreferenceProvider;
    /**
     * Resolves preferences for this chat: the {@link layer} over the application's preferences.
     */
    readonly service: GenericPreferenceService<ChatPreferenceScopeDescriptor>;
}

/**
 * Creates the preferences for a new chat model: an empty in-memory layer above the scopes of the application's preference service.
 */
export const ChatModelPreferencesFactory = Symbol('ChatModelPreferencesFactory');
export type ChatModelPreferencesFactory = () => ChatModelPreferences;
