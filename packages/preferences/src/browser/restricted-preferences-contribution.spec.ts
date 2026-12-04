// *****************************************************************************
// Copyright (C) 2026 CodeSignal and others.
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
import { Container } from '@theia/core/shared/inversify';
import {
    bindContributionProvider, Event, PreferenceDataProperty, PreferenceExclusionPolicy, PreferenceExclusionService,
    PreferenceExclusionServiceImpl, PreferenceSchemaService, PreferenceScope, PreferenceScopeExclusionPolicy, URI
} from '@theia/core/lib/common';
import { WorkspaceTrustPreferenceExclusionPolicy } from '@theia/workspace/lib/browser/workspace-trust-preference-exclusion-policy';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { RestrictedPreferencesContribution } from './restricted-preferences-contribution.js';

disableJSDOM();

type TrustServiceStub = Pick<WorkspaceTrustService, 'refreshRestrictedModeIndicator' | 'currentWorkspaceTrust' | 'onDidChangeWorkspaceTrust'>;

class StubWorkspaceTrustService implements TrustServiceStub {
    readonly currentWorkspaceTrust = false;
    readonly onDidChangeWorkspaceTrust = Event.None;
    refreshed = 0;
    refreshRestrictedModeIndicator(): void {
        this.refreshed++;
    }
}

describe('RestrictedPreferencesContribution', () => {
    const workspaceSettings = new URI('file:///workspace/.theia/settings.json');
    const folderSettings = new URI('file:///workspace/folder/.theia/settings.json');
    const userSettings = new URI('file:///user/settings.json');

    let trust: StubWorkspaceTrustService;
    let exclusions: PreferenceExclusionService;
    let trustPolicy: WorkspaceTrustPreferenceExclusionPolicy;
    let contribution: RestrictedPreferencesContribution;

    beforeEach(() => {
        trust = new StubWorkspaceTrustService();
        const container = new Container();
        bindContributionProvider(container, PreferenceExclusionPolicy);
        container.bind(PreferenceExclusionServiceImpl).toSelf().inSingletonScope();
        container.bind(PreferenceExclusionService).toService(PreferenceExclusionServiceImpl);
        container.bind<TrustServiceStub>(WorkspaceTrustService).toConstantValue(trust);
        container.bind<Pick<PreferenceSchemaService, 'getSchemaProperty'>>(PreferenceSchemaService).toConstantValue({
            getSchemaProperty: (name: string): PreferenceDataProperty | undefined => {
                if (name === 'test.userOnly') {
                    return { type: 'string', scope: PreferenceScope.User, restricted: true };
                }
                return { type: 'string', restricted: name !== 'test.unrestricted' };
            }
        });
        container.bind(WorkspaceTrustPreferenceExclusionPolicy).toSelf().inSingletonScope();
        container.bind(PreferenceScopeExclusionPolicy).toSelf().inSingletonScope();
        container.bind(RestrictedPreferencesContribution).toSelf().inSingletonScope();
        exclusions = container.get<PreferenceExclusionService>(PreferenceExclusionService);
        trustPolicy = container.get(WorkspaceTrustPreferenceExclusionPolicy);
        contribution = container.get(RestrictedPreferencesContribution);
        contribution.onStart();
    });

    it('reports no restriction while every workspace setting applies', () => {
        expect(contribution.getRestrictions()).to.be.empty;
    });

    it('lists each omitted restricted workspace and folder setting once, sorted', () => {
        exclusions.setExcludedPreferences(workspaceSettings, [
            { preferenceName: 'test.b', scope: PreferenceScope.Workspace, configUri: workspaceSettings },
            { preferenceName: 'test.userOnly', scope: PreferenceScope.Workspace, configUri: workspaceSettings },
            { preferenceName: 'test.unrestricted', scope: PreferenceScope.Workspace, configUri: workspaceSettings },
            { preferenceName: 'test.a', scope: PreferenceScope.Workspace, configUri: workspaceSettings }
        ]);
        exclusions.setExcludedPreferences(folderSettings, [{ preferenceName: 'test.a', scope: PreferenceScope.Folder, configUri: folderSettings }]);
        exclusions.setExcludedPreferences(userSettings, [{ preferenceName: 'test.user', scope: PreferenceScope.User, configUri: userSettings }]);

        const restrictions = contribution.getRestrictions();

        expect(restrictions).to.have.lengthOf(1);
        expect(restrictions[0].details).to.deep.equal(['test.a', 'test.b']);

        trustPolicy.isExcluded = (preferenceName, { scope }) => scope === PreferenceScope.Workspace;
        expect(contribution.getRestrictions()[0].details).to.deep.equal(['test.a', 'test.b', 'test.unrestricted']);
    });

    it('refreshes the Restricted Mode indicator when the omitted settings change', () => {
        exclusions.setExcludedPreferences(workspaceSettings, [{ preferenceName: 'test.a', scope: PreferenceScope.Workspace, configUri: workspaceSettings }]);

        expect(trust.refreshed).to.equal(1);
    });
});
