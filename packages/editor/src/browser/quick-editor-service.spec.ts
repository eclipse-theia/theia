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
let disableJSDOM = enableJSDOM();

import { expect } from 'chai';
import * as sinon from 'sinon';
import { CancellationToken, URI } from '@theia/core';
import { BaseWidget } from '@theia/core/lib/browser';
import { QuickAccessProviderDescriptor } from '@theia/core/lib/browser/quick-input/quick-access';
import { QuickPickItem } from '@theia/core/lib/browser/quick-input/quick-input-service';
import { QuickEditorService } from './quick-editor-service.js';

disableJSDOM();

class TestEditor extends BaseWidget {
    constructor(id: string, private readonly uri: URI) {
        super();
        this.id = id;
    }

    getResourceUri(): URI {
        return this.uri;
    }

    createMoveToUri(resourceUri: URI): URI {
        return resourceUri;
    }
}

describe('QuickEditorService', () => {
    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    it('provides active-group editors in MRU order', () => {
        const current = new TestEditor('current', new URI('file:///workspace/current.ts'));
        const previous = new TestEditor('previous', new URI('file:///workspace/previous.ts'));
        const oldest = new TestEditor('oldest', new URI('file:///workspace/oldest.ts'));
        const activateWidget = sinon.stub();
        const registerQuickAccessProvider = sinon.stub();
        const service = new QuickEditorService();
        Object.assign(service, {
            labelProvider: {
                getIcon: () => '',
                getName: (uri: URI) => uri.displayName,
                getDetails: (uri: URI) => uri.path.fsPath()
            },
            quickAccessRegistry: { registerQuickAccessProvider },
            shell: { currentTabBar: {}, activateWidget },
            editorManager: { getRecentlyUsedEditors: () => [current, previous, oldest] }
        });

        service.registerQuickAccessProvider();

        const descriptor = registerQuickAccessProvider.secondCall.args[0] as QuickAccessProviderDescriptor;
        expect(descriptor.prefix).to.equal(QuickEditorService.ACTIVE_GROUP_MRU_PREFIX);
        const picks = descriptor.getInstance().getPicks('', CancellationToken.None) as QuickPickItem[];
        expect(picks.map(pick => pick.label)).to.deep.equal(['current.ts', 'previous.ts', 'oldest.ts']);
        picks[1].execute?.();
        expect(activateWidget.calledOnceWithExactly('previous')).to.be.true;
    });
});
