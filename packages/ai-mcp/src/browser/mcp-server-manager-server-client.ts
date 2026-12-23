// *****************************************************************************
// Copyright (C) 2025 Dirk Fauth and others.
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

import { injectable, inject, named } from '@theia/core/shared/inversify';
import { MCPServerDescription } from '../common/index.js';
import { generateUuid } from '@theia/core/lib/common/uuid';
import { cleanServerDescription, MCPServerDescriptionRCP, MCPServerManagerServerClient } from '../common/mcp-protocol.js';
import { ILogger } from '@theia/core';

type StoredServerInfo = Pick<MCPServerDescription, 'name' | 'resolve'> & {
    /** Whether the backend has reported the server since this was stored. */
    known?: boolean;
};

@injectable()
export class MCPServerManagerServerClientImpl implements MCPServerManagerServerClient {

    @inject(ILogger) @named('ai-mcp:MCPServerManagerServerClientImpl')
    protected readonly logger: ILogger;

    protected serverDescriptions: Map<string, StoredServerInfo> = new Map();

    addServerDescription(description: MCPServerDescription): MCPServerDescriptionRCP {
        if (description.resolve) {
            const serverDescription: MCPServerDescriptionRCP = {
                ...description,
                resolveId: generateUuid(),
            };

            // store only the name and resolve function
            if (serverDescription.resolveId) {
                this.serverDescriptions.set(serverDescription.resolveId, {
                    name: description.name,
                    resolve: description.resolve
                });
            }

            return serverDescription;
        }
        return description;
    }

    getResolveFunction(name: string): MCPServerDescription['resolve'] {
        for (const storedInfo of this.serverDescriptions.values()) {
            if (storedInfo.name === name) {
                return storedInfo.resolve;
            }
        }
        return undefined;
    }

    async resolveServerDescription(description: MCPServerDescriptionRCP): Promise<MCPServerDescription> {
        const cleanDescription = cleanServerDescription(description);
        if (description.resolveId) {
            const storedInfo = this.serverDescriptions.get(description.resolveId);
            if (storedInfo?.resolve) {
                const updated = await storedInfo.resolve(cleanDescription);
                if (updated) {
                    return updated;
                }
            }
        }
        return cleanDescription;
    }

    cleanServers(serverNames: string[]): void {
        const currentNamesSet = new Set(serverNames);
        for (const [resolveId, storedInfo] of this.serverDescriptions.entries()) {
            if (currentNamesSet.has(storedInfo.name)) {
                storedInfo.known = true;
            } else if (storedInfo.known) {
                this.logger.debug('Removing a frontend stored resolve function because the corresponding MCP server was removed', storedInfo);
                this.serverDescriptions.delete(resolveId);
            }
            // Otherwise the names were requested before the server was added. Without its resolve function it would be launched with unresolved values.
        }
    }
}
