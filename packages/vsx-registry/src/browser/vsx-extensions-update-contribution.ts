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

import { inject, injectable, named } from '@theia/core/shared/inversify';
import { ILogger } from '@theia/core';
import { Disposable } from '@theia/core/lib/common/disposable';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { VSXExtensionsModel } from './vsx-extensions-model.js';
import { VSXExtensionsUpdateService } from './vsx-extensions-update-service.js';

/** Checks the installed extensions for updates when the application starts, periodically and when the user enables the check. */
@injectable()
export class VSXExtensionsUpdateContribution implements FrontendApplicationContribution {

    static readonly CHECK_INTERVAL = 12 * 60 * 60 * 1000;
    static readonly PREFERENCE = 'extensions.autoCheckUpdates';

    @inject(VSXExtensionsUpdateService)
    protected readonly updateService: VSXExtensionsUpdateService;

    @inject(VSXExtensionsModel)
    protected readonly model: VSXExtensionsModel;

    @inject(PreferenceService)
    protected readonly preferences: PreferenceService;

    @inject(ILogger) @named('vsx-registry:VSXExtensionsUpdateContribution')
    protected readonly logger: ILogger;

    protected timer: ReturnType<typeof setInterval> | undefined;
    protected preferenceListener: Disposable | undefined;

    onDidInitializeLayout(): void {
        this.start().catch(error => this.logger.error('Failed to schedule the extension update check:', error));
    }

    onStop(): void {
        if (this.timer !== undefined) {
            clearInterval(this.timer);
            this.timer = undefined;
        }
        this.preferenceListener?.dispose();
        this.preferenceListener = undefined;
    }

    protected async start(): Promise<void> {
        await Promise.all([this.preferences.ready, this.model.ready]);
        this.onStop();
        this.preferenceListener = this.preferences.onPreferenceChanged(change => {
            if (change.preferenceName === VSXExtensionsUpdateContribution.PREFERENCE) {
                this.tick();
            }
        });
        this.timer = setInterval(() => this.tick(), VSXExtensionsUpdateContribution.CHECK_INTERVAL);
        this.tick();
    }

    /** Runs a check if the preference is enabled at this moment. The outcome of a background check is not reported. */
    protected tick(): void {
        if (this.preferences.get<boolean>(VSXExtensionsUpdateContribution.PREFERENCE, true)) {
            this.updateService.checkForUpdates().catch(error => this.logger.error('The extension update check failed:', error));
        }
    }
}
