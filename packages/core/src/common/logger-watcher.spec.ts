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

import { expect } from 'chai';
import * as sinon from 'sinon';
import { LoggerWatcher } from './logger-watcher.js';

describe('LoggerWatcher', () => {

    afterEach(() => {
        sinon.restore();
    });

    it('does not report a leak when many loggers listen to its events', () => {
        const warn = sinon.stub(console, 'warn');
        const watcher = new LoggerWatcher();
        const levels: string[] = [];
        let configChanges = 0;
        for (let i = 0; i < 300; i++) {
            watcher.onLogLevelChanged(event => levels.push(event.loggerName));
            watcher.onLogConfigChanged(() => configChanges++);
        }

        const client = watcher.getLoggerClient();
        client.onLogLevelChanged({ loggerName: 'test', newLogLevel: 10 });
        client.onLogConfigChanged();

        expect(warn.called).to.be.false;
        expect(levels).to.have.length(300);
        expect(configChanges).to.equal(300);
    });
});
