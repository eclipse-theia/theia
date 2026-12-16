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

import { ToolRequest } from '@theia/ai-core';
import { Event } from '@theia/core';
import { nls } from '@theia/core/lib/common/nls';
import { Path } from '@theia/core/lib/common/path';
import { extractJsonStringField, getToolArgumentsLabel, mayBeCompleteJson } from './toolcall-utils.js';

/**
 * What kind of work a tool call does, e.g. running a shell command. Chooses the icon of a running tool call.
 */
export type ChatToolCallActivityKind =
    /** A tool without a more specific kind is running. */
    | 'tool'
    /** A shell command is running. */
    | 'shell'
    /** A file is being edited or written. */
    | 'editFile'
    /** A file is being read. */
    | 'readFile'
    /** The workspace is being searched or listed. */
    | 'search'
    /** The web is being searched or a web page is being fetched. */
    | 'web'
    /** Work is delegated to another agent. */
    | 'delegate'
    /** A tool of an MCP server is running. */
    | 'mcp'
    /** The plan (todo list) is being updated. */
    | 'plan'
    /** A task or a launch configuration is running. */
    | 'task'
    /** A browser is being automated. */
    | 'browser'
    /** The chat or task context is being read or updated. */
    | 'context';

/**
 * What a session with a request in progress is doing, e.g. running a shell command or waiting for an approval.
 */
export type ChatSessionActivityKind =
    /** The agent works without a more specific activity, e.g. it waits for the language model. */
    | 'working'
    /** The language model is reasoning. */
    | 'thinking'
    /** The language model is writing the answer. */
    | 'writing'
    /** The conversation is being compacted. */
    | 'compacting'
    /** A tool call is running. */
    | ChatToolCallActivityKind
    /** A tool call waits for the user's approval. */
    | 'approval'
    /** A question waits for the user's answer. */
    | 'question'
    /** A tool waits for the user's input in its own UI, e.g. an interactive review. */
    | 'review';

export namespace ChatSessionActivityKind {
    /**
     * Whether the activity kind means that the session waits for the user, rather than the agent working.
     */
    export function isWaitingForUser(kind: ChatSessionActivityKind): boolean {
        return kind === 'approval' || kind === 'question' || kind === 'review';
    }
}

/**
 * The current activity of a chat session with a request in progress.
 */
export interface ChatSessionActivity {
    /** What kind of activity this is, e.g. for choosing an icon. */
    readonly kind: ChatSessionActivityKind;
    /** A short, localized, single-line description, e.g. `Edit parser.ts` or `Thinking`. */
    readonly label: string;
    /** The full text behind the label, e.g. the complete command or path, for a tooltip. */
    readonly detail?: string;
    /** The icon of a running tool call, if its description has one. Otherwise, the icon is chosen by the `kind`. */
    readonly iconClass?: string;
    /** When the activity was first seen, in milliseconds since the epoch. Kept while the activity continues. */
    readonly since: number;
    /** The id of the tool call this activity is about, if any. */
    readonly toolCallId?: string;
}

export namespace ChatSessionActivity {
    /**
     * Shortens a text to its first non-empty line, truncated to 80 characters, for use as a label.
     */
    export function shorten(text: string): string {
        const firstLine = text.split(/\r?\n/).map(line => line.trim()).find(line => line.length > 0) ?? '';
        return firstLine.length > 80 ? firstLine.substring(0, 79) + '…' : firstLine;
    }

    /**
     * Returns the last segment of a file path as given in tool arguments, e.g. `parser.ts` for `src/parser.ts`.
     */
    export function fileName(path: string): string {
        const base = new Path(path.trim()).base;
        return base || path.trim();
    }
}

/**
 * Fired when the activity of a session changes.
 */
export interface ChatSessionActivityChangeEvent {
    readonly sessionId: string;
    /** The new activity, `undefined` if no request of the session is in progress anymore. */
    readonly activity: ChatSessionActivity | undefined;
}

/**
 * A tool call to describe as an activity.
 */
export interface ChatToolCallActivityContext {
    /** The name of the tool, as used by the agent. For tools of the {@link ToolRequest} registry, this is the tool id. */
    readonly name: string;
    /** The raw arguments of the call. They may still be streaming, i.e. be incomplete JSON. */
    readonly arguments: string;
    /** The registered tool, if `name` is the id of a tool in the `ToolInvocationRegistry`. */
    readonly toolRequest?: ToolRequest;
    /** Whether the tool is executed by the language model provider rather than by Theia (a server tool). */
    readonly serverTool: boolean;
    /**
     * The id of the agent that handles the request the tool call belongs to, e.g. to describe tools with generic names
     * only for the agent that provides them.
     */
    readonly agentId?: string;
}

