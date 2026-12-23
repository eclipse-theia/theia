// *****************************************************************************
// Copyright (C) 2022 TypeFox and others.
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

import { inject, injectable, named, postConstruct } from 'inversify';
import { escapeRegExpCharacters } from '../../common/strings.js';
import { Emitter, Event } from '../../common/event.js';
import { CorePreferences } from '../../common/core-preferences.js';
import { FrontendApplicationConfigProvider } from '../frontend-application-config-provider.js';
import { ContributionProvider } from '../../common/index.js';

export const WindowTitleContribution = Symbol('WindowTitleAddOnContribution');
export interface WindowTitleContribution {
    enhanceTitle(title: string, parts: Map<string, string | undefined>): string;
}

export const InitialWindowTitleParts = {
    activeEditorShort: undefined,
    activeEditorMedium: undefined,
    activeEditorLong: undefined,
    activeFolderShort: undefined,
    activeFolderMedium: undefined,
    activeFolderLong: undefined,
    folderName: undefined,
    folderPath: undefined,
    rootName: undefined,
    rootPath: undefined,
    // A getter, so that the configuration is read when the title is created rather than when this module is loaded.
    get appName(): string {
        return FrontendApplicationConfigProvider.get().applicationName;
    },
    remoteName: undefined,
    dirty: undefined,
    developmentHost: undefined
};

@injectable()
export class WindowTitleService {

    @inject(CorePreferences)
    protected readonly preferences: CorePreferences;

    @inject(ContributionProvider) @named(WindowTitleContribution)
    protected readonly titleContributions: ContributionProvider<WindowTitleContribution>;

    protected _title = '';
    protected titleTemplate?: string;

    protected onDidChangeTitleEmitter = new Emitter<string>();
    protected readonly onDidChangeTitleSuffixEmitter = new Emitter<string>();
    protected titleParts = new Map<string, string | undefined>(Object.entries(InitialWindowTitleParts));
    protected separator = ' - ';
    protected _titleSuffix = '';

    /**
     * The title parts that are specific to the active editor.
     * Any template segment that references at least one of these parts is dropped entirely
     * from the {@link titleSuffix}. This ensures that segments mixing editor and workspace
     * parts (e.g. `${activeEditorShort} (${rootName})`) do not produce partial results.
     */
    static readonly EDITOR_TITLE_PARTS = new Set([
        'activeEditorShort', 'activeEditorMedium', 'activeEditorLong',
        'activeFolderShort', 'activeFolderMedium', 'activeFolderLong',
        'dirty'
    ]);

    @postConstruct()
    protected init(): void {
        this.titleTemplate = this.preferences['window.title'];
        this.separator = this.preferences['window.titleSeparator'];
        this.updateTitle();
        this.preferences.onPreferenceChanged(e => {
            if (e.preferenceName === 'window.title') {
                this.titleTemplate = this.preferences['window.title'];
                this.updateTitle();
            } else if (e.preferenceName === 'window.titleSeparator') {
                this.separator = this.preferences['window.titleSeparator'];
                this.updateTitle();
            }
        });
    }

    get onDidChangeTitle(): Event<string> {
        return this.onDidChangeTitleEmitter.event;
    }

    /**
     * Fires when the {@link titleSuffix} changes, i.e. when the workspace/app-level parts
     * of the title are updated. This event does not fire for editor-specific changes.
     */
    get onDidChangeTitleSuffix(): Event<string> {
        return this.onDidChangeTitleSuffixEmitter.event;
    }

    get title(): string {
        return this._title;
    }

    /**
     * The workspace/app-level suffix of the window title, excluding editor-specific parts
     * such as the active editor name, folder, and dirty state.
     *
     * For the default template `${dirty} ${activeEditorShort}${separator}${rootName}${separator}${appName}`,
     * this returns e.g. `"my-project - Theia IDE"`.
     *
     * This is suitable for composing secondary window titles:
     * `"{widget label} \u2014 {titleSuffix}"`.
     */
    get titleSuffix(): string {
        return this._titleSuffix;
    }

    update(parts: Record<string, string | undefined>): void {
        for (const [key, value] of Object.entries(parts)) {
            this.titleParts.set(key, value);
        }
        this.updateTitle();
    }

    /**
     * Re-applies the current title to `document.title` and fires the suffix event
     * unconditionally. Use this after code that bypasses the title service to write
     * `document.title` directly (e.g. window blink animations) so that the main window
     * title and all secondary window titles are restored to their correct values.
     */
    refresh(): void {
        document.title = this._title || FrontendApplicationConfigProvider.get().applicationName;
        this.onDidChangeTitleSuffixEmitter.fire(this._titleSuffix);
    }

    protected updateTitle(): void {
        this._title = this.renderSegments();
        document.title = this._title || FrontendApplicationConfigProvider.get().applicationName;
        this.onDidChangeTitleEmitter.fire(this._title);

        const newSuffix = this.renderSegments(WindowTitleService.EDITOR_TITLE_PARTS);
        if (newSuffix !== this._titleSuffix) {
            this._titleSuffix = newSuffix;
            this.onDidChangeTitleSuffixEmitter.fire(this._titleSuffix);
        }
    }

    /**
     * Renders the title from the template and current parts.
     *
     * The template is split on `${separator}`. Each segment is resolved by substituting
     * its variable placeholders. Segments that become empty after substitution are dropped,
     * and the remaining segments are joined with the configured separator.
     *
     * @param excludeParts optional set of part keys whose segments are dropped entirely.
     *   Any segment that references at least one excluded part is omitted from the result
     *   (e.g. editor-specific parts for the title suffix).
     */
    protected renderSegments(excludeParts?: Set<string>): string {
        if (!this.titleTemplate) {
            return '';
        }
        const segments = this.titleTemplate.split('${separator}');
        const resolvedSegments = segments
            .filter(segment => !excludeParts || !this.segmentContainsParts(segment, excludeParts))
            .map(segment => this.resolveSegment(segment))
            .filter(segment => segment.trim().length > 0);
        let result = resolvedSegments.join(this.separator);
        const contributions = this.titleContributions.getContributions();
        for (const contribution of contributions) {
            result = contribution.enhanceTitle(result, this.titleParts);
        }
        const developmentHost = this.titleParts.get('developmentHost');
        if (developmentHost) {
            result = developmentHost + this.separator + result;
        }
        return result;
    }

    /**
     * Resolves a single segment of the title template by substituting variable placeholders.
     */
    protected resolveSegment(segment: string): string {
        let result = segment;
        for (const [key, value] of this.titleParts.entries()) {
            if (key !== 'developmentHost') {
                const label = `$\{${key}\}`;
                const regex = new RegExp(escapeRegExpCharacters(label), 'g');
                result = result.replace(regex, value ?? '');
            }
        }
        return result;
    }

    /**
     * @returns whether the given template segment references any of the given part keys.
     */
    protected segmentContainsParts(segment: string, parts: Set<string>): boolean {
        for (const key of parts) {
            if (segment.includes(`$\{${key}\}`)) {
                return true;
            }
        }
        return false;
    }

}
