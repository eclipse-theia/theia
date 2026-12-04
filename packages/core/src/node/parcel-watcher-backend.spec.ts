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

import { expect } from 'chai';
import { OS, isOSX, isWindows } from '../common/os.js';
import { getNativeParcelWatcherBackend } from './parcel-watcher-backend.js';

describe('getNativeParcelWatcherBackend', () => {
    const cases = [
        { platform: 'Windows', windows: true, macOS: false, backend: 'windows' },
        { platform: 'macOS', windows: false, macOS: true, backend: 'fs-events' },
        { platform: 'Linux', windows: false, macOS: false, backend: 'inotify' },
    ];

    for (const { platform, windows, macOS, backend } of cases) {
        it(`selects ${backend} on ${platform}`, () => {
            const originalWindows = isWindows;
            const originalOSX = isOSX;
            try {
                OS.override('isWindows', windows);
                OS.override('isOSX', macOS);
                expect(getNativeParcelWatcherBackend()).to.equal(backend);
            } finally {
                OS.override('isWindows', originalWindows);
                OS.override('isOSX', originalOSX);
            }
        });
    }
});
