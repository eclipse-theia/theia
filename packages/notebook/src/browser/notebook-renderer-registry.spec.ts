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

import { expect } from 'chai';
import { NotebookRendererRegistry } from './notebook-renderer-registry.js';
import { NotebookRendererDescriptor } from '../common/notebook-protocol.js';

function renderer(id: string): NotebookRendererDescriptor {
    return { id, displayName: id, mimeTypes: [], entrypoint: 'renderer.js' };
}

describe('NotebookRendererRegistry', () => {
    it('disposing a renderer registration twice keeps other renderers', () => {
        const registry = new NotebookRendererRegistry();
        const disposable = registry.registerNotebookRenderer(renderer('first'), '/base');
        registry.registerNotebookRenderer(renderer('second'), '/base');
        disposable.dispose();
        // Disposable.create has no double-dispose guard, so a second dispose
        // must not splice(-1, 1) and drop the last renderer.
        disposable.dispose();
        expect(registry.notebookRenderers.map(r => r.id)).to.deep.equal(['second']);
    });

    it('disposing a static preload registration twice keeps other preloads', () => {
        const registry = new NotebookRendererRegistry();
        const disposable = registry.registerStaticNotebookPreload('first', 'a.js', '/base');
        registry.registerStaticNotebookPreload('second', 'b.js', '/base');
        disposable.dispose();
        disposable.dispose();
        expect(registry.staticNotebookPreloads.map(p => p.type)).to.deep.equal(['second']);
    });
});
