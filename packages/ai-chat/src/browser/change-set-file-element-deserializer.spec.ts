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
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import { ChangeSetElementDeserializer, ChangeSetElementDeserializerRegistry } from '../common/change-set-element-deserializer.js';
import { ChangeSetFileElementDeserializerContribution } from './change-set-file-element-deserializer.js';
import { ChangeSetElementArgs, ChangeSetFileElement, ChangeSetFileElementFactory } from './change-set-file-element.js';

disableJSDOM();

describe('ChangeSetFileElementDeserializerContribution', () => {

    let received: ChangeSetElementArgs[];
    let deserializer: ChangeSetElementDeserializer;

    beforeEach(() => {
        received = [];
        const contribution = new ChangeSetFileElementDeserializerContribution();
        const factory: ChangeSetFileElementFactory = args => {
            received.push(args);
            return { ensureInitialized: async () => { } } as unknown as ChangeSetFileElement;
        };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (contribution as any).fileElementFactory = factory;
        contribution.registerDeserializers({
            register: (d: ChangeSetElementDeserializer) => { deserializer = d; }
        } as unknown as ChangeSetElementDeserializerRegistry);
    });

    it('passes the read-only flag to the element factory', async () => {
        await deserializer.deserialize({ kind: 'file', uri: 'file:///a.ts', readOnly: true }, { chatSessionId: 's', requestId: 'r' });
        expect(received).to.have.length(1);
        expect(received[0].readOnly).to.be.true;
    });

    it('passes undefined when the flag is absent', async () => {
        await deserializer.deserialize({ kind: 'file', uri: 'file:///a.ts' }, { chatSessionId: 's', requestId: 'r' });
        expect(received).to.have.length(1);
        expect(received[0].readOnly).to.be.undefined;
    });
});
