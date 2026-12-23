/********************************************************************************
 * Copyright (C) 2022 STMicroelectronics and others.
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License v. 2.0 which is available at
 * http://www.eclipse.org/legal/epl-2.0.
 *
 * This Source Code may also be made available under the following Secondary
 * Licenses when the conditions for such availability set forth in the Eclipse
 * Public License v. 2.0 are satisfied: GNU General Public License, version 2
 * with the GNU Classpath Exception which is available at
 * https://www.gnu.org/software/classpath/license.html.
 *
 * SPDX-License-Identifier: EPL-2.0 OR GPL-2.0-only WITH Classpath-exception-2.0
 ********************************************************************************/
import { Container } from '@theia/core/shared/inversify';
import { DebugSession } from '@theia/plugin';
import * as chai from 'chai';
import { Breakpoint } from '../../../common/plugin-api-rpc-model.js';
import { DebugConfigurationProviderTriggerKind } from '../../../common/plugin-api-rpc.js';
import { ProxyIdentifier, RPCProtocol } from '../../../common/rpc-protocol.js';

import { DebugExtImpl } from '../../debug/debug-ext.js';
import { FunctionBreakpoint, Location, Position, SourceBreakpoint, URI } from '../../types-impl.js';
import { WorkspaceExtImpl } from '../../workspace.js';

const expect = chai.expect;

