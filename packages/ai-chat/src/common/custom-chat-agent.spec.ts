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

import 'reflect-metadata';

import { expect } from 'chai';
import { CustomChatAgent } from './custom-chat-agent.js';

describe('CustomChatAgent', () => {

    const createAgent = (id: string, name: string): CustomChatAgent => {
        const agent = new CustomChatAgent();
        agent.id = id;
        agent.name = name;
        agent.prompt = `${name} prompt`;
        agent.promptVariants = [{ id: 'concise', template: 'concise prompt' }];
        return agent;
    };

    it('derives the prompt id from the agent id', () => {
        const agent = createAgent('foo', 'Foo');

        expect(agent.prompts.map(p => p.id)).to.deep.equal(['foo_prompt']);
        expect(agent.prompts[0].defaultVariant).to.deep.equal({ id: 'foo_prompt', template: 'Foo prompt' });
        expect(agent.prompts[0].variants).to.deep.equal([{ id: 'concise', template: 'concise prompt' }]);
    });

    it('keeps the prompt id and variants when the agent is renamed', () => {
        const renamed = createAgent('foo', 'Renamed');

        expect(renamed.prompts.map(p => p.id)).to.deep.equal(['foo_prompt']);
        expect(renamed.prompts[0].defaultVariant.id).to.equal('foo_prompt');
        expect(renamed.prompts[0].variants?.map(v => v.id)).to.deep.equal(['concise']);
    });
});
