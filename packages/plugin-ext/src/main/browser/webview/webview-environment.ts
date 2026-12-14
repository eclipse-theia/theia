// *****************************************************************************
// Copyright (C) 2019 TypeFox and others.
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

import { injectable, inject, optional, postConstruct } from '@theia/core/shared/inversify';
import { Endpoint } from '@theia/core/lib/browser/endpoint';
import { BackendEndpointResolver } from '@theia/core/lib/browser/backend-endpoint-resolver';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import URI from '@theia/core/lib/common/uri';
import { WebviewExternalEndpoint } from '../../common/webview-protocol.js';
import { PLUGIN_HOST_FRONTEND } from '../../../common/plugin-protocol.js';
import { environment } from '@theia/core/shared/@theia/application-package/lib/environment';

@injectable()
export class WebviewEnvironment {

    protected _hostPatternPromise: Promise<string>;

    protected readonly externalEndpointHost = new Deferred<string>();

    @inject(EnvVariablesServer)
    protected readonly environments: EnvVariablesServer;

    @inject(BackendEndpointResolver) @optional()
    protected readonly backendEndpointResolver: BackendEndpointResolver | undefined;

    @postConstruct()
    protected init(): void {
        this.doInit();
    }

    protected async doInit(): Promise<void> {
        this._hostPatternPromise = this.getHostPattern();
        try {
            const endpointPattern = await this.hostPatternPromise;
            // This can be created before the frontend knows the address of the backend, which is part of the host in Electron.
            await this.backendEndpointResolver?.resolve();
            const { host } = new Endpoint();
            this.externalEndpointHost.resolve(endpointPattern.replace('{{hostname}}', host));
        } catch (e) {
            this.externalEndpointHost.reject(e);
        }
    }

    get hostPatternPromise(): Promise<string> {
        return this._hostPatternPromise;
    }

    async externalEndpointUrl(): Promise<URI> {
        const host = await this.externalEndpointHost.promise;
        return new Endpoint({
            host,
            path: '/webview'
        }).getRestUrl();
    }

    async externalEndpoint(): Promise<string> {
        return (await this.externalEndpointUrl()).toString(true);
    }

    async resourceRoot(host: string): Promise<string> {
        if (host === PLUGIN_HOST_FRONTEND) {
            return (await this.externalEndpointUrl()).withPath('{{path}}').toString(true);
        }

        // Make sure we preserve the scheme of the resource but convert it into a normal path segment
        // The scheme is important as we need to know if we are requesting a local or a remote resource.
        return (await this.externalEndpointUrl()).resolve('theia-resource/{{scheme}}//{{authority}}/{{path}}').toString(true);
    }

    async cspSource(): Promise<string> {
        return (await this.externalEndpointUrl()).withPath('').withQuery('').withFragment('').toString(true).replace('{{uuid}}', '*');
    }

    protected async getHostPattern(): Promise<string> {
        return environment.electron.is()
            ? WebviewExternalEndpoint.defaultPattern
            : this.environments.getValue(WebviewExternalEndpoint.pattern)
                .then(variable => variable?.value || WebviewExternalEndpoint.defaultPattern);
    }
}
