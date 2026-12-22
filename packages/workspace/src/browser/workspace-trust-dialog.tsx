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

import { nls } from '@theia/core';
import { codicon } from '@theia/core/lib/browser';
import { ReactDialog } from '@theia/core/lib/browser/dialogs/react-dialog';
import * as React from '@theia/core/shared/react';
import URI from '@theia/core/lib/common/uri';

export class WorkspaceTrustDialog extends ReactDialog<boolean> {
    protected confirmed = true;

    /**
     * @param folderUris the folders to trust
     * @param resourceTrust set if trust is requested for a folder outside of the workspace instead of the workspace,
     * with an optional message of the requester describing why trust is requested
     */
    constructor(protected readonly folderUris: URI[], protected readonly resourceTrust?: WorkspaceTrustDialog.ResourceTrustOptions) {
        super({
            title: '',
            maxWidth: 500
        });

        this.node.classList.add('workspace-trust-dialog');

        this.appendCloseButton(nls.localizeByDefault("No, I don't trust the authors"));
        this.appendAcceptButton(nls.localizeByDefault('Yes, I trust the authors'));
        this.controlPanel.removeChild(this.errorMessageNode);
    }

    get value(): boolean {
        return this.confirmed;
    }

    protected override handleEscape(): boolean | void {
        this.confirmed = false;
        this.accept();
    }

    override close(): void {
        this.confirmed = false;
        this.accept();
    }

    protected render(): React.ReactNode {
        return (
            <div className="workspace-trust-content">
                <div className="workspace-trust-header">
                    <i className={codicon('shield')}></i>
                    <div className="workspace-trust-title">
                        {nls.localizeByDefault('Do you trust the authors of the files in this folder?')}
                    </div>
                </div>
                {this.resourceTrust
                    ? this.renderResourceTrustDescription(this.resourceTrust)
                    : this.renderWorkspaceTrustDescription()}
                <div className="workspace-trust-description">
                    <a href="https://theia-ide.org/docs/workspace_trust/"
                        title="https://theia-ide.org/docs/workspace_trust/"
                        target="_blank"
                        rel="noopener noreferrer">
                        {nls.localize('theia/workspace/trustLearnMore', "Learn more about Theia's Workspace Trust")}
                    </a>
                </div>
                {this.folderUris.length > 0 && (
                    <div className="workspace-trust-folder">
                        <ul className="workspace-trust-folder-list">
                            {this.folderUris.map(uri => {
                                const stringified = uri.path.fsPath();
                                return (
                                    <li key={stringified}>
                                        {stringified}
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                )}
            </div>
        );
    }

    protected renderResourceTrustDescription(options: WorkspaceTrustDialog.ResourceTrustOptions): React.ReactNode {
        return <>
            {options.message && <div className="workspace-trust-description">{options.message}</div>}
            <div className="workspace-trust-description">
                {nls.localize(
                    'theia/workspace/resourceTrustDialogWarning',
                    'This folder is outside of the workspace. If you trust the authors, code in this folder may be executed. ' +
                    "If you don't trust the authors, we recommend not continuing as the files may be malicious."
                )}
            </div>
        </>;
    }

    protected renderWorkspaceTrustDescription(): React.ReactNode {
        return <>
            <div className="workspace-trust-description">
                {nls.localize(
                    'theia/workspace/trustDialogMessage',
                    'If you trust the authors, code in this folder may be executed, including tasks, debug configurations, extensions, and AI features.'
                )}
            </div>
            <div className="workspace-trust-description">
                {nls.localize(
                    'theia/workspace/trustDialogRestricted',
                    "If you don't trust the authors, the workspace will open in Restricted Mode, which disables these features to protect against potentially harmful code."
                )}
            </div>
        </>;
    }
}

export namespace WorkspaceTrustDialog {
    export interface ResourceTrustOptions {
        /** The message of the requester describing why trust is requested, shown before the warning. */
        message?: string;
    }
}
