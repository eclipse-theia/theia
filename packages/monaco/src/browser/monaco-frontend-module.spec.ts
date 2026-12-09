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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { ILogger, PreferenceProvider, PreferenceSchemaService, PreferenceScope, PreferenceService } from '@theia/core/lib/common';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { bindPreferenceService } from '@theia/core/lib/browser/frontend-application-bindings';
import { bindMockPreferenceProviders, MockPreferenceProvider } from '@theia/core/lib/browser/preferences/test';
import { IConfigurationService } from '@theia/monaco-editor-core/esm/vs/platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '@theia/monaco-editor-core/esm/vs/platform/contextkey/common/contextkey.js';
import { ContextKeyService } from '@theia/monaco-editor-core/esm/vs/platform/contextkey/browser/contextKeyService.js';
import { StandaloneServices } from '@theia/monaco-editor-core/esm/vs/editor/standalone/browser/standaloneServices.js';
import { IInstantiationService } from '@theia/monaco-editor-core/esm/vs/platform/instantiation/common/instantiation.js';
import type { createMonacoConfigurationService as CreateMonacoConfigurationService } from './monaco-frontend-module.js';

disableJSDOM();

describe('createMonacoConfigurationService', () => {
    const USER_ONLY = 'test.userOnly';
    const UNSET = 'test.userOnlyUnset';
    const WORKSPACE_ONLY = 'test.workspaceOnly';

    let createMonacoConfigurationService: typeof CreateMonacoConfigurationService;
    let configuration: IConfigurationService;
    let user: MockPreferenceProvider;

    before(async () => {
        disableJSDOM = enableJSDOM();
        // Initialize baseline services before the module's imports register additional services requiring browser CSS globals.
        StandaloneServices.get(IInstantiationService);
        ({ createMonacoConfigurationService } = await import('./monaco-frontend-module.js'));
    });
    after(() => disableJSDOM());

    beforeEach(async () => {
        const container = new Container();
        container.bind(ILogger).to(MockLogger).inSingletonScope();
        const bind = container.bind.bind(container);
        bindPreferenceService(bind);
        bindMockPreferenceProviders(bind, container.unbind.bind(container));
        container.get<PreferenceSchemaService>(PreferenceSchemaService).addSchema({
            properties: {
                [USER_ONLY]: { type: 'boolean', default: false, scope: PreferenceScope.User },
                [UNSET]: { type: 'string', default: 'default', scope: PreferenceScope.User },
                [WORKSPACE_ONLY]: { type: 'boolean', default: false, scope: PreferenceScope.Workspace }
            }
        });
        for (const scope of [PreferenceScope.User, PreferenceScope.Workspace, PreferenceScope.Folder]) {
            container.getNamed<MockPreferenceProvider>(PreferenceProvider, scope).markReady();
        }
        user = container.getNamed<MockPreferenceProvider>(PreferenceProvider, PreferenceScope.User);
        await user.setPreference(USER_ONLY, true);
        await user.setPreference(WORKSPACE_ONLY, true);
        await container.get<PreferenceService>(PreferenceService).ready;
        configuration = createMonacoConfigurationService(container);
    });

    it('resolves user-only and workspace-only preferences in getValue and in `config.` context keys, and follows changes', async () => {
        expect(configuration.getValue(USER_ONLY)).to.equal(true);
        expect(configuration.getValue(UNSET)).to.equal('default');
        expect(configuration.getValue<{ userOnly: boolean }>('test').userOnly).to.equal(true);
        expect(configuration.getValue(WORKSPACE_ONLY)).to.equal(true);
        const contextKeyService = new ContextKeyService(configuration);
        try {
            expect(contextKeyService.contextMatchesRules(ContextKeyExpr.deserialize(`config.${USER_ONLY}`))).to.be.true;
            expect(contextKeyService.contextMatchesRules(ContextKeyExpr.deserialize(`config.${WORKSPACE_ONLY}`))).to.be.true;
            expect(contextKeyService.contextMatchesRules(ContextKeyExpr.deserialize(`config.${UNSET} == default`))).to.be.true;

            const changed = new Promise<void>(resolve => configuration.onDidChangeConfiguration(() => resolve()));
            await user.setPreference(USER_ONLY, false);
            await changed;

            expect(contextKeyService.contextMatchesRules(ContextKeyExpr.deserialize(`config.${USER_ONLY}`))).to.be.false;
        } finally {
            contextKeyService.dispose();
        }
    });
});
