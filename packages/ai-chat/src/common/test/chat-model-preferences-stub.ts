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

import { interfaces } from '@theia/core/shared/inversify';
import { InMemoryPreferenceProvider } from '@theia/core/lib/common/preferences';
import { CHAT_PREFERENCE_SCOPE, ChatModelPreferences, ChatModelPreferencesFactory } from '../chat-model-preferences.js';

/**
 * Chat preferences for tests that don't use them: an empty layer, and a service that resolves nothing.
 */
export function createChatModelPreferencesStub(): ChatModelPreferences {
    return {
        layer: new InMemoryPreferenceProvider(CHAT_PREFERENCE_SCOPE),
        service: {
            get: () => undefined,
            dispose: () => { }
        } as unknown as ChatModelPreferences['service']
    };
}

/**
 * Binds a {@link ChatModelPreferencesFactory} that creates {@link createChatModelPreferencesStub stubs}.
 */
export function bindChatModelPreferencesStub(bind: interfaces.Bind): void {
    bind(ChatModelPreferencesFactory).toConstantValue(createChatModelPreferencesStub);
}