describe('Debug API', () => {

    describe('#asDebugSourceURI', () => {

        const mockRPCProtocol: RPCProtocol = {
            getProxy<T>(_proxyId: ProxyIdentifier<T>): T {
                return {} as T;
            },
            set<T, R extends T>(_id: ProxyIdentifier<T>, instance: R): R {
                return instance;
            },
            dispose(): void {
                // Nothing
            }
        };

        const container = new Container();
        container.bind(RPCProtocol).toConstantValue(mockRPCProtocol);
        container.bind(WorkspaceExtImpl).toConstantValue({} as WorkspaceExtImpl);
        container.bind(DebugExtImpl).toSelf().inSingletonScope();
        const debug = container.get(DebugExtImpl);

        it('should use sourceReference, path and sessionId', () => {
            const source = {
                sourceReference: 3,
                path: 'test/path'
            };
            const session = { id: 'test-session' } as DebugSession;
            const uri = debug.asDebugSourceUri(source, session);
            expect(uri.toString(true)).to.be.equal('debug:test/path?ref=3&session=test-session');
        });

        it('should use sourceReference', () => {
            const source = {
                sourceReference: 5
            };
            const uri = debug.asDebugSourceUri(source);
            expect(uri.toString(true)).to.be.equal('debug:?ref=5');
        });

        it('should use sourceReference and session', () => {
            const source = {
                sourceReference: 5
            };
            const session = { id: 'test-session' } as DebugSession;
            const uri = debug.asDebugSourceUri(source, session);
            expect(uri.toString(true)).to.be.equal('debug:?ref=5&session=test-session');
        });

        it('should use sourceReference and path', () => {
            const source = {
                sourceReference: 4,
                path: 'test/path'
            };
            const uri = debug.asDebugSourceUri(source);
            expect(uri.toString(true)).to.be.equal('debug:test/path?ref=4');
        });

        it('should use path', () => {
            const source = {
                path: 'scheme:/full/path'
            };
            const uri = debug.asDebugSourceUri(source);
            expect(uri.toString(true)).to.be.equal('scheme:/full/path');
        });

        it('should use file path', () => {
            const source = {
                path: '/full/path'
            };
            const uri = debug.asDebugSourceUri(source);
            expect(uri.toString(true)).to.be.equal('file:///full/path');
        });
    });

    describe('workspace folders', () => {

        const backend = URI.parse('file:///project/backend');
        const frontend = URI.parse('file:///project/frontend');
        const workspaceFolders = [{ uri: backend, name: 'API Server', index: 0 }, { uri: frontend, name: 'frontend', index: 1 }];

        const createDebug = (): DebugExtImpl => {
            const noopProxy = new Proxy({}, { get: () => () => { } });
            const mockRPCProtocol = {
                getProxy: () => noopProxy,
                set: <T, R extends T>(_id: ProxyIdentifier<T>, instance: R): R => instance,
                dispose: () => { }
            } as unknown as RPCProtocol;
            const container = new Container();
            container.bind(RPCProtocol).toConstantValue(mockRPCProtocol);
            container.bind(WorkspaceExtImpl).toConstantValue({
                resolveWorkspaceFolder: (uri: URI) => workspaceFolders.find(folder => folder.uri.toString() === uri.toString())
            } as WorkspaceExtImpl);
            container.bind(DebugExtImpl).toSelf().inSingletonScope();
            return container.get(DebugExtImpl);
        };

        it('should pass the workspace folder from the workspace to configuration providers', async () => {
            const debug = createDebug();
            const folders: unknown[] = [];
            debug.registerDebugConfigurationProvider('node', {
                resolveDebugConfiguration: (folder, configuration) => {
                    folders.push(folder);
                    return configuration;
                }
            }, DebugConfigurationProviderTriggerKind.Initial);
            await debug.$resolveDebugConfigurationByHandle(0, frontend.toString(), { type: 'node', name: 'Launch', request: 'launch' });
            expect(folders).to.have.length(1);
            expect(folders[0]).to.equal(workspaceFolders[1]);
        });

        it('should pass no folder for a URI that is not a workspace folder', async () => {
            const debug = createDebug();
            const folders: unknown[] = [];
            debug.registerDebugConfigurationProvider('node', {
                resolveDebugConfiguration: (folder, configuration) => {
                    folders.push(folder);
                    return configuration;
                }
            }, DebugConfigurationProviderTriggerKind.Initial);
            await debug.$resolveDebugConfigurationByHandle(0, 'file:///other/shared', { type: 'node', name: 'Launch', request: 'launch' });
            expect(folders).to.deep.equal([undefined]);
        });
    });

    describe('#addBreakpoints', () => {

        // Issue: #10664
        const createDebug = (): { debug: DebugExtImpl, sent: Breakpoint[] } => {
            const sent: Breakpoint[] = [];
            const mockRPCProtocol = {
                getProxy: () => ({
                    // breakpoints are serialized on their way to the frontend
                    $addBreakpoints: (breakpoints: Breakpoint[]) => sent.push(...JSON.parse(JSON.stringify(breakpoints)))
                }),
                set: <T, R extends T>(_id: ProxyIdentifier<T>, instance: R): R => instance,
                dispose: () => { }
            } as unknown as RPCProtocol;
            const container = new Container();
            container.bind(RPCProtocol).toConstantValue(mockRPCProtocol);
            container.bind(WorkspaceExtImpl).toConstantValue({} as WorkspaceExtImpl);
            container.bind(DebugExtImpl).toSelf().inSingletonScope();
            return { debug: container.get(DebugExtImpl), sent };
        };

        it('should send the ID and the position of each source breakpoint to the frontend', () => {
            const { debug, sent } = createDebug();
            const uri = URI.parse('file:///project/test.txt');
            const first = new SourceBreakpoint(new Location(uri, new Position(2, 0)));
            const second = new SourceBreakpoint(new Location(uri, new Position(1, 4)), false, 'x > 1', '3', 'x is {x}');

            debug.addBreakpoints([first, second]);

            const serializedUri = JSON.parse(JSON.stringify(uri));
            expect(sent).to.deep.equal([
                {
                    id: first.id, enabled: true,
                    location: { uri: serializedUri, range: { startLineNumber: 2, startColumn: 0, endLineNumber: 2, endColumn: 0 } }
                },
                {
                    id: second.id, enabled: false, condition: 'x > 1', hitCondition: '3', logMessage: 'x is {x}',
                    location: { uri: serializedUri, range: { startLineNumber: 1, startColumn: 4, endLineNumber: 1, endColumn: 4 } }
                }
            ]);
        });

        it('should send the ID and the name of a function breakpoint to the frontend', () => {
            const { debug, sent } = createDebug();
            const breakpoint = new FunctionBreakpoint('main');

            debug.addBreakpoints([breakpoint]);

            expect(sent).to.deep.equal([{ id: breakpoint.id, enabled: true, functionName: 'main' }]);
        });

        it('should not add or report a breakpoint again when the frontend reports it back', async () => {
            const { debug, sent } = createDebug();
            const events: unknown[] = [];
            debug.onDidChangeBreakpoints(event => events.push(event));
            const breakpoint = new SourceBreakpoint(new Location(URI.parse('file:///project/test.txt'), new Position(2, 0)));

            debug.addBreakpoints([breakpoint]);
            await debug.$breakpointsDidChange(sent, [], []);

            expect(events).to.have.length(1);
            expect(debug.breakpoints).to.have.length(1);
            expect(debug.breakpoints[0]).to.equal(breakpoint);
        });

        it('should not report a breakpoint as changed when the frontend reports it with the same values', async () => {
            const { debug, sent } = createDebug();
            const events: unknown[] = [];
            debug.onDidChangeBreakpoints(event => events.push(event));
            const uri = URI.parse('file:///project/test.txt');
            const first = new SourceBreakpoint(new Location(uri, new Position(0, 0)));
            const second = new SourceBreakpoint(new Location(uri, new Position(1, 2)), undefined, 'x > 1', '3');

            debug.addBreakpoints([first, second]);
            // the frontend reports the other breakpoints of a file as changed when it adds a breakpoint
            await debug.$breakpointsDidChange([sent[0]], [], []);
            await debug.$breakpointsDidChange([sent[1]], [], [sent[0]]);

            expect(events).to.deep.equal([{ added: [first, second], removed: [], changed: [] }]);
        });

        it('should report a breakpoint as changed when the frontend reports it with other values', async () => {
            const { debug, sent } = createDebug();
            const events: unknown[] = [];
            const breakpoint = new SourceBreakpoint(new Location(URI.parse('file:///project/test.txt'), new Position(2, 0)));
            debug.addBreakpoints([breakpoint]);
            debug.onDidChangeBreakpoints(event => events.push(event));
            const location = { ...sent[0].location!, range: { startLineNumber: 3, startColumn: 0, endLineNumber: 3, endColumn: 0 } };

            await debug.$breakpointsDidChange([], [], [{ ...sent[0], location }]);

            expect(events).to.deep.equal([{ added: [], removed: [], changed: [breakpoint] }]);
            expect(breakpoint.location.range.start.line).to.equal(3);
        });
    });
});
