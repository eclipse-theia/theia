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
const disableJSDOM = enableJSDOM();

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import { Disposable } from '@theia/core/lib/common';
import { PluginContributionHandler } from './plugin-contribution-handler.js';
import { DeployedPlugin, PluginContribution } from '../../common/index.js';

disableJSDOM();

describe('PluginContributionHandler - view order', () => {

    let handler: PluginContributionHandler;
    let orders: Map<string, number | undefined>;

    function handle(contributes: PluginContribution): void {
        handler.handleContributions('client', { metadata: { model: { id: 'sample.plugin' } }, contributes } as unknown as DeployedPlugin);
    }

    beforeEach(() => {
        handler = new PluginContributionHandler();
        orders = new Map();
        Object.assign(handler, {
            registerCommands: () => Disposable.NULL,
            menusContributionHandler: { handle: () => Disposable.NULL },
            keybindingsContributionHandler: { handle: () => Disposable.NULL },
            viewRegistry: {
                registerViewContainer: () => Disposable.NULL,
                registerView: (_location: string, view: { id: string }, order?: number) => {
                    orders.set(view.id, order);
                    return Disposable.NULL;
                }
            }
        });
    });

    it('orders a plugin\'s views by manifest position in the containers it declares, and leaves its views elsewhere unordered', () => {
        handle({
            viewsContainers: { activitybar: [{ id: 'sidebar', title: 'Sidebar', iconUrl: '' }] },
            views: {
                sidebar: [{ id: 'sidebar.first', name: 'First' }, { id: 'sidebar.second', name: 'Second' }],
                explorer: [{ id: 'explorer.view', name: 'Explorer View' }]
            }
        });

        expect([...orders]).to.deep.equal([
            ['sidebar.first', 1],
            ['sidebar.second', 2],
            ['explorer.view', undefined]
        ]);
    });

});
