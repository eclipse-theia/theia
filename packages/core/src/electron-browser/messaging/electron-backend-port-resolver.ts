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

import { injectable } from 'inversify';
import type { BackendEndpointResolver } from '../../browser/backend-endpoint-resolver.js';
import { BACKEND_PORT_PARAM } from '../../electron-common/electron-api.js';

export const ElectronBackendPortResolver = Symbol('ElectronBackendPortResolver');

/**
 * Resolution of the backend port in the Electron frontend.
 *
 * The main process loads the window content as soon as the window exists, while the backend is still
 * starting, so the URL it loads does not carry the port of the backend. The generated `index.js` starts
 * the resolution once the `frontendPreload` modules are loaded, and does not wait for it: the frontend
 * modules load and the application starts in the meantime. The connection to the backend and the frontend
 * contributions wait for the port, so that `Endpoint` and every other reader of `location.search` find it
 * in the URL as before.
 */
export interface ElectronBackendPortResolver extends BackendEndpointResolver {
    /**
     * Put the port of the backend into the `port` parameter of the window URL, unless the URL carries one
     * already, as for a window that connects to a remote backend. Resolves once the backend is listening.
     * Every call returns the same promise.
     */
    resolve(): Promise<void>;
}

@injectable()
export class ElectronBackendPortResolverImpl implements ElectronBackendPortResolver {

    protected resolution: Promise<void> | undefined;

    resolve(): Promise<void> {
        return this.resolution ??= this.doResolve();
    }

    protected async doResolve(): Promise<void> {
        if (new URL(location.href).searchParams.get(BACKEND_PORT_PARAM)) {
            return;
        }
        const port = await this.getBackendPort();
        // The frontend runs while the port is requested and may change the URL meanwhile, e.g. its fragment.
        const url = new URL(location.href);
        url.searchParams.set(BACKEND_PORT_PARAM, port.toString());
        history.replaceState(history.state, '', url);
    }

    /**
     * The port of the local backend, from the main process. The preload script requests it when the window
     * starts loading, so that the request overlaps with loading the frontend.
     */
    protected getBackendPort(): Promise<number> {
        return window.electronTheiaCore.getBackendPort();
    }
}
