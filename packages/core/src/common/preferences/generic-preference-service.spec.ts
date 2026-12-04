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
    GenericPreferenceInspection, GenericPreferenceService, PreferenceChange, PreferenceInspection, PreferenceScopeOf, PreferenceService
} from './preference-service.js';

// Compile-time checks. They are type-checked when the package is compiled and have no runtime effect.

type ChatScopes = BuiltInPreferenceScopeDescriptor | PreferenceScopeDescriptor<'chat', 'chat'>;

/** The scopes of the root service are the built-in scopes. */
export const rootScopes: PreferenceScope = '' as PreferenceScopeOf<BuiltInPreferenceScopeDescriptor>;

/** The root service reports the inspection it always has and can be used where any preference service is expected. */
export function checkRootService(service: PreferenceService): GenericPreferenceService<PreferenceScopeDescriptor> {
    const inspection: PreferenceInspection<number> | undefined = service.inspect<number>('x');
    const asGeneric: GenericPreferenceInspection<BuiltInPreferenceScopeDescriptor, number> | undefined = inspection;
    // @ts-expect-error `chat` is not a scope of the root service
    service.inspect('x')?.chatValue;
    // @ts-expect-error `chat` is not a scope of the root service
    service.set('x', 1, 'chat');
    service.onPreferenceChanged((change: PreferenceChange) => change.scope);
    expect(asGeneric).not.equal(undefined);
    return service;
}

/** A service with an added scope reports it in inspections, changes and writes. */
export function checkServiceWithAddedScope(service: GenericPreferenceService<ChatScopes>): GenericPreferenceService<PreferenceScopeDescriptor> {
    const chatValue: number | undefined = service.inspect<number>('x')?.chatValue;
    const globalValue: number | undefined = service.inspect<number>('x')?.globalValue;
    service.set('x', chatValue ?? globalValue, 'chat');
    service.onPreferenceChanged(change => {
        const scope: PreferenceScope | 'chat' = change.scope;
        return scope;
    });
    // @ts-expect-error `bogus` is not a scope of this service
    service.set('x', 1, 'bogus');
    return service;
}

/** Code that works with any service reads the value of a scope by its inspection key. */
export function checkAnyService(service: GenericPreferenceService<PreferenceScopeDescriptor>): number | undefined {
    const inspection = service.inspect<number>('x');
    // @ts-expect-error the scopes of the service aren't known
    inspection?.globalValue;
    service.set('x', 1, 'anything');
    return inspection && GenericPreferenceInspection.getValue(inspection, 'global');
}

/** A service without the Workspace scope doesn't report a value for it. */
export function checkServiceWithoutScope(service: GenericPreferenceService<PreferenceScopeDescriptor<PreferenceScope.User, 'global'>>): void {
    // @ts-expect-error the service has no Workspace scope
    service.inspect('x')?.workspaceValue;
}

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
