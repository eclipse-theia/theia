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

import { injectable } from 'inversify';
import { InMemoryPreferenceProvider } from './in-memory-preference-provider.js';
import { PreferenceScope } from './preference-scope.js';

/**
 * In-memory preference provider used for process-lifetime overrides such as those
 * supplied via the `--session-preference` CLI option. Values live in memory only
 * and are dropped when the process exits.
 */
@injectable()
export class SessionPreferenceProvider extends InMemoryPreferenceProvider {

    constructor() {
        super(PreferenceScope.Session);
    }

    override canHandleScope(scope: PreferenceScope): boolean {
        return scope === PreferenceScope.Session;
    }
}
