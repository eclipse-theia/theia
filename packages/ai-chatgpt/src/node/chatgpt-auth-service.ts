// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH.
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

import { Disposable } from '@theia/core';
import { ChatGptAuthenticationMode, ChatGptAuthService, ChatGptAuthServiceClient, ChatGptCredentials } from '../common/index.js';
import { CHATGPT_CALLBACK_HOST, CHATGPT_CALLBACK_PATH, CHATGPT_CALLBACK_PORT } from './chatgpt-oauth.js';

export const ChatGptBackendAuthService = Symbol('ChatGptBackendAuthService');

/** Backend-only session. Credentials and client registration must never be exposed through RPC. */
export interface ChatGptBackendAuthSession extends ChatGptAuthService {
    getCredentials(clientId?: string, sessionId?: string): Promise<ChatGptCredentials | undefined>;
    addClient(client: ChatGptAuthServiceClient): Disposable;
}

/** Routes backend consumers to the selected authentication mode. */
export interface ChatGptBackendAuthService extends ChatGptBackendAuthSession {
    /** Select a mode at startup to release pending auth requests. Later mode changes sign out the previous session. */
    setAuthenticationMode(mode: ChatGptAuthenticationMode): Promise<void>;
}

export const ChatGptAuthServiceConfig = Symbol('ChatGptAuthServiceConfig');

/** Application-level backend configuration, not user preferences. */
export interface ChatGptAuthServiceConfig {
    readonly agentName: string;
    /** OpenAI OSS authorization requires the literal HTTP loopback host 127.0.0.1. */
    readonly callbackHost: string;
    readonly callbackPort: number;
    readonly callbackPath: string;
    /** Application identifier in chatgpt_<storageId>.json. */
    readonly storageId: string;
}

export const DEFAULT_CHATGPT_AUTH_SERVICE_CONFIG: ChatGptAuthServiceConfig = {
    agentName: 'Theia',
    callbackHost: CHATGPT_CALLBACK_HOST,
    callbackPort: CHATGPT_CALLBACK_PORT,
    callbackPath: CHATGPT_CALLBACK_PATH,
    storageId: 'theia'
};
