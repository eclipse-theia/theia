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
import { URI } from '@theia/core';
import { ChangeSetChangeEvent, ChangeSetElement, ChangeSetImpl } from './change-set.js';

function element(path: string): ChangeSetElement {
    return { uri: new URI(`file://${path}`) };
}

function collectEvents(changeSet: ChangeSetImpl): ChangeSetChangeEvent[] {
    const events: ChangeSetChangeEvent[] = [];
    changeSet.onDidChangeContents(event => events.push(event));
    return events;
}

function uriStrings(uris: URI[] | undefined): string[] {
    return (uris ?? []).map(uri => uri.toString());
}

describe('ChangeSetImpl.setElements', () => {
    it('reports brand-new elements as added, not modified', () => {
        const changeSet = new ChangeSetImpl();
        const events = collectEvents(changeSet);
        const a = element('/a.ts');
        const b = element('/b.ts');

        changeSet.setElements(a, b);

        expect(uriStrings(events.at(-1)?.added)).to.deep.equal([a.uri.toString(), b.uri.toString()]);
        expect(uriStrings(events.at(-1)?.modified)).to.deep.equal([]);
        expect(uriStrings(events.at(-1)?.removed)).to.deep.equal([]);
    });

    it('reports replaced elements as modified, not added', () => {
        const first = element('/a.ts');
        const changeSet = new ChangeSetImpl([first]);
        const events = collectEvents(changeSet);
        const replacement = element('/a.ts');

        changeSet.setElements(replacement);

        expect(uriStrings(events.at(-1)?.added)).to.deep.equal([]);
        expect(uriStrings(events.at(-1)?.modified)).to.deep.equal([replacement.uri.toString()]);
        expect(uriStrings(events.at(-1)?.removed)).to.deep.equal([]);
    });

    it('reports elements missing from the new set as removed', () => {
        const changeSet = new ChangeSetImpl([element('/a.ts'), element('/b.ts')]);
        const events = collectEvents(changeSet);
        const kept = element('/b.ts');

        changeSet.setElements(kept);

        expect(uriStrings(events.at(-1)?.added)).to.deep.equal([]);
        expect(uriStrings(events.at(-1)?.modified)).to.deep.equal([kept.uri.toString()]);
        expect(uriStrings(events.at(-1)?.removed)).to.deep.equal(['file:///a.ts']);
    });

    it('clearing with no elements reports everything as removed', () => {
        const changeSet = new ChangeSetImpl([element('/a.ts')]);
        const events = collectEvents(changeSet);

        changeSet.setElements();

        expect(changeSet.getElements()).to.deep.equal([]);
        expect(uriStrings(events.at(-1)?.removed)).to.deep.equal(['file:///a.ts']);
    });
});

describe('ChangeSetImpl.addElements', () => {
    it('reports new elements as added and replacements as modified', () => {
        const changeSet = new ChangeSetImpl();
        const events = collectEvents(changeSet);
        const a = element('/a.ts');

        changeSet.addElements(a);
        expect(uriStrings(events.at(-1)?.added)).to.deep.equal([a.uri.toString()]);
        expect(uriStrings(events.at(-1)?.modified)).to.deep.equal([]);

        changeSet.addElements(element('/a.ts'));
        expect(uriStrings(events.at(-1)?.added)).to.deep.equal([]);
        expect(uriStrings(events.at(-1)?.modified)).to.deep.equal([a.uri.toString()]);
    });
});
