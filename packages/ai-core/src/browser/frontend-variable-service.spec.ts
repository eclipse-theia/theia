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
import { DefaultFrontendVariableService } from './frontend-variable-service.js';
import { AIVariable, AIVariableOpener } from '../common/index.js';

describe('DefaultFrontendVariableService.unregisterOpener', () => {
    const variable: AIVariable = { id: 'test.opener', name: 'openerVar', description: 'Opener test variable' };

    function opener(priority: number): AIVariableOpener {
        return {
            canOpen: () => priority,
            open: async () => undefined
        };
    }

    it('does not remove another opener when the same disposable is disposed twice', async () => {
        const service = new DefaultFrontendVariableService({ getContributions: () => [] } as never);
        const first = opener(1);
        const second = opener(2);
        const disposable = service.registerOpener(variable, first);
        service.registerOpener(variable, second);
        disposable.dispose();
        // Disposable.create has no double-dispose guard, so a second dispose
        // must not splice(-1, 1) and drop the last opener.
        disposable.dispose();
        expect(await service.getOpener(variable.name, undefined)).to.equal(second);
    });
});
