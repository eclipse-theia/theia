// *****************************************************************************
// Copyright (C) 2019 Ericsson and others.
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

import { inject, injectable } from '@theia/core/shared/inversify';
import URI from '@theia/core/lib/common/uri';
import { FileStat } from '@theia/filesystem/lib/common/files';
import { SectionPreferenceProvider } from '../common/section-preference-provider.js';
import { PreferenceProviderDataChange, PreferenceScope } from '@theia/core';
import { WorkspaceService } from '@theia/workspace/lib/browser';

export const FolderPreferenceProviderFactory = Symbol('FolderPreferenceProviderFactory');
export interface FolderPreferenceProviderFactory {
    (uri: URI, section: string, folder: FileStat): FolderPreferenceProvider;
}

export const FolderPreferenceProviderFolder = Symbol('FolderPreferenceProviderFolder');
export interface FolderPreferenceProviderOptions {
    readonly configUri: URI;
    readonly sectionName: string | undefined;
}

@injectable()
export class FolderPreferenceProvider extends SectionPreferenceProvider {
    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(FolderPreferenceProviderFolder) protected readonly folder: FileStat;

    private _folderUri: URI;

    /** The scope that the values in `preferences` were applied and reported in. */
    protected appliedScope: PreferenceScope | undefined;

    protected override async doInit(): Promise<void> {
        // getScope() follows the workspace location, which changes when a single folder is saved as a workspace file.
        this.toDispose.push(this.workspaceService.onWorkspaceLocationChanged(() => this.applyExclusions()));
        return super.doInit();
    }

    /**
     * On a scope change, reports every value as removed from the previous scope; the values that still apply are then reported as added to the new one.
     */
    protected override applyExclusions(): void {
        const scope = this.getScope();
        const previousScope = this.appliedScope;
        if (previousScope !== undefined && previousScope !== scope) {
            const domain = this.getDomain();
            const removed: PreferenceProviderDataChange[] = Object.entries(this.preferences).map(([key, oldValue]) =>
                ({ ...this.parsePreferenceKey(key), oldValue, newValue: undefined, scope: previousScope, domain }));
            this.preferences = {};
            // Queued changes are merged by preference name, which would cancel a removal against the addition of the same value in the new scope,
            // so the changes queued in the previous scope are reported first and the removals bypass the queue.
            const queued = Object.values(this.deferredChanges ?? {});
            this.deferredChanges = undefined;
            const changes = [...queued, ...removed];
            if (changes.length) {
                this.onDidPreferencesChangedEmitter.fire(changes);
            }
        }
        this.appliedScope = scope;
        super.applyExclusions();
    }

    get folderUri(): URI {
        if (!this._folderUri) {
            this._folderUri = this.folder.resource;
        }
        return this._folderUri;
    }
    getScope(): PreferenceScope {
        if (!this.workspaceService.isMultiRootWorkspaceOpened) {
            // when FolderPreferenceProvider is used as a delegate of WorkspacePreferenceProvider in a one-folder workspace
            return PreferenceScope.Workspace;
        }
        return PreferenceScope.Folder;
    }

    override getDomain(): string[] {
        return [this.folderUri.toString()];
    }
}
