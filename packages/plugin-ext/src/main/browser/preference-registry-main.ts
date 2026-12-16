// *****************************************************************************
// Copyright (C) 2018 Red Hat, Inc. and others.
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
    PreferenceService,
    PreferenceServiceImpl,
    PreferenceScope,
    PreferenceProviderProvider,
    PreferenceSchemaService,
    PreferenceConfigurations
} from '@theia/core/lib/common/preferences';
import { interfaces } from '@theia/core/shared/inversify';
import {
    MAIN_RPC_CONTEXT,
    PreferenceRegistryExt,
    PreferenceRegistryMain,
    PreferenceData,
} from '../../common/plugin-api-rpc.js';
import { RPCProtocol } from '../../common/rpc-protocol.js';
import { ConfigurationTarget } from '../../plugin/types-impl.js';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { FileStat } from '@theia/filesystem/lib/common/files';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';

export function getPreferences(preferenceProviderProvider: PreferenceProviderProvider, rootFolders: FileStat[]): PreferenceData {
    const folders = rootFolders.map(root => root.resource.toString());
    // Session-scoped values are process-lifetime CLI overrides (see PreferenceScope.Session).
    // The plugin-side `parse()` in `preference-registry.ts` only reads up to Folder, so
    // shipping session data across would leak potentially security-sensitive overrides
    // (e.g. AI tool auto-approval) into the plugin host without any consumer on the other
    // side. Exclude the scope explicitly until plugins can opt in to session values.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return PreferenceScope.getScopes().reduce((result: { [key: number]: any }, scope: PreferenceScope) => {
        if (scope === PreferenceScope.Session) {
            return result;
        }
        result[scope] = {};
        const provider = preferenceProviderProvider(scope);
        if (provider) {
            if (scope === PreferenceScope.Folder) {
                for (const f of folders) {
                    const folderPrefs = provider.getPreferences(f);
                    result[scope][f] = folderPrefs;
                }
            } else {
                result[scope] = provider.getPreferences();
            }
        }
        return result;
    }, {} as PreferenceData);
}

export class PreferenceRegistryMainImpl implements PreferenceRegistryMain, Disposable {
    private readonly proxy: PreferenceRegistryExt;
    private readonly preferenceService: PreferenceService;
    private readonly schemaService: PreferenceSchemaService;
    private readonly configurations: PreferenceConfigurations;

    protected readonly toDispose = new DisposableCollection();

    constructor(prc: RPCProtocol, container: interfaces.Container) {
        this.proxy = prc.getProxy(MAIN_RPC_CONTEXT.PREFERENCE_REGISTRY_EXT);
        this.preferenceService = container.get(PreferenceService);
        this.schemaService = container.get(PreferenceSchemaService);
        this.configurations = container.get(PreferenceConfigurations);
        const preferenceProviderProvider = container.get<PreferenceProviderProvider>(PreferenceProviderProvider);
        const preferenceServiceImpl = container.get(PreferenceServiceImpl);
        const workspaceService = container.get(WorkspaceService);

        this.toDispose.push(preferenceServiceImpl.onPreferencesChanged(changes => {
            // it HAS to be synchronous to propagate changes before update/remove response

            const roots = workspaceService.tryGetRoots();
            const data = getPreferences(preferenceProviderProvider, roots);
            const eventData = changes.map(({ scope, domain, preferenceName, affectedOverrides}) => {
                const extScope = scope === PreferenceScope.User ? undefined : domain?.[0];
                return { preferenceName, scope: extScope, affectedOverrides };
            });
            this.proxy.$acceptConfigurationChanged(data, eventData);
        }));
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    async $updateConfigurationOption(target: boolean | ConfigurationTarget | undefined,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        key: string, value: any, resource?: string, withLanguageOverride?: boolean, overrideIdentifier?: string): Promise<void> {
        const scope = this.parseConfigurationTarget(key, target, resource);
        if (this.useOverrideIdentifier(key, scope, withLanguageOverride, resource, overrideIdentifier)) {
            await this.preferenceService.set(key, value, scope, resource, overrideIdentifier);
        } else {
            await this.preferenceService.set(key, value, scope, resource);
        }
    }

    async $removeConfigurationOption(target: boolean | ConfigurationTarget | undefined,
        key: string, resource?: string, withLanguageOverride?: boolean, overrideIdentifier?: string): Promise<void> {
        const scope = this.parseConfigurationTarget(key, target, resource);
        if (this.useOverrideIdentifier(key, scope, withLanguageOverride, resource, overrideIdentifier)) {
            await this.preferenceService.set(key, undefined, scope, resource, overrideIdentifier);
        } else {
            await this.preferenceService.set(key, undefined, scope, resource);
        }
    }

    private parseConfigurationTarget(key: string, target?: boolean | ConfigurationTarget, resource?: string): PreferenceScope {
        if (typeof target === 'boolean') {
            return target ? PreferenceScope.User : PreferenceScope.Workspace;
        }
        switch (target) {
            case ConfigurationTarget.Global:
                return PreferenceScope.User;
            case ConfigurationTarget.Workspace:
                return PreferenceScope.Workspace;
            case ConfigurationTarget.WorkspaceFolder:
                return PreferenceScope.Folder;
            default:
                return resource && this.isValidInFolder(key)
                    ? PreferenceScope.Folder
                    : PreferenceScope.Workspace;
        }
    }

    /** A key inside a section such as `launch` or `tasks` is not registered itself, so the section's scope applies to it. */
    private isValidInFolder(key: string): boolean {
        const section = key.split('.', 1)[0];
        const name = !this.schemaService.getSchemaProperty(key) && this.configurations.isSectionName(section) ? section : key;
        return this.schemaService.isValidInScope(name, PreferenceScope.Folder);
    }

    // If the caller does not set `withLanguageOverride = true`, we have to check whether the setting exists with that override already.
    protected useOverrideIdentifier(key: string, scope: PreferenceScope, withLanguageOverride?: boolean, resource?: string, overrideIdentifier?: string): boolean {
        if (withLanguageOverride) {
            return true;
        }
        if (!overrideIdentifier) {
            return false;
        }
        const value = this.preferenceService.inspectInScope(key, scope, resource, overrideIdentifier);
        return value !== undefined;
    }

}
