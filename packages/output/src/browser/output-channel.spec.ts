// *****************************************************************************
// Copyright (C) 2026 EclipseSource and others.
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
// `output-channel` pulls in Monaco, which touches `document` at module-load time.
const disableJSDOM = enableJSDOM();
import { expect } from 'chai';
import { Event } from '@theia/core/lib/common/event';
import { ILogger } from '@theia/core/lib/common/logger';
import { Container } from '@theia/core/shared/inversify';
import { MonacoTextModelService } from '@theia/monaco/lib/browser/monaco-text-model-service';
import { OutputPreferences } from '../common/output-preferences.js';
import { OutputChannel, OutputChannelLogLevel, OutputChannelManager } from './output-channel.js';
disableJSDOM();

describe('OutputChannelManager', () => {

    let manager: OutputChannelManager;

    beforeEach(() => {
        const container = new Container();
        container.bind(MonacoTextModelService).toConstantValue({
            // the text model is not needed for the log levels
            createModelReference: () => new Promise(() => { })
        } as unknown as MonacoTextModelService);
        container.bind(OutputPreferences).toConstantValue({
            'output.maxChannelHistory': 1000,
            onPreferenceChanged: Event.None
        } as unknown as OutputPreferences);
        container.bind(ILogger).toConstantValue({ warn: () => { } } as unknown as ILogger);
        container.bind(OutputChannelManager).toSelf().inSingletonScope();
        manager = container.get(OutputChannelManager);
    });

    it('should start with the global log level Info', () => {
        expect(manager.globalLogLevel).to.equal(OutputChannelLogLevel.Info);
    });

    it('should fire onDidChangeGlobalLogLevel only when the level changes', () => {
        const events: OutputChannelLogLevel[] = [];
        manager.onDidChangeGlobalLogLevel(logLevel => events.push(logLevel));
        manager.globalLogLevel = OutputChannelLogLevel.Info;
        manager.globalLogLevel = OutputChannelLogLevel.Trace;
        manager.globalLogLevel = OutputChannelLogLevel.Trace;
        expect(events).to.deep.equal([OutputChannelLogLevel.Trace]);
        expect(manager.globalLogLevel).to.equal(OutputChannelLogLevel.Trace);
    });

    it('should create channels that are no log channels and have no own log level', () => {
        const channel = manager.getChannel('channel');
        expect(channel.isLogChannel).to.be.false;
        expect(channel.logLevel).to.be.undefined;
    });

    it('should use the global log level for a channel without an own one', () => {
        const channel = manager.getChannel('log');
        manager.globalLogLevel = OutputChannelLogLevel.Debug;
        expect(manager.getLogLevel(channel)).to.equal(OutputChannelLogLevel.Debug);
        channel.logLevel = OutputChannelLogLevel.Error;
        expect(manager.getLogLevel(channel)).to.equal(OutputChannelLogLevel.Error);
        channel.logLevel = undefined;
        expect(manager.getLogLevel(channel)).to.equal(OutputChannelLogLevel.Debug);
    });

    it('should use the own log level Off of a channel', () => {
        const channel = manager.getChannel('log');
        channel.logLevel = OutputChannelLogLevel.Off;
        expect(manager.getLogLevel(channel)).to.equal(OutputChannelLogLevel.Off);
    });

    it('should fire onDidChangeChannelLogLevel when the own log level of a channel changes', () => {
        const channel = manager.getChannel('log');
        manager.getChannel('other');
        const events: OutputChannel[] = [];
        manager.onDidChangeChannelLogLevel(changed => events.push(changed));
        channel.logLevel = OutputChannelLogLevel.Trace;
        channel.logLevel = OutputChannelLogLevel.Trace;
        channel.logLevel = undefined;
        expect(events).to.deep.equal([channel, channel]);
    });

    it('should not fire onDidChangeChannelLogLevel when the global log level changes', () => {
        manager.getChannel('log').markAsLogChannel();
        const events: OutputChannel[] = [];
        manager.onDidChangeChannelLogLevel(changed => events.push(changed));
        manager.globalLogLevel = OutputChannelLogLevel.Trace;
        expect(events).to.be.empty;
    });

    it('should create a channel without the log state of a deleted one of the same name', () => {
        const channel = manager.getChannel('log');
        channel.markAsLogChannel();
        channel.logLevel = OutputChannelLogLevel.Trace;
        manager.deleteChannel('log');
        const created = manager.getChannel('log');
        expect(created).to.not.equal(channel);
        expect(created.isLogChannel).to.be.false;
        expect(created.logLevel).to.be.undefined;
    });

});
