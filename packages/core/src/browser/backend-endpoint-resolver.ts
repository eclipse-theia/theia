// *****************************************************************************
// Copyright (C) 2026 STMicroelectronics and others.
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

import type { Endpoint } from './endpoint.js';

export const BackendEndpointResolver = Symbol('BackendEndpointResolver');

/**
 * Makes the address of the backend known to the {@link Endpoint}, for a frontend that starts before the
 * backend listens, as the Electron frontend does. The connection to the backend waits for it, and the
 * frontend application starts its contributions once it is resolved. Without a binding, the address of
 * the backend is known from the start.
 */
export interface BackendEndpointResolver {
    /**
     * Resolves once the {@link Endpoint} builds the URLs of the backend. Every call returns the same promise.
     */
    resolve(): Promise<void>;
}
