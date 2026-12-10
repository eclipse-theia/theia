// *****************************************************************************
// Copyright (C) 2018 Red Hat, Inc. and others.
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

import URI from '@theia/core/lib/common/uri';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { DebugConfiguration } from '../common/debug-common.js';
import { DebugCompound } from '../common/debug-compound.js';
import { isObject, PreferenceScope, PreferenceService } from '@theia/core/lib/common';

export class DebugConfigurationModel implements Disposable {

    protected json: DebugConfigurationModel.JsonContent;

    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    protected readonly toDispose = new DisposableCollection(
        this.onDidChangeEmitter
    );

    constructor(
        readonly workspaceFolderUri: string,
        protected readonly preferences: PreferenceService
    ) {
        this.reconcile();
        this.toDispose.push(this.preferences.onPreferenceChanged(e => {
            if (e.preferenceName === 'launch' && e.affects(workspaceFolderUri)) {
                this.reconcile();
            }
        }));
    }

    get uri(): URI | undefined {
        return this.json.uri;
    }

    dispose(): void {
        this.toDispose.dispose();
    }
    get onDispose(): Event<void> {
        return this.toDispose.onDispose;
    }

    get configurations(): DebugConfiguration[] {
        return this.json.configurations;
    }

    get compounds(): DebugCompound[] {
        return this.json.compounds;
    }

    async reconcile(): Promise<void> {
        this.json = this.parseConfigurations();
        this.onDidChangeEmitter.fire(undefined);
    }
    protected parseConfigurations(): DebugConfigurationModel.JsonContent {
        const configurations: DebugConfiguration[] = [];
        const compounds: DebugCompound[] = [];
        // As in VS Code, the configurations of all scopes are listed together. Merging the scopes would let the
        // configurations of one scope replace those of the others.
        const configUris = new Set<string>();
        for (const scope of PreferenceScope.getScopes()) {
            // In a workspace with a single folder, Workspace and Folder read the same file.
            const scopeConfigUri = this.preferences.getConfigUri(scope, this.workspaceFolderUri, 'launch')?.toString();
            if (scopeConfigUri !== undefined) {
                if (configUris.has(scopeConfigUri)) {
                    continue;
                }
                configUris.add(scopeConfigUri);
            }
            const value = this.preferences.inspectInScope('launch', scope, this.workspaceFolderUri);
            if (isObject(value) && Array.isArray(value.configurations)) {
                for (const configuration of value.configurations) {
                    if (DebugConfiguration.is(configuration)) {
                        configurations.push(configuration);
                    }
                }
            }
            if (isObject(value) && Array.isArray(value.compounds)) {
                for (const compound of value.compounds) {
                    if (DebugCompound.is(compound)) {
                        compounds.push(compound);
                    }
                }
            }
        }
        const { configUri } = this.preferences.resolve('launch', undefined, this.workspaceFolderUri);
        return { uri: configUri, configurations, compounds };
    }

}
export namespace DebugConfigurationModel {
    export interface JsonContent {
        uri?: URI
        configurations: DebugConfiguration[]
        compounds: DebugCompound[]
    }
}
