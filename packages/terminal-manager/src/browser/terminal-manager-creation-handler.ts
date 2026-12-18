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

import { injectable, inject } from '@theia/core/shared/inversify';
import { WidgetManager, WidgetOpenerOptions } from '@theia/core/lib/browser';
import { TerminalWidget } from '@theia/terminal/lib/browser/base/terminal-widget';
import { TerminalCreationHandler } from '@theia/terminal/lib/browser/terminal-creation-handler';
import { TerminalManagerWidget } from './terminal-manager-widget.js';
import { TerminalManagerFrontendViewContribution } from './terminal-manager-frontend-view-contribution.js';
import { TerminalManagerPreferences } from './terminal-manager-preferences.js';
import { TerminalManagerTreeTypes } from './terminal-manager-types.js';

/**
 * A {@link TerminalCreationHandler} that routes terminals into the terminal
 * manager widget when tree grouping mode is active.
 *
 * This hooks into {@link TerminalFrontendContribution.open} so that terminals
 * created by any caller (plugins, tasks, debug, etc.) are routed into
 * the manager at the point of placement, rather than being intercepted
 * after the fact via `onDidCreateTerminal` events.
 *
 * Terminals that belong to a collection are placed on its page;
 * other terminals get their own numbered pages.
 */
@injectable()
export class TerminalManagerCreationHandler implements TerminalCreationHandler {

    get priority(): number {
        return this.preferences.get('terminal.grouping.mode') === 'tree' ? 100 : -200;
    }

    @inject(TerminalManagerFrontendViewContribution)
    protected readonly terminalManagerViewContribution: TerminalManagerFrontendViewContribution;

    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(TerminalManagerPreferences)
    protected readonly preferences: TerminalManagerPreferences;

    async onWillOpenTerminal(terminal: TerminalWidget, options?: WidgetOpenerOptions): Promise<boolean | undefined> {
        if (this.preferences.get('terminal.grouping.mode') !== 'tree') {
            return false;
        }

        if (terminal.hiddenFromUser) {
            return false;
        }

        const resolvedWidget = this.terminalManagerViewContribution.tryGetWidget()
            ?? await this.widgetManager.getOrCreateWidget<TerminalManagerWidget>(TerminalManagerWidget.ID);
        if (!(resolvedWidget instanceof TerminalManagerWidget)) {
            return false;
        }

        if (!resolvedWidget.terminalWidgetIdsToNodeIds.has(terminal.id)) {
            const splitGroupId = this.getSplitGroupId(resolvedWidget, terminal, options);
            if (splitGroupId) {
                resolvedWidget.addWidgetToTerminalGroup(terminal, splitGroupId);
            } else {
                resolvedWidget.placeTerminal(terminal);
            }
            await this.terminalManagerViewContribution.openView({ reveal: true });
        }

        return true;
    }

    /**
     * Returns the group to add the terminal to if it is opened as a split, either of a parent terminal
     * given by its location or of the reference widget of a `split-*` mode.
     * A terminal whose parent terminal is not managed by the terminal manager is not split, like in the tabbed layout.
     * A `split-*` mode falls back to the active group if its reference is not managed by the terminal manager.
     */
    protected getSplitGroupId(
        managerWidget: TerminalManagerWidget, terminal: TerminalWidget, options?: WidgetOpenerOptions
    ): TerminalManagerTreeTypes.GroupId | undefined {
        const { model } = managerWidget.treeWidget;
        if (typeof terminal.location === 'object' && 'parentTerminal' in terminal.location) {
            return this.getGroupIdOfTerminal(managerWidget, terminal.location.parentTerminal);
        }
        const widgetOptions = options?.widgetOptions;
        if (widgetOptions?.mode?.startsWith('split-')) {
            const refId = widgetOptions.ref?.id;
            return (refId && this.getGroupIdOfTerminal(managerWidget, refId)) || model.activeGroupNode?.id;
        }
        return undefined;
    }

    protected getGroupIdOfTerminal(managerWidget: TerminalManagerWidget, terminalWidgetId: string): TerminalManagerTreeTypes.GroupId | undefined {
        const nodeId = managerWidget.terminalWidgetIdsToNodeIds.get(terminalWidgetId);
        const node = nodeId ? managerWidget.treeWidget.model.getNode(nodeId) : undefined;
        return TerminalManagerTreeTypes.isTerminalNode(node) ? node.parentGroupId : undefined;
    }
}
