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

import { expect } from 'chai';
import Ajv from '@theia/core/shared/ajv';
import { bindPreferenceConfigurations } from '@theia/core';
import { JsonSchemaConfiguration, JsonSchemaDataStore } from '@theia/core/lib/browser/json-schema-store';
import URI from '@theia/core/lib/common/uri';
import { Container } from '@theia/core/shared/inversify';
import { mcpJsonSchemaId } from '../common/mcp-json-preferences.js';
import { McpJsonSchemaContribution } from './mcp-json-schema-contribution.js';

describe('McpJsonSchemaContribution', () => {
    let contribution: McpJsonSchemaContribution;
    let store: JsonSchemaDataStore;

    beforeEach(() => {
        const container = new Container();
        bindPreferenceConfigurations(container.bind.bind(container));
        container.bind(JsonSchemaDataStore).toSelf().inSingletonScope();
        container.bind(McpJsonSchemaContribution).toSelf().inSingletonScope();
        contribution = container.get(McpJsonSchemaContribution);
        store = container.get(JsonSchemaDataStore);
    });

    it('applies to the workspace files and the user-level file that Theia reads', () => {
        const schemas: JsonSchemaConfiguration[] = [];
        contribution.registerSchemas({ registerSchema: schema => schemas.push(schema) });

        expect(schemas).to.deep.equal([{ fileMatch: ['/.theia/mcp.json', '/.vscode/mcp.json', 'user-storage:/user/mcp.json'], url: mcpJsonSchemaId }]);
    });

    it('accepts and rejects the same combinations of type, command and url as the configuration provider', () => {
        const validate = new Ajv().compile(JSON.parse(store.getSchema(new URI(mcpJsonSchemaId))!));
        const isValid = (server: object): boolean => !!validate({ servers: { server } });

        expect(isValid({ command: 'node' })).to.be.true;
        expect(isValid({ type: 'stdio', command: 'node' })).to.be.true;
        expect(isValid({ url: 'https://example.com' })).to.be.true;
        expect(isValid({ type: 'sse', url: 'https://example.com' })).to.be.true;

        expect(isValid({})).to.be.false;
        expect(isValid({ type: 'http', command: 'node' })).to.be.false;
        expect(isValid({ type: 'stdio', url: 'https://example.com' })).to.be.false;
        expect(isValid({ type: 'pipe', command: 'node' })).to.be.false;
    });
});
