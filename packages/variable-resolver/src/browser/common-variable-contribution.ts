// *****************************************************************************
// Copyright (C) 2019 TypeFox and others.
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

import { injectable, inject, optional } from '@theia/core/shared/inversify';
import { VariableContribution, VariableRegistry } from './variable.js';
import { ApplicationServer } from '@theia/core/lib/common/application-protocol';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { CommandService } from '@theia/core/lib/common/command';
import { OS } from '@theia/core/lib/common/os';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { ShellEnvironmentServer } from '@theia/core/lib/common/shell-environment';
import { ResourceContextKey } from '@theia/core/lib/browser/resource-context-key';
import { VariableInput } from './variable-input.js';
import { QuickInputService, QuickPickValue } from '@theia/core/lib/browser';
import { RecursivePartial } from '@theia/core/lib/common/types';
import { cancelled } from '@theia/core/lib/common/cancellation';
import URI from '@theia/core/lib/common/uri';

@injectable()
export class CommonVariableContribution implements VariableContribution {

    @inject(EnvVariablesServer)
    protected readonly env: EnvVariablesServer;

    /** Bound in Electron frontends only, where the backend takes the `PATH` of the user's login shell after it started. */
    @inject(ShellEnvironmentServer) @optional()
    protected readonly shellEnvironment: ShellEnvironmentServer | undefined;

    @inject(CommandService)
    protected readonly commands: CommandService;

    @inject(PreferenceService)
    protected readonly preferences: PreferenceService;

    @inject(ResourceContextKey)
    protected readonly resourceContextKey: ResourceContextKey;

    @inject(QuickInputService) @optional()
    protected readonly quickInputService: QuickInputService;

    @inject(ApplicationServer)
    protected readonly appServer: ApplicationServer;

    registerVariables(variables: VariableRegistry): void {
        variables.registerVariable({
            name: 'execPath',
            resolve: () => this.env.getExecPath()
        });
        variables.registerVariable({
            name: 'pathSeparator',
            resolve: () => OS.backend.isWindows ? '\\' : '/'
        });
        variables.registerVariable({
            name: 'env',
            resolve: async (_, envVariableName) => {
                if (!envVariableName) {
                    return '';
                }
                // The backend reports the environment of the GUI application until the login shell has answered,
                // and a process started with that `PATH` would not find the user's tools.
                await this.shellEnvironment?.whenResolved();
                const envVariable = await this.env.getValue(envVariableName);
                return envVariable?.value || '';
            }
        });
        variables.registerVariable({
            name: 'config',
            resolve: (resourceUri = new URI(this.resourceContextKey.get()), preferenceName) => {
                if (!preferenceName) {
                    return undefined;
                }
                return this.preferences.get(preferenceName, { resource: resourceUri && resourceUri.toString() });
            }
        });
        variables.registerVariable({
            name: 'command',
            resolve: async (contextUri, commandId, configurationSection, commandIdVariables, configuration) => {
                if (commandId) {
                    if (commandIdVariables?.[commandId]) {
                        commandId = commandIdVariables[commandId];
                    }
                    const result = await this.commands.executeCommand(commandId, configuration);
                    // eslint-disable-next-line no-null/no-null
                    if (result === null) {
                        throw cancelled();
                    }
                    return result;
                }
            }
        });
        variables.registerVariable({
            name: 'input',
            resolve: async (resourceUri = new URI(this.resourceContextKey.get()), variable, section, _commandIdVariables, _configuration, declaredInputs) => {
                if (!variable || !section && !declaredInputs) {
                    return undefined;
                }
                const inputs = declaredInputs ?? this.getConfiguredInputs(section!, resourceUri);
                const input = Array.isArray(inputs) && (inputs as RecursivePartial<VariableInput>[]).find(item => !!item && item.id === variable);
                if (!input) {
                    return undefined;
                }
                if (input.type === 'promptString') {
                    if (typeof input.description !== 'string') {
                        return undefined;
                    }
                    const value = await this.quickInputService?.input({
                        prompt: input.description,
                        value: input.default,
                        ...(input.password === true && { password: true }),
                        ignoreFocusLost: true
                    });
                    if (value === undefined) {
                        throw cancelled();
                    }
                    return value;
                }
                if (input.type === 'pickString') {
                    if (typeof input.description !== 'string' || !Array.isArray(input.options)) {
                        return undefined;
                    }
                    const elements: Array<QuickPickValue<string>> = [];
                    for (const option of input.options) {
                        if (typeof option !== 'string') {
                            return undefined;
                        }
                        if (option === input.default) {
                            elements.unshift({
                                description: 'Default',
                                label: option,
                                value: option
                            });
                        } else {
                            elements.push({
                                label: option,
                                value: option
                            });
                        }
                    }
                    const selectedPick = await this.quickInputService?.showQuickPick(elements, {
                        placeholder: input.description,
                        ignoreFocusOut: true
                    });
                    if (!selectedPick) {
                        throw cancelled();
                    }
                    return selectedPick.value;
                }
                if (input.type === 'command') {
                    if (typeof input.command !== 'string') {
                        return undefined;
                    }
                    const result = await this.commands.executeCommand(input.command, input.args);
                    // eslint-disable-next-line no-null/no-null
                    if (result === undefined || result === null) {
                        throw cancelled();
                    }
                    return result;
                }
                return undefined;
            }
        });
    }

    protected getConfiguredInputs(section: string, resourceUri: URI | undefined): unknown {
        const configuration = this.preferences.get<{ inputs?: unknown }>(section, { resource: resourceUri && resourceUri.toString() });
        return !!configuration && 'inputs' in configuration ? configuration.inputs : undefined;
    }
}
