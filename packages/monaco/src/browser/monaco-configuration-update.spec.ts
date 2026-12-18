// *****************************************************************************
// Copyright (C) 2026 josunghoon and others.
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
import { PreferenceScope, PreferenceService } from '@theia/core/lib/common/preferences';
import { URI } from '@theia/monaco-editor-core/esm/vs/base/common/uri.js';
import { ConfigurationTarget } from '@theia/monaco-editor-core/esm/vs/platform/configuration/common/configuration.js';
import { updateValueFromMonaco } from './monaco-configuration-update.js';

describe('updateValueFromMonaco', () => {

    type Call = [string, ...unknown[]];
    let calls: Call[];
    const preferences = {
        set: async (...args: unknown[]) => { calls.push(['set', ...args]); },
        updateValue: async (...args: unknown[]) => { calls.push(['updateValue', ...args]); }
    } as unknown as PreferenceService;

    beforeEach(() => {
        calls = [];
    });

    it('writes to the user scope for the user target', async () => {
        await updateValueFromMonaco(preferences, 'editor.unicodeHighlight.includeComments', false, ConfigurationTarget.USER);
        expect(calls).to.deep.equal([['set', 'editor.unicodeHighlight.includeComments', false, PreferenceScope.User, undefined, undefined]]);
    });

    it('keeps the resource and the target', async () => {
        const resource = URI.file('/workspace/folder/file.ts');
        await updateValueFromMonaco(preferences, 'editor.tabSize', 2, { resource }, ConfigurationTarget.WORKSPACE_FOLDER);
        expect(calls).to.deep.equal([['set', 'editor.tabSize', 2, PreferenceScope.Folder, resource.toString(), undefined]]);
    });

    it('keeps the override identifier', async () => {
        await updateValueFromMonaco(preferences, 'editor.tabSize', 2, { overrideIdentifiers: ['typescript'] }, ConfigurationTarget.WORKSPACE);
        expect(calls).to.deep.equal([['set', 'editor.tabSize', 2, PreferenceScope.Workspace, undefined, 'typescript']]);
    });

    it('lets the preference service pick the scope without a target', async () => {
        const resource = URI.file('/workspace/file.ts');
        await updateValueFromMonaco(preferences, 'editor.minimap.enabled', false, { resource });
        expect(calls).to.deep.equal([['updateValue', 'editor.minimap.enabled', false, resource.toString(), undefined]]);
    });

    it('lets the preference service pick the scope for the folder target without a resource', async () => {
        await updateValueFromMonaco(preferences, 'editor.tabSize', 2, ConfigurationTarget.WORKSPACE_FOLDER);
        expect(calls).to.deep.equal([['updateValue', 'editor.tabSize', 2, undefined, undefined]]);
    });
});
