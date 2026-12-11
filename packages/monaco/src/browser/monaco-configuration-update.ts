// *****************************************************************************
// Copyright (C) 2026 josunghoon and others.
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

import { PreferenceScope, PreferenceService } from '@theia/core/lib/common/preferences';
import {
    ConfigurationTarget, IConfigurationOverrides, IConfigurationUpdateOverrides, isConfigurationOverrides, isConfigurationUpdateOverrides
} from '@theia/monaco-editor-core/esm/vs/platform/configuration/common/configuration.js';

/**
 * Maps the target that Monaco passes to `IConfigurationService.updateValue` to a preference scope.
 * `undefined` for the targets that have no scope to write to.
 */
function toPreferenceScope(target: ConfigurationTarget): PreferenceScope | undefined {
    switch (target) {
        case ConfigurationTarget.APPLICATION:
        case ConfigurationTarget.USER:
        case ConfigurationTarget.USER_LOCAL:
        case ConfigurationTarget.USER_REMOTE:
            return PreferenceScope.User;
        case ConfigurationTarget.WORKSPACE: return PreferenceScope.Workspace;
        case ConfigurationTarget.WORKSPACE_FOLDER: return PreferenceScope.Folder;
        case ConfigurationTarget.MEMORY: return PreferenceScope.Session;
        default: return undefined;
    }
}

/**
 * Implements Monaco's `IConfigurationService.updateValue` with the preference service, keeping the target
 * and the resource that Monaco passes. Without a target, the preference service picks the scope.
 */
export function updateValueFromMonaco(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    preferences: PreferenceService, key: string, value: any,
    arg3?: ConfigurationTarget | IConfigurationOverrides | IConfigurationUpdateOverrides, arg4?: ConfigurationTarget
): Promise<void> {
    const overrides = isConfigurationUpdateOverrides(arg3)
        ? { resource: arg3.resource, overrideIdentifier: arg3.overrideIdentifiers?.[0] }
        : isConfigurationOverrides(arg3) ? arg3 : undefined;
    const target = overrides ? arg4 : arg3 as ConfigurationTarget | undefined;
    const resourceUri = overrides?.resource?.toString();
    const overrideIdentifier = overrides?.overrideIdentifier ?? undefined;
    const scope = target === undefined ? undefined : toPreferenceScope(target);
    if (scope === undefined || (scope === PreferenceScope.Folder && !resourceUri)) {
        return preferences.updateValue(key, value, resourceUri, overrideIdentifier);
    }
    return preferences.set(key, value, scope, resourceUri, overrideIdentifier);
}