/**
 * The description of a tool call as an activity.
 */
export interface ChatToolCallActivityDescription {
    /** The kind of work the call does. */
    readonly kind: ChatToolCallActivityKind;
    /**
     * A short, localized, single-line description of what the call does, in the imperative, e.g. `Edit parser.ts`.
     * It is shown while the tool runs and prefixed when the call waits for an approval, e.g. `Approve: Edit parser.ts`.
     * Use {@link ChatSessionActivity.shorten} for texts that may be long or span several lines.
     */
    readonly label: string;
    /** The full text behind the label, e.g. the complete command or path. */
    readonly detail?: string;
    /**
     * The icon to show while the call runs, e.g. `codicon codicon-database`, instead of the icon of its `kind`. A call that
     * waits for the user shows the icon of the waiting state.
     */
    readonly iconClass?: string;
    /**
     * `true` if the call stays unfinished in the background while the agent goes on with other work, e.g. a plan that is
     * only completed when the turn ends. Such a call is never reported as the current activity.
     */
    readonly background?: boolean;
    /**
     * `true` if the call does no work of its own but asks the user, e.g. whether to continue a tool that keeps failing.
     * While the session waits for the user, the call is reported as an approval with its label as is, without the
     * `Approve:` prefix. Otherwise, it is never reported as the current activity, as it only remains to be completed.
     */
    readonly waitsForUser?: boolean;
}

export namespace ChatToolCallActivityDescription {
    /**
     * Describes a tool call by one of its string arguments, e.g. the query of a search. The label shows the first line of
     * the argument, the detail all of it. Works with arguments that are still streaming.
     *
     * @param labelWith creates the label from the value of the argument, e.g. `Search for {0}`
     * @param labelWithout creates the label while the argument is missing, e.g. `Search the workspace`
     */
    export function withArgument(
        kind: ChatToolCallActivityKind, args: string, field: string, labelWith: (value: string) => string, labelWithout: () => string
    ): ChatToolCallActivityDescription {
        return withValue(kind, extractJsonStringField(args, field), labelWith, labelWithout);
    }

    function withValue(
        kind: ChatToolCallActivityKind, value: string | undefined, labelWith: (value: string) => string, labelWithout: () => string
    ): ChatToolCallActivityDescription {
        const trimmed = value?.trim();
        if (!trimmed) {
            return { kind, label: labelWithout() };
        }
        return { kind, label: ChatSessionActivity.shorten(labelWith(trimmed)), detail: trimmed };
    }

    /**
     * Describes a tool call by the file it works on. The label shows the file name, the detail the full path. Works with
     * arguments that are still streaming.
     *
     * @param labelWith creates the label from the file name, e.g. `Edit {0}`
     * @param labelWithout creates the label while the path is missing, e.g. `Edit a file`
     */
    export function withPathArgument(
        kind: ChatToolCallActivityKind, args: string, field: string, labelWith: (fileName: string) => string, labelWithout: () => string
    ): ChatToolCallActivityDescription {
        return withArgument(kind, args, field, path => labelWith(ChatSessionActivity.fileName(path)), labelWithout);
    }

    /**
     * Describes a tool call by the tool name and its arguments, e.g. `getWorkspaceFileList(src)`. The arguments are
     * labeled by the tool's `getArgumentsShortLabel` if it has one, and condensed otherwise.
     */
    export function withNameAndArguments(kind: ChatToolCallActivityKind, context: ChatToolCallActivityContext): ChatToolCallActivityDescription {
        const name = context.toolRequest?.name || context.name;
        const args = getToolArgumentsLabel(context.arguments, context.toolRequest);
        const text = args ? `${name}(${args})` : name;
        return { kind, label: ChatSessionActivity.shorten(text), detail: text };
    }

    /**
     * Describes a call of a shell tool. The label shows the description the model wrote for the call, falling back to
     * the first line of the command, and the detail shows the complete command. Works with arguments that are still
     * streaming: while the description may still follow the command, the label stays generic, so that it does not switch
     * from the command to the description once that arrives.
     *
     * @param commandField the argument with the command, e.g. `command`
     * @param descriptionField the argument with the description, if the tool has one
     */
    export function shellCommand(args: string, commandField: string, descriptionField?: string): ChatToolCallActivityDescription {
        const command = extractJsonStringField(args, commandField)?.trim();
        const description = descriptionField ? extractJsonStringField(args, descriptionField)?.trim() : undefined;
        const text = description || (descriptionField && !mayBeCompleteJson(args) ? undefined : command);
        return {
            kind: 'shell',
            label: text ? ChatSessionActivity.shorten(text) : nls.localize('theia/ai/chat/activity/runCommand', 'Run a shell command'),
            detail: command || undefined
        };
    }

