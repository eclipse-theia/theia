// *****************************************************************************
// Copyright (C) 2026 STMicroelectronics and others.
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

import { inject, injectable, named } from 'inversify';
import { ContributionProvider } from '../common/contribution-provider.js';
import { DisposableCollection } from '../common/disposable.js';
import { isObject } from '../common/types.js';
import { FrontendApplication } from './frontend-application.js';
import { FrontendApplicationContribution } from './frontend-application-contribution.js';
import { FrontendApplicationStateService } from './frontend-application-state.js';
import { ApplicationShell, MAXIMIZED_CLASS } from './shell/application-shell.js';
import { BOTTOM_AREA_ID } from './shell/theia-dock-panel.js';
import { ThemeService } from './theming.js';

/**
 * What the generated `index.html` draws before the frontend bundle runs: the colours and sizes of the
 * workbench parts of the last session, so that the page looks like the workbench from the first paint
 * instead of a blank page with a spinner. Written at the end of a session, when the layout of the shell is
 * stored too, and when the theme changes; read by an inline script of the generated page, see `FrontendGenerator`.
 */
export interface StartupSkeletonRecord {
    version: 1;
    /** When the record was stored, in milliseconds since the epoch. */
    time: number;
    /** The background colours of the parts as painted, i.e. computed from their elements. */
    colors: {
        titleBar?: string;
        /** What the shell has between the top panel and the area below it, such as the toolbar of `@theia/toolbar`. */
        toolbar?: string;
        activityBar?: string;
        sideBar?: string;
        panel?: string;
        statusBar?: string;
    };
    /** Sizes in CSS pixels as measured; 0 or absent for a part that is hidden or collapsed. */
    layout: {
        /** The height of the top panel. */
        top?: number;
        /**
         * Where the area of the side bars, the main area and the bottom panel starts, from the top of the window.
         * That is below `top` where the shell has something between them, such as the toolbar of `@theia/toolbar`.
         */
        mainTop?: number;
        leftBar?: number;
        left?: number;
        rightBar?: number;
        right?: number;
        bottom?: number;
        statusBar?: number;
    };
}

export namespace StartupSkeleton {
    /**
     * The `localStorage` key of the {@link StartupSkeletonRecord} of the last session of any workspace.
     * The script of the generated page reads the same key and version, see `FrontendGenerator.compileIndexSkeletonScript`.
     */
    export const STORAGE_KEY = 'theia.startupSkeleton';
    export const VERSION = 1;
    /**
     * The key of the record of the workspace that the URL `hash` names, as the generated page reads it:
     * the layout is kept per workspace, so the record is too. Without a hash, the generic key.
     */
    export function storageKey(hash: string): string {
        return hash ? `${STORAGE_KEY}:${hash}` : STORAGE_KEY;
    }
}

export const StartupSkeletonStorageKeyProvider = Symbol('StartupSkeletonStorageKeyProvider');
/**
 * Gives the `localStorage` key of the {@link StartupSkeletonRecord} of this window: the key that the generated page
 * reads when this window loads next. That is the key of the URL the window was loaded with, unless the URL changes
 * within the session to name what the window shows from then on.
 */
export interface StartupSkeletonStorageKeyProvider {
    /** Asked for once the application is ready, and whenever the record is stored afterwards. */
    getStorageKey(): string;
}

/**
 * Takes the key from the URL when it is first asked for and keeps it: by the end of the session, the URL may
 * already name what the next load of the window shows instead.
 */
@injectable()
export class StartupSkeletonStorageKeyProviderImpl implements StartupSkeletonStorageKeyProvider {

    protected storageKey: string | undefined;

    getStorageKey(): string {
        return this.storageKey ??= this.getStorageKeyOfUrl();
    }

    /** The key that the generated page reads for the current URL. */
    protected getStorageKeyOfUrl(): string {
        return StartupSkeleton.storageKey(window.location.hash);
    }
}

export const TransientStatusBarStateContribution = Symbol('TransientStatusBarStateContribution');
/**
 * Implemented by what shows a state of its own that passes in the status bar, as a debug session or a lost
 * connection to the backend do by its colour. The next start of the window is not expected to be in that state,
 * so while any contribution has one, the status bar is not painted as that start will find it, and the
 * {@link StartupSkeletonRecord} keeps the colour of the status bar that it has.
 */
