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
import { ToolRequest } from './language-model.js';
import { ToolInvocationRegistryImpl } from './tool-invocation-registry.js';

function makeTool(id: string): ToolRequest {
    return {
        id,
        name: id,
        parameters: { properties: {} },
        handler: async () => ({ content: [] })
    };
}

describe('ToolInvocationRegistryImpl.getFunctions', () => {
    it('returns all requested tools in order', () => {
        const registry = new ToolInvocationRegistryImpl();
        registry.registerTool(makeTool('first'));
        registry.registerTool(makeTool('second'));

        expect(registry.getFunctions('first', 'second').map(tool => tool.id)).to.deep.equal(['first', 'second']);
    });

    it('skips tool IDs that are not registered instead of throwing', () => {
        const registry = new ToolInvocationRegistryImpl();
        registry.registerTool(makeTool('known'));

        expect(() => registry.getFunctions('known', 'missing', 'also-missing')).to.not.throw();
        expect(registry.getFunctions('known', 'missing', 'also-missing').map(tool => tool.id)).to.deep.equal(['known']);
        expect(registry.getFunctions('missing')).to.deep.equal([]);
    });
});
