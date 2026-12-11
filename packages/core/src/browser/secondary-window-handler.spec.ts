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

import { enableJSDOM } from './test/jsdom.js';
let disableJSDOM = enableJSDOM();
import { expect } from 'chai';

import { Widget } from '@lumino/widgets';
import { Emitter } from '../common/event.js';
// load the shell first, loading it through the secondary window handler hits a circular import
import { ApplicationShell } from './shell/application-shell.js';
import { TabDropEvent } from './shell/native-tab-drag-service.js';
import { SecondaryWindowHandler } from './secondary-window-handler.js';

disableJSDOM();

describe('SecondaryWindowHandler', () => {

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    it('should update the widget of a dropped tab', () => {
        const onDidDropTab = new Emitter<TabDropEvent>();
        const handler = Object.assign(new SecondaryWindowHandler(), {
            secondaryWindowService: { beforeWidgetRestore: new Emitter<[Widget, Window]>().event },
            nativeTabDragService: { onDidDropTab: onDidDropTab.event },
            windowService: { focus: () => undefined }
        });
        const shell = Object.create(ApplicationShell.prototype) as ApplicationShell;
        shell.activateWidget = async () => undefined;
        handler.init(shell, () => {
            throw new Error('Unexpected dock panel renderer creation');
        });
        let updated = false;
        const widget = new Widget();
        widget.update = () => { updated = true; };
        onDidDropTab.fire({ title: widget.title, window });
        expect(updated).to.be.true;
    });
});
