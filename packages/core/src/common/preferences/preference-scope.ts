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

/**
 * Describes a scope of a preference service to the type system: its ID, and the key under which an inspection
 * reports the value in the scope. The value in a scope with the inspection key `k` is reported as `kValue`.
 * A preference service is typed by the union of the descriptors of its scopes, see `GenericPreferenceService`.
 */
export interface PreferenceScopeDescriptor<S extends string = string, K extends string = string> {
    readonly id: S;
    readonly inspectionKey: K;
}

/**
 * The descriptors of the built-in scopes. User and Folder keep the inspection keys VS Code uses, `global` and `workspaceFolder`.
 */
export type BuiltInPreferenceScopeDescriptor =
    | PreferenceScopeDescriptor<PreferenceScope.Default, 'default'>
    | PreferenceScopeDescriptor<PreferenceScope.User, 'global'>
    | PreferenceScopeDescriptor<PreferenceScope.Workspace, 'workspace'>
    | PreferenceScopeDescriptor<PreferenceScope.Folder, 'workspaceFolder'>
    | PreferenceScopeDescriptor<PreferenceScope.Session, 'session'>;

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

    /**
     * The inspection key of a built-in scope.
     */
    export type InspectionKey<S extends PreferenceScope> = Extract<BuiltInPreferenceScopeDescriptor, { readonly id: S }>['inspectionKey'];

    const names: Record<PreferenceScope, string> = {
        [Default]: 'Default',
        [User]: 'User',
        [Workspace]: 'Workspace',
        [Folder]: 'Folder',
        [Session]: 'Session'
    };

    const inspectionKeys: Record<PreferenceScope, string> = {
        [Default]: 'default',
        [User]: 'global',
        [Workspace]: 'workspace',
        [Folder]: 'workspaceFolder',
        [Session]: 'session'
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
     * @returns the key under which {@link PreferenceService.inspect} reports the value in the scope, e.g. `global` for `User`.
     */
    export function getInspectionKey<S extends PreferenceScope>(scope: S): InspectionKey<S> {
        return inspectionKeys[scope] as InspectionKey<S>;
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
