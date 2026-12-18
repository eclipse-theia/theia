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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }

import { expect } from 'chai';
import { interfaces } from '@theia/core/shared/inversify';
import { Disposable } from '@theia/core/lib/common/disposable';
import { Emitter } from '@theia/core/lib/common/event';
import { BreakpointManager, BreakpointsChangeEvent } from '@theia/debug/lib/browser/breakpoint/breakpoint-manager';
import { FunctionBreakpoint } from '@theia/debug/lib/browser/breakpoint/breakpoint-marker';
import { DebugSessionManager } from '@theia/debug/lib/browser/debug-session-manager';
import { Breakpoint } from '../../../common/plugin-api-rpc-model.js';
import { ConnectionImpl } from '../../../common/connection.js';
import { RPCProtocol } from '../../../common/rpc-protocol.js';
import { DebugMainImpl } from './debug-main.js';

disableJSDOM();

describe('DebugMainImpl', () => {

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    const functionBreakpoint: FunctionBreakpoint = { id: 'id', enabled: true, raw: { name: 'main', condition: 'x > 1', hitCondition: '3' } };
    const functionBreakpointDto: Breakpoint = { id: 'id', enabled: true, functionName: 'main', condition: 'x > 1', hitCondition: '3' };

    let addedFunctionBreakpoints: FunctionBreakpoint[];
    let reportedBreakpoints: Breakpoint[];
    let onDidChangeFunctionBreakpoints: Emitter<BreakpointsChangeEvent<{ origin: FunctionBreakpoint }>>;
    let debugMain: DebugMainImpl;

    beforeEach(() => {
        addedFunctionBreakpoints = [];
        reportedBreakpoints = [];
        onDidChangeFunctionBreakpoints = new Emitter();
        const breakpointManager = {
            getBreakpoints: () => [],
            getFunctionBreakpoints: () => [],
            addFunctionBreakpoint: (breakpoint: FunctionBreakpoint) => addedFunctionBreakpoints.push(breakpoint),
            onDidChangeBreakpoints: () => Disposable.NULL,
            onDidChangeFunctionBreakpoints: onDidChangeFunctionBreakpoints.event
        };
        const sessionManager = new Proxy({}, { get: () => () => Disposable.NULL });
        const container = {
            get: (id: unknown) => id === BreakpointManager ? breakpointManager : id === DebugSessionManager ? sessionManager : {}
        } as unknown as interfaces.Container;
        const proxy = {
            $breakpointsDidChange: (added: Breakpoint[]) => reportedBreakpoints.push(...added)
        };
        debugMain = new DebugMainImpl({ getProxy: () => proxy } as unknown as RPCProtocol, {} as ConnectionImpl, container);
    });

    afterEach(() => debugMain.dispose());

    it('should add a function breakpoint of an extension with its condition and hit condition', async () => {
        await debugMain.$addBreakpoints([functionBreakpointDto]);

        expect(addedFunctionBreakpoints).to.deep.equal([functionBreakpoint]);
    });

    it('should report a function breakpoint to the extension with its condition and hit condition', () => {
        onDidChangeFunctionBreakpoints.fire({ uri: BreakpointManager.FUNCTION_URI, added: [{ origin: functionBreakpoint }], removed: [], changed: [] });

        expect(reportedBreakpoints).to.deep.equal([functionBreakpointDto]);
    });
});
