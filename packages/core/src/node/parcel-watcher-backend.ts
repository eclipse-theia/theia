// *****************************************************************************
// Copyright (C) 2026 Junaid Ahamed and others.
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

import type { BackendType } from '../../shared/@parcel/watcher/index.cjs';
import { isOSX, isWindows } from '../common/os.js';

/**
 * Selects the native backend without probing for Watchman first.
 * Matches VS Code's Parcel watcher backend choice:
 * https://github.com/microsoft/vscode/blob/e3a5acfb517a443235981655413d566533107e92/src/vs/platform/files/node/watcher/parcel/parcelWatcher.ts#L158
 */
export function getNativeParcelWatcherBackend(): BackendType {
    return isWindows ? 'windows' : isOSX ? 'fs-events' : 'inotify';
}