    // The following describe kinds of calls that tools of different packages share, so that they are labeled alike. They
    // take the value of the argument rather than the arguments, as tools name and structure their arguments differently.
    // Values read from arguments that are still streaming, e.g. with `extractJsonStringField`, work as well.

    /** Describes a web search by its query, e.g. `Search the web: esbuild alias`. */
    export function webSearch(query: string | undefined): ChatToolCallActivityDescription {
        return withValue('web', query, value => nls.localize('theia/ai/chat/activity/searchWebFor', 'Search the web: {0}', value),
            () => nls.localize('theia/ai/chat/activity/searchWeb', 'Search the web'));
    }

    /** Describes fetching a web page by its URL, e.g. `Fetch https://theia-ide.org`. */
    export function webFetch(url: string | undefined): ChatToolCallActivityDescription {
        return withValue('web', url, value => nls.localize('theia/ai/chat/activity/fetch', 'Fetch {0}', value),
            () => nls.localize('theia/ai/chat/activity/fetchWebPage', 'Fetch a web page'));
    }

    /** Describes finding files by a glob pattern, e.g. `Find files *.spec.ts`. */
    export function findFiles(pattern: string | undefined): ChatToolCallActivityDescription {
        return withValue('search', pattern, value => nls.localize('theia/ai/chat/activity/findFiles', 'Find files {0}', value),
            () => nls.localizeByDefault('Find files by pattern'));
    }

    /** Describes listing the files of a directory, e.g. `List files in src`. */
    export function listFiles(path: string | undefined): ChatToolCallActivityDescription {
        return withValue('search', path, value => nls.localize('theia/ai/chat/activity/listFilesIn', 'List files in {0}', value),
            () => nls.localize('theia/ai/chat/activity/listFiles', 'List files'));
    }

    /** Describes an update of the plan (todo list). */
    export function updatePlan(): ChatToolCallActivityDescription {
        return { kind: 'plan', label: nls.localize('theia/ai/chat/activity/updatePlan', 'Update the plan') };
    }
}

export const ChatToolCallActivityContribution = Symbol('ChatToolCallActivityContribution');
/**
 * Describes tool calls as session activities, e.g. a call of a shell tool as `Run npm test`.
 *
 * Each package that provides tools or agents with their own tools contributes a description for them. The contributions
 * are asked by descending {@link priority}, and the first one that knows the tool describes it. Tool calls that no
 * contribution describes get a generic description based on the tool name and arguments.
 *
 * The `DefaultChatToolCallActivityContribution` describes the tools that the AI chat itself knows, e.g. the tools of MCP
 * servers, with a priority of `-10`, so that contributions of the default priority can describe them differently, e.g. the
 * tools of a particular MCP server.
 *
 * To change the description of a tool of another contribution, contribute a description for it with a higher priority,
 * or rebind the implementation of the other contribution.
 *
 * ```ts
 * bind(MyToolCallActivityContribution).toSelf().inSingletonScope();
 * bind(ChatToolCallActivityContribution).toService(MyToolCallActivityContribution);
 * ```
 */
export interface ChatToolCallActivityContribution {
    /**
     * Contributions with a higher priority are asked first. Contributions with the same priority are asked in the order
     * in which they are bound. Use a priority above `0` only to change the description of tools of another contribution.
     * Default: `0`.
     */
    readonly priority?: number;
    /**
     * Describes the tool call, or returns `undefined` if this contribution does not know the tool.
     *
     * Called often while the arguments stream in, so it must be cheap: avoid parsing large arguments that are still
     * incomplete, e.g. use `extractJsonStringField` from `@theia/ai-chat/lib/common/toolcall-utils`.
     */
    describe(context: ChatToolCallActivityContext): ChatToolCallActivityDescription | undefined;
}

export const ChatSessionActivityService = Symbol('ChatSessionActivityService');
/**
 * Derives what a chat session is currently doing from the session's last request, e.g. to show it in a session list.
 *
 * Only sessions that are loaded in the `ChatService` and have a request in progress have an activity.
 */
export interface ChatSessionActivityService {
    /**
     * Fires when the activity of a session changes. Changes while the agent works are throttled, so that short tool calls
     * don't flicker. The start and end of a request and the changes between working and waiting for the user, e.g. a new
     * approval, are reported right away.
     */
    readonly onDidChangeActivity: Event<ChatSessionActivityChangeEvent>;
    /**
     * The current activity of the session with the given id, or `undefined` if the session is not loaded or no request
     * of it is in progress.
     */
    getActivity(sessionId: string): ChatSessionActivity | undefined;
}
