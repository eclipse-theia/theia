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
 * The built-in preference scopes.
 *
 * The numeric values follow the precedence of the built-in scopes, so existing code that compares them keeps working.
 * They are kept for compatibility only: a preference service takes precedence from the position of a scope in its list
 * of scopes, see {@link ValidPreferenceScopes}. Scopes added by applications have string IDs, see {@link PreferenceScopeId}.
 * They have no place in the numeric order, so the compiler rejects comparing a `PreferenceScopeId` with a built-in scope
 * (`id >= PreferenceScope.Folder`).
 */
export enum PreferenceScope {
    Default,
    User,
    Workspace,
    Folder,
    /**
     * Process-lifetime, in-memory scope used by `--session-preference` CLI overrides.
     * Has the highest precedence and is never persisted to disk.
     */
    Session
}

/**
 * The ID of any preference scope: a built-in {@link PreferenceScope}, or the string ID of a scope that an application adds.
 */
export type PreferenceScopeId = PreferenceScope | string;

/**
 * Describes a scope of a preference service to the type system: its ID, and the key under which an inspection
 * reports the value in the scope. The value in a scope with the inspection key `k` is reported as `kValue`.
 * A preference service is typed by the union of the descriptors of its scopes, see `GenericPreferenceService`.
 */
export interface PreferenceScopeDescriptor<S extends PreferenceScopeId = PreferenceScopeId, K extends string = string> {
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
    /**
     * The inspection key of a built-in scope.
     */
    export type InspectionKey<S extends PreferenceScope> = Extract<BuiltInPreferenceScopeDescriptor, { readonly id: S }>['inspectionKey'];

    const inspectionKeys: Record<PreferenceScope, string> = {
        [PreferenceScope.Default]: 'default',
        [PreferenceScope.User]: 'global',
        [PreferenceScope.Workspace]: 'workspace',
        [PreferenceScope.Folder]: 'workspaceFolder',
        [PreferenceScope.Session]: 'session'
    };

    export function is(scope: unknown): scope is PreferenceScope {
        return typeof scope === 'number' && getScopes().includes(scope);
    }

    /**
     * @returns preference scopes from lowest to highest precedence: Default -> Session.
     */
    export function getScopes(): PreferenceScope[] {
        return [PreferenceScope.Default, PreferenceScope.User, PreferenceScope.Workspace, PreferenceScope.Folder, PreferenceScope.Session];
    }

    /**
     * @returns preference scopes from highest to lowest precedence: Session -> Default.
     */
    export function getReversedScopes(): PreferenceScope[] {
        return getScopes().reverse();
    }

    /**
     * @returns the name of the scope as it is spelled in the enum, e.g. `User`.
     */
    export function getName(scope: PreferenceScope): string {
        return PreferenceScope[scope];
    }

    /**
     * @returns the key under which {@link PreferenceService.inspect} reports the value in the scope, e.g. `global` for `User`.
     */
    export function getInspectionKey<S extends PreferenceScope>(scope: S): InspectionKey<S> {
        return inspectionKeys[scope] as InspectionKey<S>;
    }

    export function getScopeNames(scope?: PreferenceScope): string[] {
        const names: string[] = [];
        const scopes = getScopes();
        if (scope !== undefined) {
            for (const scopeIndex of scopes) {
                if (scopeIndex <= scope) {
                    names.push(PreferenceScope[scopeIndex]);
                }
            }
        }
        return names;
    }
}
