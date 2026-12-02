// *****************************************************************************
// Copyright (C) 2026 Safi Seid-Ahmad, K2view and others.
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

import { nls } from '@theia/core';
import { ReactDialog } from '@theia/core/lib/browser/dialogs/react-dialog';
import * as React from '@theia/core/shared/react';

/** The options chosen in the {@link ChatSessionExportDialog}. */
export interface ChatSessionExportOptions {
    includeModelLog: boolean;
}

/**
 * Asks the user to confirm the export of a chat and, if a model log exists, whether to include it.
 */
export class ChatSessionExportDialog extends ReactDialog<ChatSessionExportOptions> {

    protected includeModelLog = false;

    constructor(protected readonly showModelLogOption: boolean) {
        super({ title: nls.localize('theia/ai-chat-ui/exportChatTitle', 'Export Chat') });
        this.appendCloseButton(nls.localizeByDefault('Cancel'));
        this.appendAcceptButton(nls.localizeByDefault('Export'));
    }

    get value(): ChatSessionExportOptions {
        return { includeModelLog: this.includeModelLog };
    }

    protected handleModelLogChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
        this.includeModelLog = event.target.checked;
    };

    protected render(): React.ReactNode {
        return (
            <div className="theia-chat-session-export-dialog">
                <p className="theia-chat-session-export-notice">
                    {nls.localize('theia/ai-chat-ui/exportChatNotice',
                        'The exported file contains the full conversation, including prompts, file contents and tool output.')}
                </p>
                {this.showModelLogOption && (
                    <label className="theia-chat-session-export-option">
                        <input
                            type="checkbox"
                            defaultChecked={false}
                            onChange={this.handleModelLogChange}
                        />
                        {nls.localize('theia/ai-chat-ui/exportChatModelLog',
                            'Include model log (raw requests sent to the language model, recorded since the last reload)')}
                    </label>
                )}
            </div>
        );
    }
}
