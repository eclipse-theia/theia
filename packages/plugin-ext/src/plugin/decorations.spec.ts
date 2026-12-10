// *****************************************************************************
// Copyright (C) 2026 Safi Seid-Ahmad, K2view and others.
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

import { DecorationsService, DecorationsServiceImpl } from '@theia/core/lib/browser/decorations-service';
import { Emitter } from '@theia/core/lib/common/event';
import CoreURI from '@theia/core/lib/common/uri';
import { Container } from '@theia/core/shared/inversify';
import * as chai from 'chai';
import * as theia from '@theia/plugin';
import * as sinon from 'sinon';
import { MAIN_RPC_CONTEXT, PLUGIN_RPC_CONTEXT } from '../common/plugin-api-rpc.js';
import { ProxyIdentifier, RPCProtocol } from '../common/rpc-protocol.js';
import { DecorationsMainImpl } from '../main/browser/decorations/decorations-main.js';
import { DecorationsExtImpl } from './decorations.js';
import { URI } from './types-impl.js';

const expect = chai.expect;

describe('DecorationsExtImpl', () => {

    let onDidChangeCalls: (URI[] | null)[];
    let decorationsExt: DecorationsExtImpl;
    let onDidChangeFileDecorationsEmitter: Emitter<theia.Uri | theia.Uri[] | undefined>;
    let decorations: Map<string, theia.FileDecoration>;
    let service: DecorationsServiceImpl;
    let decorationsMain: DecorationsMainImpl;
    let clock: sinon.SinonFakeTimers;

    beforeEach(() => {
        clock = sinon.useFakeTimers();
        onDidChangeCalls = [];
        decorations = new Map();
        service = new DecorationsServiceImpl();
        const container = new Container();
        container.bind(DecorationsService).toConstantValue(service);
        const decorationsMainMock = {
            $registerDecorationProvider: (handle: number) => decorationsMain.$registerDecorationProvider(handle),
            $unregisterDecorationProvider: (handle: number) => decorationsMain.$unregisterDecorationProvider(handle),
            $onDidChange: (handle: number, resources: URI[] | null) => {
                onDidChangeCalls.push(resources);
                decorationsMain.$onDidChange(handle, resources);
            }
        };
        const decorationsExtMock = {
            $provideDecorations: (...args: Parameters<DecorationsExtImpl['$provideDecorations']>) => decorationsExt.$provideDecorations(...args)
        };
        const rpcMock = {
            getProxy<T>(proxyId: ProxyIdentifier<T>): T {
                if (proxyId.id === PLUGIN_RPC_CONTEXT.DECORATIONS_MAIN.id) {
                    return decorationsMainMock as unknown as T;
                }
                if (proxyId.id === MAIN_RPC_CONTEXT.DECORATIONS_EXT.id) {
                    return decorationsExtMock as unknown as T;
                }
                return new Proxy({}, { get: () => () => undefined }) as T;
            },
            set<T, R extends T>(_identifier: ProxyIdentifier<T>, instance: R): R {
                return instance;
            },
            dispose(): void { }
        } as RPCProtocol;

        decorationsMain = new DecorationsMainImpl(rpcMock, container);
        decorationsExt = new DecorationsExtImpl(rpcMock);
        onDidChangeFileDecorationsEmitter = new Emitter<theia.Uri | theia.Uri[] | undefined>();
        decorationsExt.registerFileDecorationProvider({
            onDidChangeFileDecorations: onDidChangeFileDecorationsEmitter.event,
            provideFileDecoration: uri => decorations.get(uri.toString())
        }, { id: 'test.plugin', name: 'test' });
    });

    afterEach(() => {
        onDidChangeFileDecorationsEmitter.dispose();
        decorationsMain.dispose();
        service.dispose();
        clock.restore();
    });

    it('forwards small change events unchanged', () => {
        const uris = [1, 2, 3].map(i => URI.parse(`file:///project/f${i}.ts`));
        onDidChangeFileDecorationsEmitter.fire(uris);
        expect(onDidChangeCalls).to.have.lengthOf(1);
        expect(onDidChangeCalls[0]).to.have.lengthOf(3);
    });

    it('forwards undefined change events as a flush', () => {
        onDidChangeFileDecorationsEmitter.fire(undefined);
        expect(onDidChangeCalls).to.have.lengthOf(1);
        // eslint-disable-next-line no-null/no-null
        expect(onDidChangeCalls[0]).to.equal(null);
    });

    it('flushes at 251 resources and refreshes cached badges on demand', async () => {
        const resources = Array.from({ length: 251 }, (_, i) => URI.parse(`file:///project/f${i}.ts`));
        const removed = new CoreURI(resources[0].toString());
        const added = new CoreURI(resources[250].toString());
        const getBadge = (uri: CoreURI) => service.getDecoration(uri, false)[0]?.letter;
        decorations.set(removed.toString(), { badge: 'M' });
        onDidChangeFileDecorationsEmitter.fire(resources.slice(0, 250));
        expect(onDidChangeCalls[0]).to.have.lengthOf(250);
        getBadge(added);
        await clock.tickAsync(20);
        expect(getBadge(removed)).to.equal('M');
        expect(getBadge(added)).to.equal(undefined);

        const events: (boolean | undefined)[] = [];
        service.onDidChangeDecorations(event => events.push(event.flushed));
        decorations.delete(removed.toString());
        decorations.set(added.toString(), { badge: 'A' });
        onDidChangeFileDecorationsEmitter.fire(resources);
        expect(onDidChangeCalls).to.have.lengthOf(2);
        // eslint-disable-next-line no-null/no-null
        expect(onDidChangeCalls[1]).to.equal(null);
        await clock.tickAsync(20);
        expect(events).to.deep.equal([true]);
        expect(getBadge(removed)).to.equal('M');
        expect(getBadge(added)).to.equal(undefined);

        await clock.tickAsync(20);
        expect(getBadge(removed)).to.equal(undefined);
        expect(getBadge(added)).to.equal('A');
    });

});
