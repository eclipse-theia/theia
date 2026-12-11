// *****************************************************************************
// Copyright (C) 2026 STMicroelectronics and others.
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

import { StartupSkeleton, StartupSkeletonStorageKeyProviderImpl } from '@theia/core/lib/browser/startup-skeleton';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { FileStat } from '@theia/filesystem/lib/common/files';
import { WorkspaceService } from './workspace-service.js';

/**
 * Follows the workspace when it moves to another location, as an untitled workspace does when it is saved, so
 * that the next start of the workspace shows its last layout.
 */
@injectable()
export class WorkspaceStartupSkeletonStorageKeyProvider extends StartupSkeletonStorageKeyProviderImpl {

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @postConstruct()
    protected init(): void {
        this.workspaceService.onWorkspaceLocationChanged(workspace => {
            // Until the key is first asked for, the workspace service is starting, and the URL names its workspace by then.
            if (this.storageKey !== undefined) {
                this.storageKey = this.getStorageKeyOfWorkspace(workspace);
            }
        });
    }

    /**
     * The key that the generated page reads for the URL of a window that shows the given workspace. The URL of
     * this window may not name the workspace yet: the workspace service fires its event before it sets the hash.
     */
    protected getStorageKeyOfWorkspace(workspace: FileStat | undefined): string {
        // as `window.location.hash` gives the fragment once it is set
        const url = new URL(window.location.href);
        url.hash = this.workspaceService.toURLFragment(workspace);
        return StartupSkeleton.storageKey(url.hash);
    }

}
