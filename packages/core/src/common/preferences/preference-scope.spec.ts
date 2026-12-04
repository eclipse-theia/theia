// *****************************************************************************
// Copyright (C) 2022 TypeFox and others.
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
import { PreferenceScope } from './preference-scope.js';

describe('PreferenceScope', () => {

    it('getScopes() should return the scopes from lowest to highest precedence', () => {
        expect(PreferenceScope.getScopes()).deep.equal(['default', 'user', 'workspace', 'folder', 'session']);
    });

    it('getReversedScopes() should return the scopes from highest to lowest precedence', () => {
        expect(PreferenceScope.getReversedScopes()).deep.equal(['session', 'folder', 'workspace', 'user', 'default']);
    });

    it('getScopeNames() should return the names of scopes up to and including the given one', () => {
        expect(PreferenceScope.getScopeNames(PreferenceScope.Workspace)).deep.equal(['Default', 'User', 'Workspace']);
        expect(PreferenceScope.getScopeNames(PreferenceScope.Default)).deep.equal(['Default']);
        expect(PreferenceScope.getScopeNames(undefined)).deep.equal([]);
    });

    it('getName() returns the name of the scope', () => {
        expect(PreferenceScope.getName(PreferenceScope.Folder)).to.equal('Folder');
    });

    it('is() returns whether a value is a preference scope', () => {
        expect(PreferenceScope.is(PreferenceScope.Default)).to.be.true;
        expect(PreferenceScope.is(PreferenceScope.User)).to.be.true;
        expect(PreferenceScope.is(PreferenceScope.Workspace)).to.be.true;
        expect(PreferenceScope.is(PreferenceScope.Folder)).to.be.true;
        expect(PreferenceScope.is(PreferenceScope.Session)).to.be.true;
        expect(PreferenceScope.is('user')).to.be.true;
        expect(PreferenceScope.is('User')).to.be.false;
        expect(PreferenceScope.is(1)).to.be.false;
        expect(PreferenceScope.is({})).to.be.false;
    });
});
