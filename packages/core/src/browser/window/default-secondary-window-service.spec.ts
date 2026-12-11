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

import { enableJSDOM } from '../test/jsdom.js';
let disableJSDOM = enableJSDOM();
import { expect } from 'chai';

import { Widget } from '@lumino/widgets';
import { PreferenceService } from '../../common/index.js';
import { MockPreferenceService } from '../preferences/test/mock-preference-service.js';
// load the shell first, loading it through the secondary window handler hits a circular import
import { ApplicationShell } from '../shell/application-shell.js';
import { ExtractableWidget } from '../widgets/index.js';
import { DefaultSecondaryWindowService } from './default-secondary-window-service.js';

disableJSDOM();

describe('DefaultSecondaryWindowService', () => {

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    it('should return undefined when the browser blocks the window', () => {
        const service = new DefaultSecondaryWindowService();
        (service as unknown as { preferenceService: PreferenceService }).preferenceService = new MockPreferenceService();
        const open = window.open;
        window.open = () => null; // eslint-disable-line no-null/no-null
        try {
            const widget = new Widget() as unknown as ExtractableWidget;
            const options = { position: { x: 0, y: 0 }, size: { width: 100, height: 100 } };
            const shell = Object.create(ApplicationShell.prototype) as ApplicationShell;
            expect(service.createSecondaryWindow(widget, shell, options)).to.be.undefined;
        } finally {
            window.open = open;
        }
    });

    it('should update the widget after moving it back to the main window', async () => {
        const service = new DefaultSecondaryWindowService();
        const calls: string[] = [];
        const widget = new Widget() as ExtractableWidget;
        widget.id = 'test-widget';
        widget.isExtractable = true;
        widget.secondaryWindow = window;
        widget.update = () => {
            // the widget is rendered for the main window
            expect(widget.secondaryWindow).to.be.undefined;
            calls.push('update');
        };
        const shell = Object.create(ApplicationShell.prototype) as ApplicationShell;
        shell.addWidget = async () => { calls.push('addWidget'); };
        shell.activateWidget = async () => undefined;
        await service.restoreWidget(widget, window, shell);
        expect(calls).to.deep.equal(['addWidget', 'update']);
    });
});
