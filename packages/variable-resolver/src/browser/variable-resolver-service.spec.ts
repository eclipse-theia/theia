// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH.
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
import { VariableRegistry } from './variable.js';
import { VariableResolverService } from './variable-resolver-service.js';

function setup(): VariableResolverService {
    const registry = new VariableRegistry();
    registry.registerVariable({
        name: 'echo',
        description: 'Echoes its argument back',
        resolve: (_context, argument) => argument
    });
    const service = new VariableResolverService();
    (service as any).variableRegistry = registry;
    return service;
}

describe('VariableResolverService', () => {
    it('resolves variables without arguments', async () => {
        const service = setup();
        // No argument: the resolver returns undefined, so the variable
        // is left unresolved and the original text is preserved.
        expect(await service.resolve('${echo}')).to.equal('${echo}');
    });

    it('resolves variables with a single-colon argument', async () => {
        const service = setup();
        expect(await service.resolve('${echo:hello}')).to.equal('hello');
    });

    it('preserves colons inside variable arguments', async () => {
        const service = setup();
        expect(await service.resolve('${echo:arg:with:colons}')).to.equal('arg:with:colons');
        expect(await service.resolve('prefix ${echo:host:8080/path} suffix')).to.equal('prefix host:8080/path suffix');
    });
});
