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

import { nls, PreferenceConfigurations } from '@theia/core';
import { JsonSchemaContribution, JsonSchemaDataStore, JsonSchemaRegisterContext } from '@theia/core/lib/browser/json-schema-store';
import { IJSONSchema } from '@theia/core/lib/common/json-schema';
import URI from '@theia/core/lib/common/uri';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { UserStorageUri } from '@theia/userstorage/lib/browser/user-storage-uri';
import { inputsSchema } from '@theia/variable-resolver/lib/browser/variable-input-schema';
import { MCP_JSON_SECTION, mcpJsonSchemaId } from '../common/mcp-json-preferences.js';

/** Offers validation and completion in the `mcp.json` files that Theia reads. */
@injectable()
export class McpJsonSchemaContribution implements JsonSchemaContribution {

    @inject(JsonSchemaDataStore)
    protected readonly jsonSchemaData: JsonSchemaDataStore;

    @inject(PreferenceConfigurations)
    protected readonly preferenceConfigurations: PreferenceConfigurations;

    @postConstruct()
    protected init(): void {
        this.jsonSchemaData.setSchema(new URI(mcpJsonSchemaId), mcpJsonSchema);
    }

    registerSchemas(context: JsonSchemaRegisterContext): void {
        context.registerSchema({
            // Other tools use files of the same name with a different format, e.g. `.cursor/mcp.json`.
            fileMatch: [
                ...this.preferenceConfigurations.getPaths().map(path => `/${path}/${MCP_JSON_SECTION}.json`),
                UserStorageUri.resolve(`${MCP_JSON_SECTION}.json`).toString()
            ],
            url: mcpJsonSchemaId
        });
    }
}

const mcpJsonSchema: IJSONSchema = {
    $id: mcpJsonSchemaId,
    type: 'object',
    title: nls.localizeByDefault('Model Context Protocol Servers'),
    default: { servers: {} },
    properties: {
        servers: {
            type: 'object',
            description: nls.localize('theia/ai/mcp/mcpJson/servers', 'The MCP servers, identified by their name.'),
            additionalProperties: {
                type: 'object',
                anyOf: [
                    { required: ['command'], properties: { type: { enum: ['stdio'] } } },
                    { required: ['url'], properties: { type: { enum: ['http', 'sse'] } } }
                ],
                properties: {
                    type: {
                        type: 'string',
                        enum: ['stdio', 'http', 'sse'],
                        description: nls.localizeByDefault('The type of the server.')
                    },
                    command: {
                        type: 'string',
                        description: nls.localizeByDefault('The command to run the server.')
                    },
                    args: {
                        type: 'array',
                        items: { type: 'string' },
                        description: nls.localizeByDefault('Arguments passed to the server.')
                    },
                    env: {
                        type: 'object',
                        additionalProperties: { type: ['string', 'number'] },
                        description: nls.localizeByDefault('Environment variables passed to the server.')
                    },
                    cwd: {
                        type: 'string',
                        description: nls.localize('theia/ai/mcp/mcpJson/cwd', 'The working directory for the server command.')
                    },
                    url: {
                        type: 'string',
                        description: nls.localizeByDefault('The URL of the Streamable HTTP or SSE endpoint.')
                    },
                    headers: {
                        type: 'object',
                        additionalProperties: { type: 'string' },
                        description: nls.localize('theia/ai/mcp/mcpJson/headers', 'Additional headers sent to the server.')
                    },
                    autostart: {
                        type: 'boolean',
                        default: false,
                        description: nls.localize('theia/ai/mcp/mcpJson/autostart',
                            'Start this server automatically once the workspace is trusted. Only supported by Theia-based applications.')
                    }
                }
            }
        },
        inputs: inputsSchema.definitions!.inputs
    },
    allowComments: true,
    allowTrailingCommas: true
};
