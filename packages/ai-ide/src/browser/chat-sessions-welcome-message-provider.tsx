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

import { ChatWelcomeMessageProvider } from '@theia/ai-chat-ui/lib/browser/chat-tree-view';
import { BYPASS_MODEL_REQUIREMENT_PREF, WELCOME_SCREEN_SESSIONS_PREF } from '@theia/ai-chat/lib/common/ai-chat-preferences';
import { AI_CHAT_SHOW_CHATS_COMMAND } from '@theia/ai-chat-ui/lib/browser/chat-view-commands';
import { ChatSessionListService } from './chat-session-list-service.js';
import { ChatSessionListRenderer } from './chat-session-list-renderer.js';
import { SectionedSessions } from './chat-session-list-components.js';
import { FrontendLanguageModelRegistry } from '@theia/ai-core/lib/common';
import { CommandRegistry, Emitter, Event, PreferenceService } from '@theia/core';
import { ApplicationShell } from '@theia/core/lib/browser';
import { AISessionsWidget } from './ai-sessions-widget.js';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import * as React from '@theia/core/shared/react';

@injectable()
export class ChatSessionsWelcomeMessageProvider implements ChatWelcomeMessageProvider {

    readonly priority = 50;

    @inject(CommandRegistry)
    protected readonly commandRegistry: CommandRegistry;

    @inject(PreferenceService)
    protected readonly preferenceService: PreferenceService;

    @inject(FrontendLanguageModelRegistry)
    protected readonly languageModelRegistry: FrontendLanguageModelRegistry;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(ChatSessionListService)
    protected readonly sessionListService: ChatSessionListService;

    @inject(ChatSessionListRenderer)
    protected readonly sessionListRenderer: ChatSessionListRenderer;

    protected _inputEnabled = false;

    protected _sessionsWidgetAttached = false;

    protected readonly onStateChangedEmitter = new Emitter<void>();
    readonly onStateChanged: Event<void> = this.onStateChangedEmitter.event;

    @postConstruct()
    protected init(): void {
        this.sessionListService.onStateChanged(() => {
            this.onStateChangedEmitter.fire();
        });

        this.updateInputEnabled();
        this.languageModelRegistry.onChange(() => {
            this.updateInputEnabled();
        });
        this.preferenceService.onPreferenceChanged(e => {
            if (e.preferenceName === BYPASS_MODEL_REQUIREMENT_PREF) {
                this.updateInputEnabled();
            } else if (e.preferenceName === WELCOME_SCREEN_SESSIONS_PREF) {
                this.onStateChangedEmitter.fire();
            }
        });

        this._sessionsWidgetAttached = this.isSessionsWidgetAttached();
        this.shell.onDidAddWidget(widget => {
            if (widget.id === AISessionsWidget.ID) {
                this._sessionsWidgetAttached = true;
                this.onStateChangedEmitter.fire();
            }
        });
        this.shell.onDidRemoveWidget(widget => {
            if (widget.id === AISessionsWidget.ID) {
                this._sessionsWidgetAttached = false;
                this.onStateChangedEmitter.fire();
            }
        });
    }

    protected isSessionsWidgetAttached(): boolean {
        const areas: ApplicationShell.Area[] = ['left', 'right', 'main', 'bottom'];
        return areas.some(area =>
            this.shell.getWidgets(area).some(w => w.id === AISessionsWidget.ID && !w.isDisposed)
        );
    }

    protected async updateInputEnabled(): Promise<void> {
        const models = await this.languageModelRegistry.getLanguageModels();
        const hasReadyModels = models.some(model => model.status.status === 'ready');
        const bypassed = this.preferenceService.get<boolean>(BYPASS_MODEL_REQUIREMENT_PREF, false);
        const enabled = hasReadyModels || bypassed;
        if (this._inputEnabled !== enabled) {
            this._inputEnabled = enabled;
            this.onStateChangedEmitter.fire();
        }
    }

    renderWelcomeMessage(): React.ReactNode {
        if (this._sessionsWidgetAttached) {
            return undefined;
        }
        if (!this._inputEnabled) {
            return undefined;
        }
        const sections = this.sessionListService.getSections();
        const sessionCount = sections.active.length + sections.restored.length;
        if (!this.sessionListService.isPersistenceEnabled() || sessionCount === 0) {
            return undefined;
        }
        return this.renderSessionsSection(sections);
    }

    protected renderSessionsSection(sections: SectionedSessions): React.ReactNode {
        const maxSessions = this.preferenceService.get<number>(WELCOME_SCREEN_SESSIONS_PREF, 20);
        const rows = this.sessionListService.buildRows(sections);

        return (
            <div className="theia-WelcomeMessage" key="sessions-section">
                <div className="theia-ChatSessions-Section">
                    {this.sessionListRenderer.renderSessionsList(rows, {
                        maxSessions,
                        onBrowseAll: this.handleBrowseAllChats
                    })}
                </div>
            </div>
        );
    }

    protected handleBrowseAllChats = (): void => {
        this.commandRegistry.executeCommand(AI_CHAT_SHOW_CHATS_COMMAND.id);
    };
}
