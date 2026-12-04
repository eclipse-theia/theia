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

import { expect } from 'chai';
import URI from '../uri.js';
import { corePreferenceSchema } from '../core-preferences.js';
import { PreferenceScope } from './preference-scope.js';
import { PreferenceScopeExclusionPolicy } from './preference-scope-exclusion-policy.js';

describe('PreferenceScopeExclusionPolicy', () => {
    const policy = new PreferenceScopeExclusionPolicy();
    const configUri = new URI('file:///settings.json');

    function isExcluded(declared: PreferenceScope | undefined, scope: PreferenceScope, registered = true): boolean {
        return policy.isExcluded('test.preference', { scope, configUri, property: registered ? { type: 'string', scope: declared } : undefined });
    }

    it('excludes a preference from workspace and folder settings when its scope is narrower', () => {
        expect(isExcluded(PreferenceScope.User, PreferenceScope.Workspace)).to.be.true;
        expect(isExcluded(PreferenceScope.User, PreferenceScope.Folder)).to.be.true;
        expect(isExcluded(PreferenceScope.Workspace, PreferenceScope.Folder)).to.be.true;
    });

    it('keeps a preference valid in the scope, one without a declared scope, an unregistered one, and any user setting', () => {
        expect(isExcluded(PreferenceScope.Folder, PreferenceScope.Folder)).to.be.false;
        expect(isExcluded(PreferenceScope.Workspace, PreferenceScope.Workspace)).to.be.false;
        expect(isExcluded(undefined, PreferenceScope.Folder)).to.be.false;
        expect(isExcluded(undefined, PreferenceScope.Folder, false)).to.be.false;
        expect(isExcluded(PreferenceScope.Default, PreferenceScope.User)).to.be.false;
    });

    it('keeps the window title in folder settings, as VS Code does', () => {
        for (const name of ['window.title', 'window.titleSeparator']) {
            expect(policy.isExcluded(name, { scope: PreferenceScope.Folder, configUri, property: corePreferenceSchema.properties[name] }), name).to.be.false;
        }
    });
});
