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

import { inject, injectable } from 'inversify';
import { OS, OSBackendProvider, OSBackendProviderPath } from '../../common/os.js';
import { RemoteConnectionProvider, ServiceConnectionProvider } from '../../browser/messaging/service-connection-provider.js';
import { getLocalPort } from './electron-local-ws-connection-source.js';

/**
 * The operating system of the backend in the Electron frontend.
 *
 * The local backend runs on the machine of the frontend, so its operating system is known without asking it.
 * This lets the `OSPreloadContribution` finish while the backend is still starting. The backend of a window
 * that connects to a remote backend, which carries the `localPort` parameter in its URL, is asked.
 */
@injectable()
export class ElectronOSBackendProvider implements OSBackendProvider {

    @inject(RemoteConnectionProvider)
    protected readonly connectionProvider: ServiceConnectionProvider;

    protected remoteProvider: OSBackendProvider | undefined;

    getBackendOS(): Promise<OS.Type> {
        if (this.isLocalBackend()) {
            return Promise.resolve(OS.type());
        }
        return this.getRemoteProvider().getBackendOS();
    }

    protected isLocalBackend(): boolean {
        return !getLocalPort();
    }

    protected getRemoteProvider(): OSBackendProvider {
        return this.remoteProvider ??= this.connectionProvider.createProxy<OSBackendProvider>(OSBackendProviderPath);
    }
}
