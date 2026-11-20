// *****************************************************************************
// Copyright (C) 2020 RedHat and others.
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

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// some code copied and modified from https://github.com/microsoft/vscode/blob/3aab025eaebde6c9544293b6c7554f3f583e15d0/src/vs/workbench/contrib/timeline/common/timeline.ts

import { Command, Disposable, Event } from '@theia/core/lib/common';
import { URI } from '@theia/core/shared/vscode-uri';
import { ThemeIcon } from '@theia/core/lib/common/theme';
import { MarkdownString } from '@theia/core/lib/common/markdown-rendering';
import { AccessibilityInformation } from '@theia/core/lib/common/accessibility';

export interface TimelineItem {
    source: string;
    /**
     * The URI of the file or folder whose timeline contains this item, `undefined` for items of the workspace timeline.
     */
    uri?: string;
    handle: string;
    timestamp: number;
    label: string;
    /**
     * The URI of the resource's content as of this item, e.g. a `git:` URI for a commit.
     */
    resourceUri?: string;
    /**
     * If set, the icon is derived from the file icon theme for the {@link resourceUri} as a file or folder.
     */
    resourceIconKind?: 'file' | 'folder';
    id?: string;
    icon?: string | { light: string; dark: string } | ThemeIcon
    description?: string;
    tooltip?: string | MarkdownString | undefined;
    command?: Command & { arguments?: unknown[] };
    contextValue?: string;
    accessibilityInformation?: AccessibilityInformation;
}

export interface TimelineChangeEvent {
    id: string;
    uri: URI | undefined;
    reset: boolean;
    /**
     * `true` if the workspace timeline of the provider changed.
     */
    workspace?: boolean;
}

export interface TimelineProvidersChangeEvent {
    readonly added?: string[];
    readonly removed?: string[];
}

/**
 * The reason a timeline is requested.
 */
export enum TimelineTriggerKind {
    /**
     * The user explicitly refreshed the timeline.
     */
    Invoke = 1,
    /**
     * The timeline was requested automatically.
     */
    Automatic = 2
}

export interface TimelineOptions {
    cursor?: string;
    limit?: number | { timestamp: number; id?: string };
    triggerKind?: TimelineTriggerKind;
}

export interface InternalTimelineOptions {
    cacheResults: boolean;
    resetCache: boolean;
}

export interface Timeline {
    source: string;

    paging?: {
        readonly cursor: string | undefined;
    }

    items: TimelineItem[];
}

export interface TimelineProviderDescriptor {
    id: string;
    label: string;
    scheme: string | string[];
}

export interface TimelineProvider extends TimelineProviderDescriptor, Disposable {
    onDidChange?: Event<TimelineChangeEvent>;
    provideTimeline(uri: URI, options: TimelineOptions, internalOptions?: InternalTimelineOptions): Promise<Timeline | undefined>;
}

export interface WorkspaceTimelineProviderDescriptor {
    id: string;
    label: string;
}

export interface WorkspaceTimelineProvider extends WorkspaceTimelineProviderDescriptor, Disposable {
    onDidChange?: Event<TimelineChangeEvent>;
    provideWorkspaceTimeline(options: TimelineOptions, internalOptions?: InternalTimelineOptions): Promise<Timeline | undefined>;
}

export interface TimelineSource {
    id: string;
    label: string;
}
