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

import { inject, injectable, named, postConstruct } from '@theia/core/shared/inversify';
import { ILogger } from '@theia/core';
import { LaunchArguments } from '@theia/core/lib/common/launch-arguments';
import { SessionPreferenceSource, SessionPreferenceValue } from '@theia/core/lib/common/preferences';
import { WindowLaunchArgs } from '@theia/core/lib/browser/window/window-launch-args';
import { JSONValue } from '@theia/core/shared/@lumino/coreutils';
import { CliPreference, CliPreferenceEntry, CliPreferences } from '../common/cli-preferences.js';

export interface ResolvedCliPreferences {
    /** Values passed with `--session-preference`. */
    session: CliPreference[];
    /** Values passed with `--set-preference`. */
    persistent: CliPreference[];
}

/**
 * Resolves the preferences passed on the command line for this window, and supplies the `--session-preference` values
 * as the initial values of the Session scope.
 *
 * It must not depend on `PreferenceService`, because the Session provider, which the service creates, depends on it.
 */
@injectable()
export class CliPreferencesResolver implements SessionPreferenceSource {

    @inject(CliPreferences)
    protected readonly cliPreferences: CliPreferences;

    @inject(WindowLaunchArgs)
    protected readonly launchArgs: WindowLaunchArgs;

    @inject(ILogger) @named('preferences:CliPreferencesResolver')
    protected readonly logger: ILogger;

    protected resolved: Promise<ResolvedCliPreferences> | undefined;

    @postConstruct()
    protected init(): void {
        // Starts fetching right away, so that the round trip overlaps with the providers that load before the Session scope.
        this.resolve();
    }

    /**
     * @returns the preferences passed on the command line for this window. They are fetched once.
     */
    resolve(): Promise<ResolvedCliPreferences> {
        if (!this.resolved) {
            this.resolved = this.resolveCliPreferences();
        }
        return this.resolved;
    }

    async getInitialPreferences(): Promise<SessionPreferenceValue[]> {
        const { session } = await this.resolve();
        if (session.length > 0) {
            // Log keys only. Values may carry overrides for security-sensitive prefs
            // (e.g. AI tool auto-approval) and should not leak into screenshots or support bundles.
            this.logger.info(`Applying ${session.length} --session-preference value(s):`,
                session.map(entry => CliPreferenceEntry.encodedKey(entry)).join(', '));
        }
        // The values are parsed from JSON.
        return session.map(({ preferenceName, value, overrideIdentifier }) => ({ preferenceName, value: value as JSONValue, overrideIdentifier }));
    }

    /**
     * Resolves the CLI-provided preferences to apply to this window.
     *
     * The shared backend reflects the original cold-start launch (it cannot distinguish between
     * windows), so it supplies the process-wide CLI preferences. A forwarded (second-instance)
     * window additionally carries its own options, provided by the trusted main process, and layers
     * them on top, overriding by key. Merging (rather than replacing) means a plain
     * second-instance window keeps the process-wide values instead of dropping them, while an attach
     * window still gets its own overrides.
     */
    protected async resolveCliPreferences(): Promise<ResolvedCliPreferences> {
        // Fetch both buckets in parallel; both are RPC hops to the same backend.
        const [session, persistent] = await Promise.all([
            this.cliPreferences.getSessionPreferences().catch(e => {
                this.logger.warn('Failed to fetch --session-preference values:', e);
                return [] as CliPreference[];
            }),
            this.cliPreferences.getPreferences().catch(e => {
                this.logger.warn('Failed to fetch --set-preference values:', e);
                return [] as CliPreference[];
            })
        ]);
        const forwarded = this.launchArgs.getLaunchArgs();
        if (forwarded === undefined) {
            return { session, persistent };
        }
        const warn = (message: string) => this.logger.warn(message);
        return {
            session: this.mergeEntries(session, CliPreferenceEntry.parseAll(LaunchArguments.values(forwarded, 'session-preference'), warn)),
            persistent: this.mergeEntries(persistent, CliPreferenceEntry.parseAll(LaunchArguments.values(forwarded, 'set-preference'), warn))
        };
    }

    /**
     * Overlays `overrides` onto `base`, later entries winning per encoded key
     * (`[override].name` or plain name) while preserving order (base first).
     */
    protected mergeEntries(base: ReadonlyArray<CliPreference>, overrides: ReadonlyArray<CliPreference>): CliPreference[] {
        const merged = new Map<string, CliPreference>();
        for (const entry of [...base, ...overrides]) {
            merged.set(CliPreferenceEntry.encodedKey(entry), entry);
        }
        return [...merged.values()];
    }
}
