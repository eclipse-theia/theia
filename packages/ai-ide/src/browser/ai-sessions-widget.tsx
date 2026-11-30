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

import { ChatSessionListService } from './chat-session-list-service.js';
import { ChatSessionListRenderer } from './chat-session-list-renderer.js';
import { nls } from '@theia/core';
import { codicon, ReactWidget } from '@theia/core/lib/browser';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import * as React from '@theia/core/shared/react';

@injectable()
export class AISessionsWidget extends ReactWidget {

    static readonly ID = 'ai-sessions-widget';
    static readonly LABEL = nls.localize('theia/ai-ide/sessionsView', 'AI Sessions');

    @inject(ChatSessionListService)
    protected readonly sessionListService: ChatSessionListService;

    @inject(ChatSessionListRenderer)
    protected readonly sessionListRenderer: ChatSessionListRenderer;

    @postConstruct()
    protected init(): void {
        this.id = AISessionsWidget.ID;
        this.title.label = AISessionsWidget.LABEL;
        this.title.caption = AISessionsWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = codicon('history');
        this.addClass('ai-sessions-view');

        this.toDispose.pushAll([
            this.sessionListService.onStateChanged(() => this.update()),
            this.sessionListService.onUnreadChanged(() => this.update())
        ]);

        this.update();
    }

    protected render(): React.ReactNode {
        const sections = this.sessionListService.getSections();
        const total = sections.active.length + sections.restored.length;

        if (total === 0) {
            return (
                <div className="ai-sessions-view-empty">
                    <span className={codicon('comment-discussion')} />
                    <p>{nls.localize('theia/ai-ide/noSessions', 'No chat sessions yet.')}</p>
                </div>
            );
        }

        const rows = this.sessionListService.buildRows(sections);

        return (
            <div className="ai-sessions-view-content">
                {this.sessionListRenderer.renderSessionsList(rows)}
            </div>
        );
    }
}
