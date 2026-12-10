// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH and others.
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
import { Event, PreferenceScope, PreferenceService } from '@theia/core/lib/common';
import { JSONValue } from '@theia/core/shared/@lumino/coreutils';
import URI from '@theia/core/lib/common/uri';
import { DebugConfigurationModel } from './debug-configuration-model.js';

const FOLDER = 'file:///workspace';

function configuration(name: string): JSONValue {
    return { type: 'node', request: 'launch', name };
}

function createPreferences(values: Partial<Record<PreferenceScope, JSONValue>>, configUris: Partial<Record<PreferenceScope, string>>): PreferenceService {
    return {
        onPreferenceChanged: Event.None,
        getConfigUri: (scope: PreferenceScope) => configUris[scope] ? new URI(configUris[scope]) : undefined,
        inspectInScope: (_name: string, scope: PreferenceScope) => values[scope],
        resolve: () => ({ configUri: configUris[PreferenceScope.Folder] ? new URI(configUris[PreferenceScope.Folder]) : undefined })
    } as unknown as PreferenceService;
}

describe('DebugConfigurationModel', () => {

    it('lists the configurations and compounds of all scopes, from the lowest scope to the highest', () => {
        const preferences = createPreferences({
            [PreferenceScope.User]: { configurations: [configuration('user')], compounds: [{ name: 'user compound', configurations: ['user'] }] },
            [PreferenceScope.Workspace]: { configurations: [configuration('workspace')] },
            [PreferenceScope.Folder]: { configurations: [configuration('folder')] }
        }, {
            [PreferenceScope.User]: 'file:///user/launch.json',
            [PreferenceScope.Workspace]: 'file:///project.theia-workspace',
            [PreferenceScope.Folder]: `${FOLDER}/.theia/launch.json`
        });
        const model = new DebugConfigurationModel(FOLDER, preferences);
        expect(model.configurations.map(config => config.name)).to.deep.equal(['user', 'workspace', 'folder']);
        expect(model.compounds.map(compound => compound.name)).to.deep.equal(['user compound']);
        expect(model.uri?.toString()).to.equal(`${FOLDER}/.theia/launch.json`);
    });

    it('reads a file only once when two scopes share it', () => {
        // In a workspace with a single folder, Workspace and Folder read the folder's settings.
        const shared = { configurations: [configuration('folder')] };
        const preferences = createPreferences({
            [PreferenceScope.Workspace]: shared,
            [PreferenceScope.Folder]: shared
        }, {
            [PreferenceScope.Workspace]: `${FOLDER}/.theia/launch.json`,
            [PreferenceScope.Folder]: `${FOLDER}/.theia/launch.json`
        });
        const model = new DebugConfigurationModel(FOLDER, preferences);
        expect(model.configurations.map(config => config.name)).to.deep.equal(['folder']);
    });

    it('ignores entries that are not configurations or compounds', () => {
        const preferences = createPreferences({
            [PreferenceScope.Folder]: { configurations: [configuration('valid'), { name: 'no type' }], compounds: [{ name: 'no configurations' }] }
        }, {});
        const model = new DebugConfigurationModel(FOLDER, preferences);
        expect(model.configurations.map(config => config.name)).to.deep.equal(['valid']);
        expect(model.compounds).to.be.empty;
    });
});
