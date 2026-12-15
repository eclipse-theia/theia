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

import { JSONValue } from '@lumino/coreutils';
import { inject, injectable, named, optional, postConstruct } from 'inversify';
import { InMemoryPreferenceProvider } from './in-memory-preference-provider.js';
import { PreferenceProviderDataChange } from './preference-provider.js';
import { Deferred } from '../promise-util.js';
import { PreferenceScope } from './preference-scope.js';
import { ILogger } from '../logger.js';
import { PreferenceConfigurations } from './preference-configurations.js';
import URI from '../uri.js';

/**
 * The URI of the document that shows the values of the Session scope. Named like the settings files,
 * so that it is edited as JSON with comments.
 */
export const SESSION_PREFERENCES_URI = new URI('session-preferences:/settings.json');

/**
 * A value with which the Session scope starts.
 */
export interface SessionPreferenceValue {
    preferenceName: string;
    value: JSONValue;
    overrideIdentifier?: string;
}

export const SessionPreferenceSource = Symbol('SessionPreferenceSource');
/**
 * Supplies the values with which the Session scope starts, e.g. those passed with `--session-preference`.
 */
export interface SessionPreferenceSource {
    /**
     * @returns the initial values of the Session scope. The promise shouldn't reject: report a failure and resolve with the values that could be read.
     */
    getInitialPreferences(): Promise<SessionPreferenceValue[]>;
}

/**
 * In-memory preference provider used for process-lifetime overrides such as those
 * supplied via the `--session-preference` CLI option. Values live in memory only
 * and are dropped when the process exits.
 *
 * The provider loads its initial values from the {@link SessionPreferenceSource} before it is ready, so they are in place
 * when the preference service is ready.
 */
@injectable()
export class SessionPreferenceProvider extends InMemoryPreferenceProvider {

    constructor() {
        super(PreferenceScope.Session);
    }

    /**
     * Resolved once the initial values are loaded. The base class is ready when constructed.
     */
    protected readonly initialValuesLoaded = new Deferred<void>();

    override get ready(): Promise<void> {
        return this.initialValuesLoaded.promise;
    }

    /**
     * Bound by `@theia/preferences`. An application without it has no initial Session values.
     */
    @inject(SessionPreferenceSource) @optional()
    protected readonly source?: SessionPreferenceSource;

    @inject(ILogger) @named('core:SessionPreferenceProvider')
    protected readonly logger: ILogger;

    @postConstruct()
    protected init(): void {
        this.loadInitialPreferences()
            .catch(error => this.logger.error('Failed to load the initial values of the Session scope:', error))
            .then(() => this.initialValuesLoaded.resolve());
    }

    protected async loadInitialPreferences(): Promise<void> {
        const initialValues = await this.source?.getInitialPreferences() ?? [];
        if (initialValues.length === 0) {
            return;
        }
        const changes: PreferenceProviderDataChange[] = [];
        for (const { preferenceName, value, overrideIdentifier } of initialValues) {
            const storageKey = overrideIdentifier ? `[${overrideIdentifier}].${preferenceName}` : preferenceName;
            const oldValue = this.preferences.get(storageKey);
            this.preferences.set(storageKey, value);
            changes.push({ preferenceName, newValue: value, oldValue, scope: PreferenceScope.Session, overrideIdentifier });
        }
        await this.emitPreferencesChangedEvent(changes);
    }

    override canHandleScope(scope: PreferenceScope): boolean {
        return scope === PreferenceScope.Session;
    }

    @inject(PreferenceConfigurations) @optional()
    protected readonly configurations?: PreferenceConfigurations;

    /**
     * @returns {@link SESSION_PREFERENCES_URI} for the settings. The Session scope has no other sections.
     */
    override getConfigUri(resourceUri?: string, sectionName?: string): URI | undefined {
        const isSettings = sectionName === undefined || sectionName === (this.configurations?.getConfigName() ?? 'settings');
        return isSettings ? SESSION_PREFERENCES_URI : undefined;
    }
}
