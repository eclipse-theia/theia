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
import { ReactElement } from '@theia/core/shared/react';
import { URI } from '@theia/core';
import { ChangeSet, ChangeSetElement } from '@theia/ai-chat';
import { ChangeSetAcceptAction } from './change-set-accept-action.js';

function element(name: string, readOnly?: boolean): ChangeSetElement {
    return { uri: new URI(`file:///${name}`), state: 'pending', readOnly, apply: async () => { } };
}

function isApplyAllDisabled(...elements: ChangeSetElement[]): boolean {
    const changeSet = { getElements: () => elements } as unknown as ChangeSet;
    const button = new ChangeSetAcceptAction().render(changeSet) as ReactElement<{ disabled: boolean }>;
    return button.props.disabled;
}

describe('ChangeSetAcceptAction', () => {
    it('is disabled when every pending element is read-only', () => {
        expect(isApplyAllDisabled(element('a', true), element('b', true))).to.be.true;
    });

    it('is enabled when a pending element is not read-only', () => {
        expect(isApplyAllDisabled(element('a', true), element('b'))).to.be.false;
    });
});
