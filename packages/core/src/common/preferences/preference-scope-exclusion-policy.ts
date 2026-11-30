// *****************************************************************************
// Copyright (C) 2026 JuliaHub and others.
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
import { Event } from '../event.js';
import { PreferenceExclusionContext, PreferenceExclusionPolicy } from './preference-exclusion.js';
import { PreferenceScope } from './preference-scope.js';

/**
 * Workspace and folder settings don't apply to preferences whose schema `scope` is narrower than the settings file,
 * e.g. a VS Code extension's `application` or `machine` settings, which map to {@link PreferenceScope.User}.
 *
 * The policy covers only registered preferences, so it never has to decide before a schema arrives: plugin schemas
 * are often registered after the settings files are read, and providers apply the policies again when the schema changes.
 */
@injectable()
export class PreferenceScopeExclusionPolicy implements PreferenceExclusionPolicy {

    readonly onDidChange: Event<void> = Event.None;

    isExcluded(preferenceName: string, { scope, property }: PreferenceExclusionContext): boolean {
        return (scope === PreferenceScope.Workspace || scope === PreferenceScope.Folder)
            && property?.scope !== undefined
            && property.scope < scope;
    }
}
