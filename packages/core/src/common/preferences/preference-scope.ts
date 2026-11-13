// *****************************************************************************
// Copyright (C) 2019 Ericsson and others.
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

/**
 * An array of preference scopes that are valid in a given context, sorted from more general to more specific
 */
export const ValidPreferenceScopes = Symbol('ValidPreferenceScopes');

/**
 * The identifier of a built-in preference scope.
 *
 * Each member, e.g. `PreferenceScope.User`, is both a value and the type of that value.
 * Scopes are identified by string, so their order is not part of their identity: precedence is the
 * position in {@link ValidPreferenceScopes}.
 */
export type PreferenceScope = PreferenceScope.Default | PreferenceScope.User | PreferenceScope.Workspace | PreferenceScope.Folder | PreferenceScope.Session;

export namespace PreferenceScope {
    export const Default = 'default';
    export type Default = typeof Default;
    export const User = 'user';
    export type User = typeof User;
    export const Workspace = 'workspace';
    export type Workspace = typeof Workspace;
    export const Folder = 'folder';
    export type Folder = typeof Folder;
    /**
     * Process-lifetime, in-memory scope used by `--session-preference` CLI overrides.
     * Has the highest precedence and is never persisted to disk.
     */
    export const Session = 'session';
    export type Session = typeof Session;

    const names: Record<PreferenceScope, string> = {
        [Default]: 'Default',
        [User]: 'User',
        [Workspace]: 'Workspace',
        [Folder]: 'Folder',
        [Session]: 'Session'
    };

    export function is(scope: unknown): scope is PreferenceScope {
        return typeof scope === 'string' && getScopes().includes(scope as PreferenceScope);
    }

    /**
     * @returns preference scopes from lowest to highest precedence: Default -> Session.
     */
    export function getScopes(): PreferenceScope[] {
        return [Default, User, Workspace, Folder, Session];
    }

    /**
     * @returns preference scopes from highest to lowest precedence: Session -> Default.
     */
    export function getReversedScopes(): PreferenceScope[] {
        return getScopes().reverse();
    }

    /**
     * @returns the name of the scope as it was spelled in the former enum, e.g. `User`.
     */
    export function getName(scope: PreferenceScope): string {
        return names[scope];
    }

    /**
     * @returns the names of the scopes up to and including `scope`, from lowest to highest precedence.
     */
    export function getScopeNames(scope?: PreferenceScope): string[] {
        if (scope === undefined) {
            return [];
        }
        const scopes = getScopes();
        return scopes.slice(0, scopes.indexOf(scope) + 1).map(getName);
    }
}
