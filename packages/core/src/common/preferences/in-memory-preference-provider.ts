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

import { JSONObject, JSONValue } from '@lumino/coreutils';
import { injectable, unmanaged } from 'inversify';
import { PreferenceProviderDataChange } from './preference-provider.js';
import { PreferenceProviderImpl } from './preference-provider-impl.js';
import { PreferenceScope, PreferenceScopeId } from './preference-scope.js';

/**
 * A preference provider that holds its values in memory, for a scope that a feature adds to a preference service of its
 * own, e.g. the settings of one chat. Its owner writes the values with {@link setPreference}. It is ready when created.
 */
@injectable()
export class InMemoryPreferenceProvider extends PreferenceProviderImpl {
    protected readonly preferences = new Map<string, JSONValue>();

    /**
     * The values are lost when the application is closed.
     */
    readonly transient = true;

    /**
     * @param scope the ID of the scope the provider stands for. It is reported as the scope of its changes.
     */
    constructor(@unmanaged() protected readonly scope: PreferenceScopeId) {
        super();
        this._ready.resolve();
    }

    getPreferences(): JSONObject {
        const result: JSONObject = {};
        for (const [name, value] of this.preferences) {
            result[name] = value;
        }
        return result;
    }

    async setPreference(key: string, value: JSONValue | undefined, _resourceUri?: string, overrideIdentifier?: string): Promise<boolean> {
        const storageKey = overrideIdentifier ? `[${overrideIdentifier}].${key}` : key;
        const oldValue = this.preferences.get(storageKey);
        if (value === undefined) {
            if (!this.preferences.has(storageKey)) {
                return false;
            }
            this.preferences.delete(storageKey);
        } else {
            this.preferences.set(storageKey, value);
        }
        const change: PreferenceProviderDataChange = {
            preferenceName: key,
            newValue: value,
            oldValue,
            // Provider changes are typed by the built-in scopes; the service compares the scope by ID.
            scope: this.scope as PreferenceScope,
            overrideIdentifier
        };
        await this.emitPreferencesChangedEvent([change]);
        return true;
    }
}
