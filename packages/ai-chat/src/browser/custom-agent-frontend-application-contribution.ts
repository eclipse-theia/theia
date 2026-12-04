// *****************************************************************************
// Copyright (C) 2024 EclipseSource GmbH.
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

import { AgentService, CustomAgentDescription, CustomAgentPromptOverrideMergeReport, PromptFragmentCustomizationService } from '@theia/ai-core';
import { Command, CommandContribution, CommandRegistry, ILogger, MessageService, nls } from '@theia/core';
import { FrontendApplicationContribution, LocalStorageService } from '@theia/core/lib/browser';
import { inject, injectable, optional, named } from '@theia/core/shared/inversify';
import { ChatAgentService } from '../common/index.js';
import { CustomAgentFactory } from './custom-agent-factory.js';

/** Local-storage key recording that the user dismissed the prompt-override merge offer for good. */
const PROMPT_OVERRIDE_MERGE_DONT_SHOW_AGAIN_KEY = 'ai-chat.customAgents.promptOverrideMerge.dontShowAgain';

export const MERGE_CUSTOM_AGENT_PROMPT_OVERRIDES_COMMAND: Command = Command.toLocalizedCommand(
    {
        id: 'ai-chat.customAgents.mergePromptOverrides',
        label: 'Merge custom-agent prompt overrides into agent.md',
        category: 'AI'
    },
    'theia/ai/chat/customAgents/mergePromptOverrides',
    'theia/ai/chat/category'
);

@injectable()
export class AICustomAgentsFrontendApplicationContribution implements FrontendApplicationContribution, CommandContribution {
    @inject(CustomAgentFactory)
    protected readonly customAgentFactory: CustomAgentFactory;

    @inject(PromptFragmentCustomizationService) @optional()
    protected readonly customizationService: PromptFragmentCustomizationService;

    @inject(AgentService)
    private readonly agentService: AgentService;

    @inject(ChatAgentService)
    private readonly chatAgentService: ChatAgentService;

    @inject(MessageService) @optional()
    protected readonly messageService?: MessageService;

    @inject(LocalStorageService)
    protected readonly storageService: LocalStorageService;

    @inject(ILogger) @named('ai-chat:AICustomAgentsFrontendApplicationContribution')
    protected readonly logger: ILogger;

    private knownCustomAgents: Map<string, CustomAgentDescription> = new Map();

