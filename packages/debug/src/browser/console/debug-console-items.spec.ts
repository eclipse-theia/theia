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

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
const disableJSDOM = enableJSDOM();
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import { DebugProtocol } from '@vscode/debugprotocol';
import { DebugSession } from '../debug-session.js';
import { DebugScope, DebugVariable, ExpressionContainer, ExpressionItem } from './debug-console-items.js';

disableJSDOM();

interface TestSession {
    requests: Array<{ command: string, args: unknown }>;
    forgottenScopes: number;
    changes: number;
    debugSession: DebugSession;
}

function createSession(): TestSession {
    const session: TestSession = {
        requests: [],
        forgottenScopes: 0,
        changes: 0,
        debugSession: {
            capabilities: { supportsSetVariable: true },
            currentFrame: { forgetScopes: () => session.forgottenScopes++ },
            sendRequest: async (command: string, args: { value: string }) => {
                session.requests.push({ command, args });
                return { body: { value: args.value } };
            },
            fireDidChange: () => session.changes++
        } as unknown as DebugSession
    };
    return session;
}

function createVariable(session: TestSession, name: string, parent: ExpressionContainer): DebugVariable {
    const variable: DebugProtocol.Variable = { name, value: '42', variablesReference: 0 };
    return new DebugVariable(() => session.debugSession, variable, parent);
}

describe('DebugVariable', () => {

    describe('setValue', () => {

        it('sets the value with a setVariable request on the parent container', async () => {
            const session = createSession();
            const scope = new DebugScope({ name: 'Local', variablesReference: 3, expensive: false }, () => session.debugSession, 0);
            const variable = createVariable(session, 'counter', scope);

            await variable.setValue('100');

            expect(session.requests).to.deep.equal([{ command: 'setVariable', args: { variablesReference: 3, name: 'counter', value: '100' } }]);
            expect(variable.value).to.equal('100');
            expect(session.changes).to.equal(1);
        });

        it('keeps the scopes of the current frame if the variable belongs to a scope', async () => {
            const session = createSession();
            const scope = new DebugScope({ name: 'Local', variablesReference: 3, expensive: false }, () => session.debugSession, 0);
            const parent = createVariable(session, 'state', scope);
            const variable = createVariable(session, 'counter', parent);

            await variable.setValue('100');

            expect(session.forgottenScopes).to.equal(0);
        });

        it('refreshes the scopes of the current frame if the variable belongs to an expression', async () => {
            const session = createSession();
            const expression = new ExpressionItem('state', () => session.debugSession);
            const parent = createVariable(session, 'nested', expression);
            const variable = createVariable(session, 'counter', parent);

            await variable.setValue('100');

            expect(session.forgottenScopes).to.equal(1);
        });

    });

});
