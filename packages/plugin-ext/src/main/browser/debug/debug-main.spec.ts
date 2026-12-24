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
import { URI as Uri } from '@theia/core/shared/vscode-uri';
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
            getBreakpointById: (id: string) => addedFunctionBreakpoints.find(breakpoint => breakpoint.id === id),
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

    describe('adding breakpoints of an extension', () => {

        let breakpointManager: BreakpointManager;
        let removedIds: string[][];
        let debugMainWithManager: DebugMainImpl;

        beforeEach(() => {
            breakpointManager = new BreakpointManager();
            removedIds = [];
            const sessionManager = new Proxy({}, { get: () => () => Disposable.NULL });
            const container = {
                get: (id: unknown) => id === BreakpointManager ? breakpointManager : id === DebugSessionManager ? sessionManager : {}
            } as unknown as interfaces.Container;
            const proxy = {
                $breakpointsDidChange: (_added: Breakpoint[], removed: string[]) => {
                    if (removed.length) {
                        removedIds.push(removed);
                    }
                }
            };
            debugMainWithManager = new DebugMainImpl({ getProxy: () => proxy } as unknown as RPCProtocol, {} as ConnectionImpl, container);
        });

        afterEach(() => debugMainWithManager.dispose());

        /** @param line the zero-based line */
        function sourceBreakpoint(id: string, line: number, condition?: string): Breakpoint {
            const range = { startLineNumber: line, startColumn: 0, endLineNumber: line, endColumn: 0 };
            return { id, enabled: true, condition, location: { uri: Uri.parse('file:///test.js'), range } };
        }

        it('should report a source breakpoint at an occupied position as removed', async () => {
            await debugMainWithManager.$addBreakpoints([sourceBreakpoint('existing', 4)]);
            await debugMainWithManager.$addBreakpoints([sourceBreakpoint('duplicate', 4, 'x > 1'), sourceBreakpoint('other', 5)]);

            expect(breakpointManager.getBreakpoints().map(({ id }) => id)).to.deep.equal(['existing', 'other']);
            expect(removedIds).to.deep.equal([['duplicate']]);
        });

        it('should report a function breakpoint for an occupied name as removed', async () => {
            await debugMainWithManager.$addBreakpoints([{ id: 'existing', enabled: true, functionName: 'main' }]);
            await debugMainWithManager.$addBreakpoints([
                { id: 'duplicate', enabled: true, functionName: 'main', condition: 'x > 1' },
                { id: 'other', enabled: true, functionName: 'other' }
            ]);

            expect(breakpointManager.getFunctionBreakpoints().map(({ id }) => id)).to.deep.equal(['existing', 'other']);
            expect(removedIds).to.deep.equal([['duplicate']]);
        });

        it('should not report breakpoints at free positions as removed', async () => {
            await debugMainWithManager.$addBreakpoints([sourceBreakpoint('first', 4), sourceBreakpoint('second', 5), { id: 'third', enabled: true, functionName: 'main' }]);

            expect(removedIds).to.deep.equal([]);
        });
    });
});