    /** Ensures the merge offer is shown at most once per session. */
    protected promptOverrideMergeOffered = false;
    /** The merge offer in progress, from the pending check until the user's choice is handled. */
    protected promptOverrideMergeOfferInProgress: Promise<void> | undefined;

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand(MERGE_CUSTOM_AGENT_PROMPT_OVERRIDES_COMMAND, {
            isEnabled: () => !!this.customizationService,
            execute: () => this.mergePromptOverrides()
        });
    }

    onStart(): void {
        this.customizationService?.onDidChangeCustomAgents(() => this.refreshCustomAgents());
        this.refreshCustomAgents().catch(e => this.logger.error('Failed to load custom agents', e));
    }

    protected async refreshCustomAgents(): Promise<void> {
        if (!this.customizationService) {
            return;
        }
        // Checked on every refresh, not only at start, because the workspace's additional template directories
        // are populated asynchronously. Not awaited: overrides keep applying, so loading the agents needn't wait.
        this.offerPromptOverrideMerge();

        const customAgents = await this.customizationService.getCustomAgents();
        const customAgentsToAdd = customAgents.filter(agent =>
            !this.knownCustomAgents.has(agent.id) || !CustomAgentDescription.equals(this.knownCustomAgents.get(agent.id)!, agent));
        const customAgentIdsToRemove = [...this.knownCustomAgents.values()].filter(agent =>
            !customAgents.find(a => CustomAgentDescription.equals(a, agent))).map(a => a.id);

        // delete first so we don't have to deal with the case where we add and remove the same agentId
        customAgentIdsToRemove.forEach(id => {
            this.chatAgentService.unregisterChatAgent(id);
            this.agentService.unregisterAgent(id);
            this.knownCustomAgents.delete(id);
        });
        customAgentsToAdd.forEach(agent => {
            this.customAgentFactory(agent.id, agent.name, agent.description, agent.prompt, agent.defaultLLM, agent.showInChat, agent.promptVariants);
            this.knownCustomAgents.set(agent.id, agent);
        });
    }

    /**
     * Offers, at most once per session, to merge the custom agents' prompt overrides into their `agent.md`.
     * Nothing is written unless the user chooses "Merge". "Don't Show Again" is persisted in local storage rather
     * than a preference, because prompt-override support is transitional and removed in 1.79.
     */
    protected offerPromptOverrideMerge(): void {
        if (!this.customizationService || !this.messageService || this.promptOverrideMergeOffered || this.promptOverrideMergeOfferInProgress) {
            return;
        }
        this.promptOverrideMergeOfferInProgress = this.doOfferPromptOverrideMerge()
            .catch(e => this.logger.warn('Failed to offer merging custom-agent prompt overrides', e))
            .finally(() => this.promptOverrideMergeOfferInProgress = undefined);
    }

    protected async doOfferPromptOverrideMerge(): Promise<void> {
        if (!this.customizationService || !this.messageService) {
            return;
        }
        if (await this.storageService.getData<boolean>(PROMPT_OVERRIDE_MERGE_DONT_SHOW_AGAIN_KEY)) {
            this.promptOverrideMergeOffered = true;
            return;
        }
        if (!(await this.customizationService.hasPendingCustomAgentPromptOverrides())) {
            return;
        }
        this.promptOverrideMergeOffered = true;
        const merge = nls.localizeByDefault('Merge');
        const notNow = nls.localizeByDefault('Not Now');
        const dontShowAgain = nls.localizeByDefault("Don't Show Again");
        const message = nls.localize(
            'theia/ai/chat/customAgents/mergePromptOverrides/message',
            'Some custom agents have a deprecated prompt override (`prompt.prompttemplate` or `<name>_prompt.prompttemplate`) '
            + 'that replaces the prompt in their `agent.md`. Merge the overrides into `agent.md`? Each override is kept as a `.bak` backup.'
        );
        const choice = await this.messageService.info(message, merge, notNow, dontShowAgain);
        if (choice === merge) {
            await this.mergePromptOverrides();
        } else if (choice === dontShowAgain) {
            await this.storageService.setData(PROMPT_OVERRIDE_MERGE_DONT_SHOW_AGAIN_KEY, true);
        }
        // "Not Now" or dismissal: the offer reappears next session.
    }

    protected async mergePromptOverrides(): Promise<void> {
        if (!this.customizationService) {
            return;
        }
        try {
            this.showPromptOverrideMergeSummary(await this.customizationService.mergeCustomAgentPromptOverrides());
        } catch (e) {
            this.logger.warn('Failed to merge custom-agent prompt overrides', e);
        }
    }

    protected showPromptOverrideMergeSummary(reports: CustomAgentPromptOverrideMergeReport[]): void {
        if (reports.length === 0) {
            this.messageService?.info(nls.localize('theia/ai/chat/customAgents/mergePromptOverrides/empty', 'No custom-agent prompt overrides to merge.'));
            return;
        }
        const merged = reports.reduce((sum, r) => sum + r.merged, 0);
        const failed = reports.reduce((sum, r) => sum + r.failed, 0);
        const message = nls.localize(
            'theia/ai/chat/customAgents/mergePromptOverrides/result',
            'Custom-agent prompt overrides: {0} merged into agent.md, {1} failed.',
            merged, failed
        );
        // Keep the result visible until the user dismisses it.
        if (failed > 0) {
            this.messageService?.warn(message, { timeout: 0 });
        } else {
            this.messageService?.info(message, { timeout: 0 });
        }
    }

    onStop(): void {
    }
}
