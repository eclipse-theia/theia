// *****************************************************************************
// Copyright (C) 2026 Safi Seid-Ahmad, K2view and others.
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

import { Event } from '@theia/core/lib/common/event';

export const VSXExtensionsUpdateService = Symbol('VSXExtensionsUpdateService');
export interface VSXExtensionsUpdateService {
    /** Fires when the result of `getOutdatedIds()` or a latest version changes. */
    readonly onDidChange: Event<void>;
    /**
     * Queries the registry. Resolves to `false` when a lookup failed or the registry could not be reached, so that
     * not every extension was checked. Concurrent calls share one run. Never rejects.
     */
    checkForUpdates(): Promise<boolean>;
    getLatestVersion(extensionId: string): string | undefined;
    isOutdated(extensionId: string): boolean;
    /** Unversioned ids, sorted. */
    getOutdatedIds(): string[];
    /** Installs the latest known version. Resolves to `true` when a new version was installed, `false` when there was nothing to do. */
    installUpdate(extensionId: string): Promise<boolean>;
}
