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

import { expect } from 'chai';
import { BuiltInPreferenceScopeDescriptor, PreferenceScope, PreferenceScopeDescriptor } from './preference-scope.js';
import {
    GenericPreferenceInspection, GenericPreferenceService, PreferenceInspection, PreferenceScopeOf, PreferenceService
} from './preference-service.js';

// Compile-time checks: each entry of `TypeChecks` must be `true`, or the package doesn't compile.

type Equals<A, B> = [A] extends [B] ? [B] extends [A] ? true : false : false;
type Extends<A, B> = [A] extends [B] ? true : false;
type Not<T extends boolean> = T extends true ? false : true;
type Assert<T extends true> = T;

type ChatScopes = BuiltInPreferenceScopeDescriptor | PreferenceScopeDescriptor<'chat', 'chat'>;
type AnyScopes = PreferenceScopeDescriptor;
type UserOnly = PreferenceScopeDescriptor<PreferenceScope.User, 'global'>;
type ScopeParameter<D extends AnyScopes> = Parameters<GenericPreferenceService<D>['set']>[2];

export type TypeChecks = [
    // The scopes of the root service are the built-in scopes, and it accepts no other.
    Assert<Equals<PreferenceScopeOf<BuiltInPreferenceScopeDescriptor>, PreferenceScope>>,
    Assert<Equals<ScopeParameter<BuiltInPreferenceScopeDescriptor>, PreferenceScope | undefined>>,
    // The root service reports the inspection it always has, without values for scopes it doesn't have.
    Assert<Extends<PreferenceInspection<number>, GenericPreferenceInspection<BuiltInPreferenceScopeDescriptor, number>>>,
    Assert<Not<Extends<'chatValue', keyof PreferenceInspection>>>,
    // The root service can be used where any preference service is expected.
    Assert<Extends<PreferenceService, GenericPreferenceService<AnyScopes>>>,
    Assert<Extends<GenericPreferenceService<ChatScopes>, GenericPreferenceService<AnyScopes>>>,
    // A service with an added scope reports it in inspections, changes and writes, and accepts no unknown scope.
    Assert<Equals<GenericPreferenceInspection<ChatScopes, number>['chatValue'], number | undefined>>,
    Assert<Equals<GenericPreferenceInspection<ChatScopes, number>['globalValue'], number | undefined>>,
    Assert<Equals<ScopeParameter<ChatScopes>, PreferenceScope | 'chat' | undefined>>,
    // When the scopes aren't known, the inspection has no field per scope: use `GenericPreferenceInspection.getValue`.
    Assert<Not<Extends<'globalValue', keyof GenericPreferenceInspection<AnyScopes>>>>,
    // A service without the Workspace scope doesn't report a value for it.
    Assert<Not<Extends<'workspaceValue', keyof GenericPreferenceInspection<UserOnly>>>>,
];

describe('GenericPreferenceInspection', () => {

    it('getValue() returns the value reported for an inspection key', () => {
        const inspection: GenericPreferenceInspection<ChatScopes, number> = { preferenceName: 'x', value: 2, globalValue: 1, chatValue: 2 };
        expect(GenericPreferenceInspection.getValue(inspection, 'global')).equal(1);
        expect(GenericPreferenceInspection.getValue(inspection, 'chat')).equal(2);
        expect(GenericPreferenceInspection.getValue(inspection, 'workspace')).equal(undefined);
    });

    it('the built-in scopes report their values under the fields of PreferenceInspection', () => {
        const fields = PreferenceScope.getScopes().map(scope => `${PreferenceScope.getInspectionKey(scope)}Value`);
        const expected: (keyof PreferenceInspection)[] = ['defaultValue', 'globalValue', 'workspaceValue', 'workspaceFolderValue', 'sessionValue'];
        expect(fields).deep.equal(expected);
    });
});
