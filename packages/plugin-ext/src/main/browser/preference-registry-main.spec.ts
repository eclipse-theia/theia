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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();

import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { Disposable } from '@theia/core/lib/common/disposable';
import {
    PreferenceConfigurations, PreferenceProviderProvider, PreferenceSchemaService, PreferenceScope, PreferenceService, PreferenceServiceImpl
} from '@theia/core/lib/common/preferences';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { RPCProtocol } from '../../common/rpc-protocol.js';
import { PreferenceRegistryMainImpl } from './preference-registry-main.js';

disableJSDOM();

describe('PreferenceRegistryMainImpl', () => {

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    it('writes a key inside a section to Folder settings without a target when the section is valid in Folder scope', async () => {
        const writes: string[] = [];
        const container = new Container();
        container.bind(PreferenceService).toConstantValue(<Partial<PreferenceService>>{
            set: async (key: string, value: unknown, scope?: PreferenceScope) => { writes.push(`${key}@${PreferenceScope[scope!]}`); }
        });
        container.bind(PreferenceSchemaService).toConstantValue(<Partial<PreferenceSchemaService>>{
            getSchemaProperty: () => undefined,
            isValidInScope: (key: string) => key === 'launch'
        });
        container.bind<Partial<PreferenceConfigurations>>(PreferenceConfigurations).toConstantValue({ isSectionName: (name: string) => name === 'launch' });
        container.bind(PreferenceProviderProvider).toConstantValue(() => undefined);
        container.bind<Partial<PreferenceServiceImpl>>(PreferenceServiceImpl).toConstantValue({ onPreferencesChanged: () => Disposable.NULL });
        container.bind<Partial<WorkspaceService>>(WorkspaceService).toConstantValue({});
        const rpc = <Partial<RPCProtocol>>{ getProxy: () => ({}) };
        const registry = new PreferenceRegistryMainImpl(rpc as RPCProtocol, container);

        await registry.$updateConfigurationOption(undefined, 'launch.configurations', [], 'file:///folder');

        expect(writes).to.deep.equal(['launch.configurations@Folder']);
    });
});
