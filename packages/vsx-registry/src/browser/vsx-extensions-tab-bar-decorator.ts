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

import { inject, injectable } from '@theia/core/shared/inversify';
import { Event } from '@theia/core/lib/common/event';
import { Title, Widget } from '@theia/core/lib/browser';
import { TabBarDecorator } from '@theia/core/lib/browser/shell/tab-bar-decorator';
import { WidgetDecoration } from '@theia/core/lib/browser/widget-decoration';
import { VSXExtensionsUpdateService } from './vsx-extensions-update-service.js';
import { VSXExtensionsViewContainer } from './vsx-extensions-view-container.js';

/** Shows the number of extensions with an available update as a badge on the Extensions tab. */
@injectable()
export class VSXExtensionsTabBarDecorator implements TabBarDecorator {
    readonly id = 'theia-vsx-extensions-tabbar-decorator';

    @inject(VSXExtensionsUpdateService)
    protected readonly updateService: VSXExtensionsUpdateService;

    get onDidChangeDecorations(): Event<void> {
        return this.updateService.onDidChange;
    }

    decorate(title: Title<Widget>): WidgetDecoration.Data[] {
        if (title.owner instanceof VSXExtensionsViewContainer) {
            const outdated = this.updateService.getOutdatedIds().length;
            return outdated > 0 ? [{ badge: outdated }] : [];
        }
        return [];
    }
}
