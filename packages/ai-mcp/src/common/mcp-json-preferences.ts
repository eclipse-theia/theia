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

import { interfaces } from '@theia/core/shared/inversify';
import { nls, PreferenceConfiguration, PreferenceContribution, PreferenceSchema, PreferenceScope } from '@theia/core';

/** Name of the preference section that holds the content of `mcp.json` files. */
export const MCP_JSON_SECTION = 'mcp';

export const mcpJsonSchemaId = 'vscode://schemas/mcp';

export const mcpJsonPreferencesSchema: PreferenceSchema = {
    scope: PreferenceScope.Folder,
    properties: {
        [MCP_JSON_SECTION]: {
            $ref: mcpJsonSchemaId,
            description: nls.localizeByDefault('Model Context Protocol Servers'),
            // The preference service only reports that a file was removed while another one still applies if there is a default.
            default: { servers: {}, inputs: [] },
            restricted: true
        }
    }
};

export function bindMcpJsonPreferences(bind: interfaces.Bind): void {
    bind(PreferenceContribution).toConstantValue({ schema: mcpJsonPreferencesSchema });
    bind(PreferenceConfiguration).toConstantValue({ name: MCP_JSON_SECTION });
}
