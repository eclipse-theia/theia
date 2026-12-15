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

import { ChatAgentLocation, ChatModelPreferencesFactory, ChatRequest, MutableChatModel } from '@theia/ai-chat';
import { generateUuid, URI } from '@theia/core';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { AIChatInputWidget } from './chat-input-widget.js';
import { CHAT_VIEW_LANGUAGE_EXTENSION } from './chat-view-language-contribution.js';

export interface AskAIInputBaseArgs {
    onSubmit: (request: ChatRequest) => void | Promise<void>;
    onCancel: () => void;
}

@injectable()
export abstract class AskAIInputWidgetBase extends AIChatInputWidget {
    protected readonly resourceId = generateUuid();
    protected override heightInLines = 3;
    protected readonly args: AskAIInputBaseArgs | undefined;

    @inject(ChatModelPreferencesFactory)
    protected readonly chatPreferencesFactory: ChatModelPreferencesFactory;

    protected abstract readonly chatAgentLocation: ChatAgentLocation;
    protected abstract get widgetId(): string;

    @postConstruct()
    protected override init(): void {
        super.init();
        this.id = this.widgetId;

        const noOp = () => { };
        // We need to set those values here, otherwise the widget will throw an error
        this.onUnpin = noOp;
        this.onCancel = noOp;
        this.onDeleteChangeSet = noOp;
        this.onDeleteChangeSetElement = noOp;

        // A standalone chat model for the widget, no session needed
        const chatModel = new MutableChatModel(this.chatAgentLocation, this.chatPreferencesFactory());
        this.chatModel = chatModel;
        this.toDispose.push(chatModel);
        this.setEnabled(true);
        this.onQuery = this.handleSubmit.bind(this);
        this.onCancel = this.handleCancel.bind(this);
    }

    protected override getResourceUri(): URI {
        return new URI(`ask-ai:/input-${this.resourceId}.${CHAT_VIEW_LANGUAGE_EXTENSION}`);
    }

    protected async handleSubmit(query: string, mode?: string): Promise<void> {
        const userInput = query.trim();
        if (!userInput) {
            return;
        }
        const request: ChatRequest = {
            text: userInput,
            variables: this._chatModel.context.getVariables(),
            modeId: mode
        };
        try {
            await this.args?.onSubmit(request);
        } catch (error) {
            this.logger.error('Failed to submit Ask AI request.', error);
        }
    }

    protected handleCancel(): void {
        this.args?.onCancel();
    }

    protected override onEscape(): void {
        this.handleCancel();
    }

    /**
     * Override to detect receiving agent without requiring a chat session.
     * This implementation bypasses the session-based pinned agent logic since
     * Ask AI dialogs are ephemeral and don't support agent pinning.
     */
    protected override async updateReceivingAgent(): Promise<void> {
        if (!this.editorRef || !this._chatModel) {
            if (this.receivingAgent !== undefined) {
                this.chatInputReceivingAgentKey.set('');
                this.chatInputHasModesKey.set(false);
                this.receivingAgent = undefined;
                this.update();
            }
            return;
        }

        try {
            const inputText = this.editorRef.getControl().getValue();
            const request = { text: inputText };
            const resolvedContext = { variables: [] };
            const parsedRequest = await this.chatRequestParser.parseChatRequest(request, this._chatModel.location, resolvedContext);
            const agent = this.resolveAgentFromParsedRequest(parsedRequest);
            this.updateAgentState(agent);
        } catch (error) {
            this.logger.warn('Failed to determine receiving agent.', error);
            if (this.receivingAgent !== undefined) {
                this.chatInputReceivingAgentKey.set('');
                this.chatInputHasModesKey.set(false);
                this.receivingAgent = undefined;
                this.update();
            }
        }
    }
}
