// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH.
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

import { expect } from 'chai';
import { NotebookOpenHandler } from './notebook-open-handler.js';
import { NotebookTypeDescriptor } from '../common/notebook-protocol.js';

disableJSDOM();

describe('NotebookOpenHandler.registerNotebookType', () => {
    it('disposing a registration twice keeps other notebook types', () => {
        const handler = new NotebookOpenHandler();
        const first: NotebookTypeDescriptor = { type: 'first', displayName: 'First' };
        const second: NotebookTypeDescriptor = { type: 'second', displayName: 'Second' };
        const disposable = handler.registerNotebookType(first);
        handler.registerNotebookType(second);
        disposable.dispose();
        // Disposable.create has no double-dispose guard, so a second dispose
        // must not splice(-1, 1) and drop the last notebook type.
        disposable.dispose();
        const types = (handler as unknown as { notebookTypes: NotebookTypeDescriptor[] }).notebookTypes;
        expect(types.map(t => t.type)).to.deep.equal(['second']);
    });
});
