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

import {
    ChatSessionActivity,
    ChatToolCallActivityContext,
    ChatToolCallActivityContribution,
    ChatToolCallActivityDescription
} from '@theia/ai-chat/lib/common/chat-session-activity';
import { extractJsonStringField } from '@theia/ai-chat/lib/common/toolcall-utils';
import { nls } from '@theia/core/lib/common/nls';
import { injectable } from '@theia/core/shared/inversify';
import { SUGGEST_TERMINAL_COMMAND_ID } from '../common/ai-terminal-functions.js';
import { CLOSE_BROWSER_FUNCTION_ID, IS_BROWSER_RUNNING_FUNCTION_ID, LAUNCH_BROWSER_FUNCTION_ID, QUERY_DOM_FUNCTION_ID } from '../common/app-tester-chat-functions.js';
import { LIST_CHAT_CONTEXT_FUNCTION_ID, RESOLVE_CHAT_CONTEXT_FUNCTION_ID, UPDATE_CONTEXT_FILES_FUNCTION_ID } from '../common/context-functions.js';
import {
    CLEAR_FILE_CHANGES_ID,
    GET_PROPOSED_CHANGES_ID,
    SUGGEST_FILE_CONTENT_ID,
    SUGGEST_FILE_REPLACEMENTS_ID,
    SUGGEST_FILE_REPLACEMENTS_SIMPLE_ID,
    WRITE_FILE_CONTENT_ID,
    WRITE_FILE_REPLACEMENTS_ID,
    WRITE_FILE_REPLACEMENTS_SIMPLE_ID
} from '../common/file-changeset-function-ids.js';
import {
    CREATE_TASK_CONTEXT_FUNCTION_ID,
    EDIT_TASK_CONTEXT_FUNCTION_ID,
    GET_TASK_CONTEXT_FUNCTION_ID,
    LIST_TASK_CONTEXTS_FUNCTION_ID,
    REWRITE_TASK_CONTEXT_FUNCTION_ID
} from '../common/task-context-function-ids.js';
import { TODO_WRITE_FUNCTION_ID } from '../common/todo-tool.js';
import { USER_INTERACTION_FUNCTION_ID, parseUserInteractionInput } from '../common/user-interaction-tool.js';
import {
    FILE_CONTENT_FUNCTION_ID,
    FIND_FILES_BY_PATTERN_FUNCTION_ID,
    GET_FILE_DIAGNOSTICS_ID,
    GET_SKILL_FILE_CONTENT_FUNCTION_ID,
    GET_WORKSPACE_DIRECTORY_STRUCTURE_FUNCTION_ID,
    GET_WORKSPACE_FILE_LIST_FUNCTION_ID,
    LIST_LAUNCH_CONFIGURATIONS_FUNCTION_ID,
    LIST_SKILLS_FUNCTION_ID,
    LIST_TASKS_FUNCTION_ID,
    RUN_LAUNCH_CONFIGURATION_FUNCTION_ID,
    RUN_TASK_FUNCTION_ID,
    SEARCH_IN_WORKSPACE_FUNCTION_ID,
    STOP_LAUNCH_CONFIGURATION_FUNCTION_ID
} from '../common/workspace-functions.js';
import { SimpleSuggestFileReplacements, SimpleWriteFileReplacements } from './file-changeset-functions.js';

const EDIT_FILE_TOOL_IDS = new Set([
    SUGGEST_FILE_CONTENT_ID,
    WRITE_FILE_CONTENT_ID,
    SUGGEST_FILE_REPLACEMENTS_ID,
    SUGGEST_FILE_REPLACEMENTS_SIMPLE_ID,
    WRITE_FILE_REPLACEMENTS_ID,
    WRITE_FILE_REPLACEMENTS_SIMPLE_ID,
    SimpleSuggestFileReplacements.ID,
    SimpleWriteFileReplacements.ID
]);