export interface TransientStatusBarStateContribution {
    /**
     * Whether this contribution has a passing state that the status bar shows right now. It answers for its own
     * state only, whatever the status bar looks like: another contribution may show a state as well.
     */
    hasTransientStatusBarState(): boolean;
}

/**
 * Keeps the {@link StartupSkeletonRecord} of this window up to date in `localStorage`.
 */
@injectable()
export class StartupSkeletonContribution implements FrontendApplicationContribution {

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(ThemeService)
    protected readonly themeService: ThemeService;

    @inject(FrontendApplicationStateService)
    protected readonly stateService: FrontendApplicationStateService;

    @inject(StartupSkeletonStorageKeyProvider)
    protected readonly storageKeyProvider: StartupSkeletonStorageKeyProvider;

    @inject(ContributionProvider) @named(TransientStatusBarStateContribution)
    protected readonly transientStatusBarStates: ContributionProvider<TransientStatusBarStateContribution>;

    protected readonly toDispose = new DisposableCollection();

    /** Whether the application is ready: nothing is stored before, as the layout is not restored yet. */
    protected ready = false;

    /** How many records of workspaces are kept: those stored most recently. */
    protected readonly maxWorkspaceRecords: number = 10;

    onStart(app: FrontendApplication): void {
        // The record is stored with the layout of the shell, at the end of the session: the skeleton only needs
        // to be right for the next start, which restores that layout. It is not stored when the application is
        // ready, as parts of the shell may still be hidden then, e.g. the status bar until the preferences are ready.
        this.stateService.reachedState('ready').then(() => {
            this.ready = true;
            // The key is that of the URL now, which may name another workspace by the end of the session.
            this.storageKeyProvider.getStorageKey();
            this.toDispose.push(this.themeService.onDidColorThemeChange(() => this.store()));
        });
    }

    onStop(): void {
        this.toDispose.dispose();
        this.store();
    }

    /**
     * Store the record for the current workspace and as the record of the last session of any workspace,
     * which a window without a workspace in its URL starts from.
     */
    protected store(): void {
        if (!this.ready) {
            return;
        }
        try {
            const key = this.storageKeyProvider.getStorageKey();
            const record = this.collect();
            if (record) {
                const previous = this.getStoredRecord(key);
                if (previous) {
                    // What is not measured this time keeps its last value: a colour such as the status bar in a
                    // passing state, or the height of the bottom panel while an area is maximized.
                    for (const part of Object.keys(previous.colors) as (keyof StartupSkeletonRecord['colors'])[]) {
                        record.colors[part] ??= previous.colors[part];
                    }
                    for (const part of Object.keys(previous.layout) as (keyof StartupSkeletonRecord['layout'])[]) {
                        record.layout[part] ??= previous.layout[part];
                    }
                }
                const json = JSON.stringify(record);
                window.localStorage.setItem(StartupSkeleton.STORAGE_KEY, json);
                if (key !== StartupSkeleton.STORAGE_KEY) {
                    window.localStorage.setItem(key, json);
                    this.removeOldWorkspaceRecords();
                }
            }
        } catch {
            // Storage unavailable or full: the next start shows the plain loading indicator.
        }
    }

    /**
     * The record stored under the given key, if there is one of this version. A value that cannot be read or
     * that is not a record counts as none, so that the next record replaces it.
     */
    protected getStoredRecord(key: string): StartupSkeletonRecord | undefined {
        try {
            const record: unknown = JSON.parse(window.localStorage.getItem(key) ?? 'null');
            if (isObject<StartupSkeletonRecord>(record) && record.version === StartupSkeleton.VERSION
                && isObject(record.colors) && !Array.isArray(record.colors)
                && isObject(record.layout) && !Array.isArray(record.layout)) {
                return record as StartupSkeletonRecord;
            }
        } catch {
            // Not a record.
        }
        return undefined;
    }

    /**
     * Remove the records of the workspaces other than the {@link maxWorkspaceRecords} stored most recently.
     */
    protected removeOldWorkspaceRecords(): void {
        const prefix = `${StartupSkeleton.STORAGE_KEY}:`;
        const records: { key: string, time: number }[] = [];
        for (let index = 0; index < window.localStorage.length; index++) {
            const key = window.localStorage.key(index);
            if (key?.startsWith(prefix)) {
                let time = 0;
                try {
                    time = JSON.parse(window.localStorage.getItem(key) ?? 'null')?.time ?? 0;
                } catch {
                    // Not a record: remove it first.
                }
                records.push({ key, time: typeof time === 'number' ? time : 0 });
            }
        }
        records.sort((a, b) => b.time - a.time)
            .slice(this.maxWorkspaceRecords)
            .forEach(({ key }) => window.localStorage.removeItem(key));
    }

