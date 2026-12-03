// *****************************************************************************
// Copyright (C) 2024 Typefox and others.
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

import { inject, injectable, named } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { CliPreferenceEntry, CliPreference } from '../common/cli-preferences.js';
import { PreferenceService, PreferenceScope } from '@theia/core/lib/common/preferences';
import { ILogger } from '@theia/core';
import { CliPreferencesResolver } from './cli-preferences-resolver.js';

/**
 * Saves the values passed with `--set-preference` to the User scope. The values passed with `--session-preference`
 * are loaded by the Session scope itself, see {@link CliPreferencesResolver}.
 */
@injectable()
export class PreferenceFrontendContribution implements FrontendApplicationContribution {

    @inject(CliPreferencesResolver)
    protected readonly cliPreferencesResolver: CliPreferencesResolver;

    @inject(PreferenceService)
    protected readonly preferenceService: PreferenceService;

    @inject(ILogger) @named('preferences:PreferenceFrontendContribution')
    protected readonly logger: ILogger;

    onStart(): void {
        this.applyCliPreferences();
    }

    protected async applyCliPreferences(): Promise<void> {
        const { persistent } = await this.cliPreferencesResolver.resolve();

        // `preferenceService.set()` needs the target provider registered in the providers
        // map, which only happens once `initializeProviders()` has walked every scope and
        // resolved `ready`. Writing before that returns `undefined` from `getProvider()`
        // and the call throws "Unable to write to ... Settings".
        await this.preferenceService.ready;

        // The Session scope has loaded the `--session-preference` values by now. When the same key also
        // appears in `--set-preference`, writing it to User removes the session value (see `evictSessionOverride`).
        await this.applyAll(persistent, PreferenceScope.User);
    }

    /**
     * Applies a batch of CLI-provided preferences sequentially. A rejection from an
     * individual write (bad key, invalid scope, etc.) is logged and does not abort the
     * remaining writes, and it is not left as an unhandled promise rejection.
     */
    protected async applyAll(entries: ReadonlyArray<CliPreference>, scope: PreferenceScope): Promise<void> {
        for (const entry of entries) {
            try {
                await this.preferenceService.set(entry.preferenceName, entry.value, scope, undefined, entry.overrideIdentifier);
            } catch (e) {
                this.logger.warn(`Failed to apply CLI preference "${CliPreferenceEntry.encodedKey(entry)}" to ${PreferenceScope[scope]} scope:`, e);
            }
        }
    }
}
