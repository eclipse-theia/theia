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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
const disableJSDOM = enableJSDOM();
// See vsx-extensions-contribution.spec.ts for why the canvas context is stubbed.
const canvasProto = (globalThis as { HTMLCanvasElement?: { prototype: { getContext?: unknown } } }).HTMLCanvasElement?.prototype;
if (canvasProto) {
    canvasProto.getContext = () => undefined;
}

import { expect } from 'chai';
import * as sinon from 'sinon';
import { Emitter } from '@theia/core/lib/common/event';
import { PreferenceChange } from '@theia/core/lib/common/preferences/preference-service';
import { VSXExtensionsUpdateContribution } from './vsx-extensions-update-contribution.js';

after(() => disableJSDOM());

describe('VSXExtensionsUpdateContribution', () => {

    let clock: sinon.SinonFakeTimers;
    let checks: number;
    let result: boolean;
    let autoCheck: boolean;
    let preferenceEmitter: Emitter<PreferenceChange>;
    let contribution: VSXExtensionsUpdateContribution;

    beforeEach(() => {
        clock = sinon.useFakeTimers();
        checks = 0;
        result = true;
        autoCheck = true;
        preferenceEmitter = new Emitter<PreferenceChange>();
        contribution = new VSXExtensionsUpdateContribution();
        Object.assign(contribution, {
            updateService: { checkForUpdates: async () => { checks++; return result; } },
            model: { ready: Promise.resolve() },
            preferences: {
                ready: Promise.resolve(),
                get: () => autoCheck,
                onPreferenceChanged: preferenceEmitter.event
            },
            logger: { error: () => { }, warn: () => { } }
        });
    });

    afterEach(() => {
        contribution.onStop();
        clock.restore();
    });

    it('checks once after the layout is initialized when the preference is on', async () => {
        contribution.onDidInitializeLayout();
        await clock.tickAsync(0);
        expect(checks).to.equal(1);
    });

    it('does not check when the preference is off', async () => {
        autoCheck = false;
        contribution.onDidInitializeLayout();
        await clock.tickAsync(VSXExtensionsUpdateContribution.CHECK_INTERVAL);
        expect(checks).to.equal(0);
    });

    it('checks again after twelve hours', async () => {
        contribution.onDidInitializeLayout();
        await clock.tickAsync(0);
        await clock.tickAsync(VSXExtensionsUpdateContribution.CHECK_INTERVAL);
        expect(checks).to.equal(2);
    });

    it('checks when the preference is switched on', async () => {
        autoCheck = false;
        contribution.onDidInitializeLayout();
        await clock.tickAsync(0);
        autoCheck = true;
        preferenceEmitter.fire({ preferenceName: 'extensions.autoCheckUpdates' } as PreferenceChange);
        await clock.tickAsync(0);
        expect(checks).to.equal(1);
    });

    it('stops the interval on stop', async () => {
        contribution.onDidInitializeLayout();
        await clock.tickAsync(0);
        contribution.onStop();
        await clock.tickAsync(VSXExtensionsUpdateContribution.CHECK_INTERVAL * 2);
        expect(checks).to.equal(1);
    });

    it('keeps the schedule running after a failed background check', async () => {
        result = false;
        contribution.onDidInitializeLayout();
        await clock.tickAsync(VSXExtensionsUpdateContribution.CHECK_INTERVAL);
        expect(checks).to.equal(2);
    });
});