    /**
     * Measure the workbench as it is on screen: the sizes of its parts, and their background colours as
     * painted, which may differ from the theme colours they are usually given, e.g. the status bar without
     * a workspace. Hidden or collapsed parts measure 0, and what is not measured is absent:
     * - the colour of the status bar while a {@link TransientStatusBarStateContribution} has a passing state
     *   that the status bar shows. The application is offline at the end of a session, for one, and the next
     *   start should assume that the connection succeeds.
     * - the height of the bottom panel while it shows and the main area or the panel is maximized: the
     *   maximized area moves to an overlay, where the panel fills the window, or leaves the panel alone in
     *   their split panel, which it then fills. The next start restores neither, so its skeleton would show a
     *   panel in place of the editor area.
     * - where the area below the top panel starts, and the colour of what the shell has between them, while
     *   an area is maximized: a shell may hide that then, as the one of `@theia/toolbar` hides the toolbar.
     */
    protected collect(): StartupSkeletonRecord | undefined {
        if (!this.shell.isAttached || !this.shell.isVisible) {
            return undefined;
        }
        const colorOf = (element: Element | undefined | null): string | undefined => {
            const value = element && window.getComputedStyle(element).backgroundColor;
            return value && value !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(value) ? value : undefined;
        };
        const color = (selector: string): string | undefined => colorOf(document.querySelector(selector));
        const size = (id: string, dimension: 'width' | 'height'): number => {
            const element = document.getElementById(id);
            return element ? Math.round(element.getBoundingClientRect()[dimension]) : 0;
        };
        const leftContent = size('theia-left-content-panel', 'width');
        const left = size('theia-left-side-panel', 'width');
        const rightContent = size('theia-right-content-panel', 'width');
        const right = size('theia-right-side-panel', 'width');
        const bottom = size(BOTTOM_AREA_ID, 'height');
        const mainTop = document.getElementById('theia-left-right-split-panel')?.getBoundingClientRect().top;
        const maximized = !!document.querySelector(`.${MAXIMIZED_CLASS}`);
        const transientStatusBarState = this.transientStatusBarStates.getContributions().some(contribution => contribution.hasTransientStatusBarState());
        return {
            version: StartupSkeleton.VERSION,
            time: Date.now(),
            colors: {
                titleBar: color('#theia-top-panel'),
                toolbar: maximized ? undefined : colorOf(this.getElementAboveMainArea()),
                activityBar: color('#theia-left-content-panel .theia-app-sidebar-container')
                    ?? color('#theia-right-content-panel .theia-app-sidebar-container'),
                sideBar: color('#theia-left-side-panel') ?? color('#theia-right-side-panel'),
                panel: color(`#${BOTTOM_AREA_ID}`),
                statusBar: transientStatusBarState ? undefined : color('#theia-statusBar')
            },
            layout: {
                top: size('theia-top-panel', 'height'),
                mainTop: maximized || mainTop === undefined ? undefined : Math.round(mainTop),
                leftBar: Math.max(0, leftContent - left),
                left,
                rightBar: Math.max(0, rightContent - right),
                right,
                bottom: maximized && bottom > 0 ? undefined : bottom,
                statusBar: size('theia-statusBar', 'height')
            }
        };
    }

    /**
     * What the shell shows between its top panel and the area of the side bars, the main area and the bottom
     * panel, if anything, such as the toolbar of `@theia/toolbar`: the part of the shell that is laid out there.
     */
    protected getElementAboveMainArea(): Element | undefined {
        const mainArea = document.getElementById('theia-left-right-split-panel');
        if (!mainArea?.parentElement) {
            return undefined;
        }
        const top = Math.round(document.getElementById('theia-top-panel')?.getBoundingClientRect().bottom ?? 0);
        const bottom = Math.round(mainArea.getBoundingClientRect().top);
        return Array.from(mainArea.parentElement.children).find(part => {
            const bounds = part.getBoundingClientRect();
            return bounds.height > 0 && Math.round(bounds.top) >= top && Math.round(bounds.bottom) <= bottom;
        });
    }
}