const { findFiles, listFiles, updatePlan, withArgument, withPathArgument } = ChatToolCallActivityDescription;

/**
 * Describes the calls of the tools of the AI IDE as activities, e.g. editing and reading files, searching the workspace,
 * running tasks, updating the plan and asking the user for a review.
 */
@injectable()
export class IdeToolCallActivityContribution implements ChatToolCallActivityContribution {

    describe(context: ChatToolCallActivityContext): ChatToolCallActivityDescription | undefined {
        const args = context.arguments;
        if (EDIT_FILE_TOOL_IDS.has(context.name)) {
            return withPathArgument('editFile', args, 'path', fileName => nls.localizeByDefault('Edit {0}', fileName),
                () => nls.localizeByDefault('Edit a file'));
        }
        switch (context.name) {
            case CLEAR_FILE_CHANGES_ID:
                return withPathArgument('editFile', args, 'path', fileName => nls.localize('theia/ai/ide/activity/clearChanges', 'Discard changes to {0}', fileName),
                    () => nls.localize('theia/ai/ide/activity/clearFileChanges', 'Discard file changes'));
            case FILE_CONTENT_FUNCTION_ID:
                return withPathArgument('readFile', args, 'file', fileName => nls.localizeByDefault('Read {0}', fileName),
                    () => nls.localizeByDefault('Read a file'));
            case GET_PROPOSED_CHANGES_ID:
                return withPathArgument('readFile', args, 'path', fileName => nls.localizeByDefault('Read {0}', fileName),
                    () => nls.localizeByDefault('Read a file'));
            case GET_FILE_DIAGNOSTICS_ID:
                return withPathArgument('readFile', args, 'file', fileName => nls.localize('theia/ai/ide/activity/checkProblems', 'Check problems in {0}', fileName),
                    () => nls.localize('theia/ai/ide/activity/checkProblemsOfFile', 'Check problems of a file'));
            case SEARCH_IN_WORKSPACE_FUNCTION_ID:
                return withArgument('search', args, 'query', query => nls.localizeByDefault('Search for {0}', query),
                    () => nls.localize('theia/ai/ide/activity/searchWorkspace', 'Search the workspace'));
            case FIND_FILES_BY_PATTERN_FUNCTION_ID:
                return findFiles(extractJsonStringField(args, 'pattern'));
            case GET_WORKSPACE_FILE_LIST_FUNCTION_ID:
                return listFiles(extractJsonStringField(args, 'path'));
            case GET_WORKSPACE_DIRECTORY_STRUCTURE_FUNCTION_ID:
                return { kind: 'search', label: nls.localize('theia/ai/ide/activity/readDirectoryStructure', 'Read the directory structure') };
            case LIST_TASKS_FUNCTION_ID:
                return { kind: 'task', label: nls.localizeByDefault('List tasks') };
            case RUN_TASK_FUNCTION_ID:
                return withArgument('task', args, 'taskName', task => nls.localize('theia/ai/ide/activity/runTaskNamed', 'Run task {0}', task),
                    () => nls.localize('theia/ai/ide/activity/runTask', 'Run a task'));
            case LIST_LAUNCH_CONFIGURATIONS_FUNCTION_ID:
                return { kind: 'task', label: nls.localize('theia/ai/ide/activity/listLaunchConfigurations', 'List launch configurations') };
            case RUN_LAUNCH_CONFIGURATION_FUNCTION_ID:
                return withArgument('task', args, 'configurationName', name => nls.localize('theia/ai/ide/activity/launchNamed', 'Launch {0}', name),
                    () => nls.localize('theia/ai/ide/activity/launch', 'Start a launch configuration'));
            case STOP_LAUNCH_CONFIGURATION_FUNCTION_ID:
                return withArgument('task', args, 'configurationName', name => nls.localizeByDefault('Stop {0}', name),
                    () => nls.localize('theia/ai/ide/activity/stopLaunch', 'Stop launch configurations'));
            case SUGGEST_TERMINAL_COMMAND_ID:
                return withArgument('shell', args, 'command', command => nls.localize('theia/ai/ide/activity/suggestCommand', 'Suggest {0}', command),
                    () => nls.localize('theia/ai/ide/activity/suggestTerminalCommand', 'Suggest a terminal command'));
            case TODO_WRITE_FUNCTION_ID:
                return updatePlan();
            case USER_INTERACTION_FUNCTION_ID:
                return this.describeUserInteraction(args);
            case UPDATE_CONTEXT_FILES_FUNCTION_ID:
                return { kind: 'context', label: nls.localize('theia/ai/ide/activity/addFilesToContext', 'Add files to the context') };
            case RESOLVE_CHAT_CONTEXT_FUNCTION_ID:
                return { kind: 'context', label: nls.localize('theia/ai/ide/activity/readContext', 'Read the context') };
            case LIST_CHAT_CONTEXT_FUNCTION_ID:
                return { kind: 'context', label: nls.localize('theia/ai/ide/activity/listContext', 'List the context') };
            case CREATE_TASK_CONTEXT_FUNCTION_ID:
                return { kind: 'context', label: nls.localize('theia/ai/ide/activity/createTaskContext', 'Create a task context') };
            case GET_TASK_CONTEXT_FUNCTION_ID:
                return { kind: 'context', label: nls.localize('theia/ai/ide/activity/readTaskContext', 'Read the task context') };
            case EDIT_TASK_CONTEXT_FUNCTION_ID:
            case REWRITE_TASK_CONTEXT_FUNCTION_ID:
                return { kind: 'context', label: nls.localize('theia/ai/ide/activity/updateTaskContext', 'Update the task context') };
            case LIST_TASK_CONTEXTS_FUNCTION_ID:
                return { kind: 'context', label: nls.localize('theia/ai/ide/activity/listTaskContexts', 'List task contexts') };
            case LIST_SKILLS_FUNCTION_ID:
                return { kind: 'context', label: nls.localize('theia/ai/ide/activity/listSkills', 'List skills') };
            case GET_SKILL_FILE_CONTENT_FUNCTION_ID:
                return withArgument('context', args, 'skillName', skill => nls.localizeByDefault('Read skill {0}', skill),
                    () => nls.localize('theia/ai/ide/activity/readASkill', 'Read a skill'));
            case LAUNCH_BROWSER_FUNCTION_ID:
                return { kind: 'browser', label: nls.localize('theia/ai/ide/activity/launchBrowser', 'Launch the browser') };
            case CLOSE_BROWSER_FUNCTION_ID:
                return { kind: 'browser', label: nls.localize('theia/ai/ide/activity/closeBrowser', 'Close the browser') };
            case IS_BROWSER_RUNNING_FUNCTION_ID:
                return { kind: 'browser', label: nls.localize('theia/ai/ide/activity/checkBrowser', 'Check whether the browser is running') };
            case QUERY_DOM_FUNCTION_ID:
                return withArgument('browser', args, 'selector', selector => nls.localize('theia/ai/ide/activity/queryDomOf', 'Query the DOM of {0}', selector),
                    () => nls.localize('theia/ai/ide/activity/queryDom', 'Query the DOM'));
        }
        return undefined;
    }

    /**
     * Describes a user interaction as a generic tool while its arguments stream in. Once it waits for the user, the session
     * activity service reports it as a review with this label.
     */
    protected describeUserInteraction(args: string): ChatToolCallActivityDescription {
        const { title } = parseUserInteractionInput(args);
        return title
            ? { kind: 'tool', label: ChatSessionActivity.shorten(nls.localize('theia/ai/ide/activity/reviewNamed', 'Review: {0}', title)), detail: title }
            : { kind: 'tool', label: nls.localize('theia/ai/ide/activity/review', 'Review the proposed steps') };
    }
}
