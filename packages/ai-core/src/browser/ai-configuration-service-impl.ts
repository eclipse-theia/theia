// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH.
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

import { DisposableCollection, Emitter, Event } from '@theia/core';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { JSONValue } from '@theia/core/shared/@lumino/coreutils';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { PreferenceInspection, PreferenceScope, PreferenceService } from '@theia/core/lib/common/preferences';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { AiConfigurationChange, AiConfigurationInspection, AiConfigurationService } from '../common/ai-configuration-service.js';

/**
 * Prefix shared by all AI-related preference keys. Only changes to keys under this namespace are
 * surfaced through {@link AiConfigurationService.onDidChange}.
 */
const AI_PREFERENCE_PREFIX = 'ai-features.';

@injectable()
export class AiConfigurationServiceImpl implements AiConfigurationService {

    @inject(PreferenceService)
    protected readonly preferenceService: PreferenceService;

    @inject(WorkspaceTrustService)
    protected readonly trustService: WorkspaceTrustService;

    protected readonly toDispose = new DisposableCollection();

    protected readonly onDidChangeEmitter = new Emitter<AiConfigurationChange>();
    readonly onDidChange: Event<AiConfigurationChange> = this.onDidChangeEmitter.event;

    protected readonly _ready = new Deferred<void>();
    get ready(): Promise<void> {
        return this._ready.promise;
    }

    @postConstruct()
    protected init(): void {
        this._ready.resolve(Promise.all([this.preferenceService.ready, this.trustService.getWorkspaceTrust()]).then(() => undefined));
        this.toDispose.push(this.onDidChangeEmitter);
        this.toDispose.push(
            this.preferenceService.onPreferenceChanged(change => {
                if (change.preferenceName.startsWith(AI_PREFERENCE_PREFIX)) {
                    this.onDidChangeEmitter.fire({
                        preferenceName: change.preferenceName,
                        affects: resourceUri => change.affects(resourceUri),
                        affectsPreference: preferenceName => preferenceName === change.preferenceName
                    });
                }
            })
        );
    }

    get<T>(key: string, defaultValue?: T, resourceUri?: string): T | undefined {
        return this.preferenceService.get<T>(key, { fallback: defaultValue, resource: resourceUri });
    }

    async set(key: string, value: unknown, scope: PreferenceScope, resourceUri?: string): Promise<void> {
        await this.preferenceService.set(key, value, scope, resourceUri);
        await this.clearSessionValue(key, scope);
    }

    /**
     * Clears the session value of `key` after a write to another scope, so that the written value takes effect.
     *
     * `PreferenceService.set` leaves the Session scope alone, and the Settings view shows the session value as
     * overriding the others, with a way to change it. The AI Configuration view shows only the User scope, so this
     * keeps an edit there from being hidden by a session value until the view can show and edit the Session scope.
     */
    protected async clearSessionValue(key: string, writtenScope: PreferenceScope): Promise<void> {
        if (writtenScope === PreferenceScope.Session || writtenScope === PreferenceScope.Default) {
            return;
        }
        if (this.preferenceService.inspect(key)?.sessionValue !== undefined) {
            await this.preferenceService.set(key, undefined, PreferenceScope.Session);
        }
    }

    update(key: string, value: unknown, resourceUri?: string): Promise<void> {
        return this.preferenceService.updateValue(key, value, resourceUri);
    }

    inspect<T extends JSONValue>(key: string, resourceUri?: string): AiConfigurationInspection<T> | undefined {
        const inspection = this.preferenceService.inspect<T>(key, resourceUri);
        if (!inspection) {
            return undefined;
        }
        return this.enrichInspection(inspection);
    }

    /**
     * Derives {@link AiConfigurationInspection.sourceScope} and the effective `value` from a {@link PreferenceInspection}.
     *
     * Note: `value` reflects the highest-precedence defined scope. For object-valued preferences this can
     * differ from {@link get} and `PreferenceService.inspect`, which deep-merge across scopes.
     */
    protected enrichInspection<T extends JSONValue>(inspection: PreferenceInspection<T>): AiConfigurationInspection<T> {
        if (inspection.sessionValue !== undefined) {
            return { ...inspection, sourceScope: PreferenceScope.Session, value: inspection.sessionValue };
        }
        if (inspection.workspaceFolderValue !== undefined) {
            return { ...inspection, sourceScope: PreferenceScope.Folder, value: inspection.workspaceFolderValue };
        }
        if (inspection.workspaceValue !== undefined) {
            return { ...inspection, sourceScope: PreferenceScope.Workspace, value: inspection.workspaceValue };
        }
        if (inspection.globalValue !== undefined) {
            return { ...inspection, sourceScope: PreferenceScope.User, value: inspection.globalValue };
        }
        return { ...inspection, sourceScope: undefined, value: inspection.defaultValue };
    }
}
