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
import { ToolInvocationRegistry } from '@theia/ai-core/lib/common/tool-invocation-registry';
import { bindContributionProvider, Emitter, ILogger } from '@theia/core';
import { Container } from '@theia/core/shared/inversify';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { ChatAgentService } from './chat-agent-service.js';
import {
    CodeChatResponseContentImpl,
    MarkdownChatResponseContentImpl,
    MutableChatModel,
    MutableChatRequestModel,
    QuestionResponseContentImpl,
    ServerToolCallChatResponseContentImpl,
    TextChatResponseContentImpl,
    ThinkingChatResponseContentImpl,
    ToolCallChatResponseContentImpl
} from './chat-model.js';
import { ChatService, ChatSession, SessionCreatedEvent, SessionDeletedEvent } from './chat-service.js';
import {
    ChatSessionActivity, ChatSessionActivityChangeEvent, ChatToolCallActivityContribution, ChatToolCallActivityDescription
} from './chat-session-activity.js';
import { ChatSessionActivityServiceImpl } from './chat-session-activity-service-impl.js';
import { DefaultChatToolCallActivityContribution } from './default-chat-tool-call-activity-contribution.js';
import { ParsedChatRequest, ParsedChatRequestTextPart } from './parsed-chat-request.js';

describe('ChatSessionActivityServiceImpl', () => {

    let clock: sinon.SinonFakeTimers;
    let sessions: ChatSession[];
    let sessionEvents: Emitter<SessionCreatedEvent | SessionDeletedEvent>;
    let tools: Map<string, ToolRequest>;
    let contributions: ChatToolCallActivityContribution[];
    let service: ChatSessionActivityServiceImpl;
    let events: ChatSessionActivityChangeEvent[];

    function parsedRequest(text: string = 'hello'): ParsedChatRequest {
        return {
            request: { text },
            parts: [new ParsedChatRequestTextPart({ start: 0, endExclusive: text.length }, text)],
            toolRequests: new Map(),
            variables: []
        };
    }

    function createSession(): { session: ChatSession, model: MutableChatModel } {
        const model = new MutableChatModel();
        const session = { id: model.id, model, isActive: false } as ChatSession;
        sessions.push(session);
        return { session, model };
    }

    /** Creates a session with a request in progress, after the service started following it. */
    function startRequest(): { session: ChatSession, model: MutableChatModel, request: MutableChatRequestModel } {
        const { session, model } = createSession();
        sessionEvents.fire({ type: 'created', sessionId: session.id });
        const request = model.addRequest(parsedRequest());
        return { session, model, request };
    }

    function activityOf(session: ChatSession): ChatSessionActivity | undefined {
        return service.getActivity(session.id);
    }

    /** Lets the throttled update run. */
    function flush(): void {
        clock.tick(1000);
    }

    function createService(boundContributions: ChatToolCallActivityContribution[]): ChatSessionActivityServiceImpl {
        const container = new Container();
        container.bind(ChatService).toConstantValue({
            onSessionEvent: sessionEvents.event,
            getSessions: () => sessions,
            getSession: (id: string) => sessions.find(session => session.id === id)
        } as unknown as ChatService);
        container.bind(ToolInvocationRegistry).toConstantValue({
            getFunction: (id: string) => tools.get(id)
        } as unknown as ToolInvocationRegistry);
        container.bind(ILogger).toConstantValue({ debug: () => { } } as unknown as ILogger);
        container.bind(ChatAgentService).toConstantValue({ getAgent: () => undefined } as unknown as ChatAgentService);
        container.bind(DefaultChatToolCallActivityContribution).toSelf().inSingletonScope();
        bindContributionProvider(container, ChatToolCallActivityContribution);
        // bound first, so that its lower priority rather than the binding order makes it come after the other contributions
        container.bind(ChatToolCallActivityContribution).toService(DefaultChatToolCallActivityContribution);
        boundContributions.forEach(contribution => container.bind(ChatToolCallActivityContribution).toConstantValue(contribution));
        container.bind(ChatSessionActivityServiceImpl).toSelf().inSingletonScope();
        return container.get(ChatSessionActivityServiceImpl);
    }

    beforeEach(() => {
        clock = sinon.useFakeTimers({ now: 1_000_000 });
        sessions = [];
        sessionEvents = new Emitter();
        tools = new Map();
        contributions = [];
        events = [];
        // the contributions of a test are only known once it runs
        service = createService([{ describe: context => contributions.map(contribution => contribution.describe(context)).find(Boolean) }]);
        service.onDidChangeActivity(event => events.push(event));
    });

    afterEach(() => {
        service.dispose();
        sessionEvents.dispose();
        clock.restore();
    });

    it('has no activity for idle and unknown sessions', () => {
        const { session } = createSession();
        sessionEvents.fire({ type: 'created', sessionId: session.id });
        expect(activityOf(session)).to.be.undefined;
        expect(service.getActivity('unknown')).to.be.undefined;
    });

    it('reports working as soon as a request starts and nothing when it completes', () => {
        const { session, request } = startRequest();
        expect(activityOf(session)).to.include({ kind: 'working', label: 'Working', since: 1_000_000 });

        request.response.complete();
        expect(activityOf(session)).to.be.undefined;
        expect(events.map(event => event.activity?.kind)).to.deep.equal(['working', undefined]);
    });

    it('follows sessions that existed before the service was created', () => {
        const { session, model } = createSession();
        model.addRequest(parsedRequest());
        const laterService = createService([]);
        expect(laterService.getActivity(session.id)?.kind).to.equal('working');
        laterService.dispose();
    });

    it('reports thinking and writing by the last part of the response, throttled', () => {
        const { session, request } = startRequest();
        events.length = 0;

        request.response.response.addContent(new ThinkingChatResponseContentImpl('Let me think', ''));
        expect(activityOf(session)?.kind, 'throttled').to.equal('working');
        flush();
        expect(activityOf(session)).to.include({ kind: 'thinking', label: 'Thinking' });

        request.response.response.addContent(new TextChatResponseContentImpl('The answer'));
        request.response.response.addContent(new TextChatResponseContentImpl(' continues'));
        flush();
        expect(activityOf(session)).to.include({ kind: 'writing', label: 'Writing response' });
        expect(events.map(event => event.activity?.kind)).to.deep.equal(['thinking', 'writing']);
    });

    it('keeps writing while a code block of the response streams in', () => {
        const { session, request } = startRequest();
        request.response.response.addContent(new MarkdownChatResponseContentImpl('Run this:'));
        flush();
        const since = activityOf(session)?.since;

        request.response.response.addContent(new CodeChatResponseContentImpl('npm test', 'sh'));
        flush();
        expect(activityOf(session)).to.include({ kind: 'writing', label: 'Writing response', since });
    });

    it('reports an in-progress progress message as the working label', () => {
        const { session, request } = startRequest();
        request.response.addProgressMessage({ content: 'Determining the most appropriate agent' });
        flush();
        expect(activityOf(session)).to.include({ kind: 'working', label: 'Determining the most appropriate agent' });
    });

    it('reports compacting for a compaction request', () => {
        const { session, request } = startRequest();
        request.markAsCompactionRequest();
        request.response.response.addContent(new TextChatResponseContentImpl('Summary'));
        flush();
        expect(activityOf(session)).to.include({ kind: 'compacting', label: 'Compacting conversation' });
    });

    describe('tool calls', () => {

        it('describes an unknown tool by its name and condensed arguments', () => {
            const { session, request } = startRequest();
            request.response.response.addContent(new ToolCallChatResponseContentImpl('call-1', 'getWorkspaceFileList', '{"path": "src"}'));
            flush();
            expect(activityOf(session)).to.include({ kind: 'tool', label: 'getWorkspaceFileList(src)', toolCallId: 'call-1' });
        });

        it('uses the short label of a registered tool', () => {
            tools.set('readFile', {
                id: 'readFile', name: 'readFile', parameters: { properties: {} }, handler: async () => '',
                getArgumentsShortLabel: () => ({ label: 'package.json', hasMore: true })
            });
            const { session, request } = startRequest();
            request.response.response.addContent(new ToolCallChatResponseContentImpl('call-1', 'readFile', '{"file": "package.json", "offset": 3}'));
            flush();
            expect(activityOf(session)?.label).to.equal('readFile(package.json …)');
        });

        it('uses the contribution that knows the tool and falls back for tools no contribution knows', () => {
            const shell: ChatToolCallActivityContribution = {
                describe: context => context.name === 'shell' ? { kind: 'shell', label: 'Run' } : undefined
            };
            const contributingService = createService([shell]);
            const { session, request } = startRequest();
            request.response.response.addContent(new ToolCallChatResponseContentImpl('call-1', 'shell', '{}'));
            flush();
            expect(contributingService.getActivity(session.id)?.label).to.equal('Run');

            request.response.response.addContent(new ToolCallChatResponseContentImpl('call-2', 'other', '{}'));
            flush();
            expect(contributingService.getActivity(session.id)).to.include({ kind: 'tool', label: 'other', detail: 'other' });
            contributingService.dispose();
        });

        it('asks the contributions by descending priority, and in the order they are bound for the same priority', () => {
            const first: ChatToolCallActivityContribution = { describe: () => ({ kind: 'tool', label: 'first' }) };
            const second: ChatToolCallActivityContribution = { priority: 0, describe: () => ({ kind: 'tool', label: 'second' }) };
            const override: ChatToolCallActivityContribution = {
                priority: 10, describe: context => context.name === 'build' ? { kind: 'task', label: 'override' } : undefined
            };
            const prioritizedService = createService([first, second, override]);
            const { session, request } = startRequest();
            request.response.response.addContent(new ToolCallChatResponseContentImpl('call-1', 'test', '{}'));
            flush();
            expect(prioritizedService.getActivity(session.id)?.label).to.equal('first');

            request.response.response.addContent(new ToolCallChatResponseContentImpl('call-2', 'build', '{}'));
            flush();
            expect(prioritizedService.getActivity(session.id)).to.include({ kind: 'task', label: 'override' });
            prioritizedService.dispose();
        });

        it('asks the default contribution after the others, so that they can describe its tools differently', () => {
            tools.set('mcp_github_create_issue', {
                id: 'mcp_github_create_issue', name: 'mcp_github_create_issue', providerName: 'mcp_github', parameters: { properties: {} }, handler: async () => ''
            });
            const { session, request } = startRequest();
            request.response.response.addContent(new ToolCallChatResponseContentImpl('call-1', 'mcp_github_create_issue', '{}'));
            flush();
            expect(activityOf(session)).to.include({ kind: 'mcp', label: 'github: create_issue' });

            contributions.push({ describe: context => context.name === 'mcp_github_create_issue' ? { kind: 'mcp', label: 'Create an issue' } : undefined });
            request.response.response.addContent(new ToolCallChatResponseContentImpl('call-2', 'mcp_github_create_issue', '{}'));
            flush();
            expect(activityOf(session)).to.include({ kind: 'mcp', label: 'Create an issue', toolCallId: 'call-2' });
        });

        it('passes the agent that handles the request to the contributions', () => {
            const agentIds: (string | undefined)[] = [];
            contributions.push({ describe: context => { agentIds.push(context.agentId); return undefined; } });
            const { model } = createSession();
            sessionEvents.fire({ type: 'created', sessionId: model.id });
            const request = model.addRequest(parsedRequest(), 'Orchestrator');
            request.response.overrideAgentId('Coder');
            request.response.response.addContent(new ToolCallChatResponseContentImpl('call-1', 'tool', '{}'));
            flush();
            expect(agentIds).to.include('Coder').and.not.include('Orchestrator');
        });

        it('uses the icon of the description for a running tool call, but not for its approval', () => {
            contributions.push({ describe: () => ({ kind: 'mcp', label: 'Query', iconClass: 'codicon codicon-database' }) });
            const { session, request } = startRequest();
            const toolCall = new ToolCallChatResponseContentImpl('call-1', 'query', '{}');
            request.response.response.addContent(toolCall);
            flush();
            expect(activityOf(session)).to.include({ kind: 'mcp', iconClass: 'codicon codicon-database' });

            toolCall.requestUserConfirmation();
            request.response.fireInteractionNeeded(toolCall);
            request.response.waitForInput();
            expect(activityOf(session)).to.include({ kind: 'approval' });
            expect(activityOf(session)?.iconClass).to.be.undefined;
        });

        it('keeps the start time of a tool call while its arguments stream in', () => {
            contributions.push({ describe: context => ({ kind: 'editFile', label: `Edit ${context.arguments.length}` }) });
            const { session, request } = startRequest();
            request.response.response.addContent(new ToolCallChatResponseContentImpl('call-1', 'write', '{"pa'));
            flush();
            const since = activityOf(session)!.since;
            expect(activityOf(session)).to.include({ label: 'Edit 4' });
            expect(since, 'a new activity').to.be.greaterThan(1_000_000);

            request.response.response.addContent(new ToolCallChatResponseContentImpl('call-1', undefined, '{"path": "a.ts"}'));
            flush();
            expect(activityOf(session)).to.include({ label: 'Edit 16', since });
        });

        it('throttles tool calls that start and end while the agent works, so that short calls do not flicker', () => {
            const { session, request } = startRequest();
            events.length = 0;
            for (const id of ['call-1', 'call-2', 'call-3']) {
                const toolCall = new ToolCallChatResponseContentImpl(id, 'read', '{}');
                request.response.response.addContent(toolCall);
                clock.tick(20);
                toolCall.complete({ content: [] });
                clock.tick(20);
            }
            expect(activityOf(session)?.kind, 'throttled').to.equal('working');
            flush();
            expect(activityOf(session)?.kind).to.equal('working');
            expect(events).to.be.empty;
        });

        it('reports the newest of several unfinished tool calls and the model again once they finished', () => {
            const { session, request } = startRequest();
            const first = new ToolCallChatResponseContentImpl('call-1', 'first', '{}');
            const second = new ToolCallChatResponseContentImpl('call-2', 'second', '{}');
            request.response.response.addContent(first);
            request.response.response.addContent(second);
            flush();
            expect(activityOf(session)?.toolCallId).to.equal('call-2');

            second.complete({ content: [] });
            flush();
            expect(activityOf(session)?.toolCallId).to.equal('call-1');

            first.complete({ content: [] });
            flush();
            expect(activityOf(session)?.kind).to.equal('working');
            expect(activityOf(session)?.toolCallId).to.be.undefined;
        });

        it('skips tool calls that run in the background', () => {
            contributions.push({ describe: context => context.name === 'todo_list' ? { kind: 'plan', label: 'Plan', background: true } : undefined });
            const { session, request } = startRequest();
            request.response.response.addContent(new ToolCallChatResponseContentImpl('todo', 'todo_list', '{}'));
            request.response.response.addContent(new TextChatResponseContentImpl('Next, I will'));
            flush();
            expect(activityOf(session)?.kind).to.equal('writing');
        });

        it('describes unfinished server tool calls', () => {
            const { session, request } = startRequest();
            request.response.response.addContent(new ServerToolCallChatResponseContentImpl('server-1', 'web_search', '', false));
            flush();
            expect(activityOf(session)).to.include({ kind: 'web', label: 'Search the web', toolCallId: 'server-1' });

            request.response.response.addContent(new ServerToolCallChatResponseContentImpl('server-2', 'code_execution', '', false));
            flush();
            expect(activityOf(session)).to.include({ kind: 'tool', label: 'code_execution', toolCallId: 'server-2' });
        });
    });

    describe('waiting for the user', () => {

        it('reports an approval right away, with the description of the tool call', () => {
            contributions.push({ describe: () => ({ kind: 'shell', label: 'Run tests', detail: 'npm test' }) });
            const { session, request } = startRequest();
            const toolCall = new ToolCallChatResponseContentImpl('call-1', 'shellExecute', '{"command": "npm test"}');
            request.response.response.addContent(toolCall);
            flush();
            expect(activityOf(session), 'while the arguments stream in').to.include({ kind: 'shell', toolCallId: 'call-1' });
            toolCall.requestUserConfirmation();
            request.response.fireInteractionNeeded(toolCall);
            request.response.waitForInput();

            expect(activityOf(session)).to.include({ kind: 'approval', label: 'Approve: Run tests', detail: 'npm test', toolCallId: 'call-1' });

            clock.tick(5_000);
            toolCall.confirm();
            request.response.stopWaitingForInput();
            expect(activityOf(session)).to.include({ kind: 'shell', label: 'Run tests', since: Date.now() }, 'runs from the approval on');
        });

        it('reports the approval whose confirmation times out first, as the session list shows its countdown', () => {
            contributions.push({ describe: context => ({ kind: 'tool', label: context.name }) });
            const { session, request } = startRequest();
            const runTests = new ToolCallChatResponseContentImpl('call-1', 'runTests', '{}');
            const deleteBuild = new ToolCallChatResponseContentImpl('call-2', 'deleteBuild', '{}');
            runTests.confirmationDeadline = Date.now() + 30_000;
            deleteBuild.confirmationDeadline = Date.now() + 60_000;
            request.response.response.addContent(runTests);
            request.response.response.addContent(deleteBuild);
            runTests.requestUserConfirmation();
            deleteBuild.requestUserConfirmation();
            request.response.waitForInput();
            expect(activityOf(session)).to.include({ label: 'Approve: runTests', toolCallId: 'call-1' });

            runTests.confirm();
            request.response.stopWaitingForInput();
            flush();
            expect(activityOf(session)).to.include({ label: 'Approve: deleteBuild', toolCallId: 'call-2' });
        });

        it('reports a tool call that waits for the user as an approval with its own label, but only while the session waits', () => {
            contributions.push({ describe: () => ({ kind: 'tool', label: 'Continue?', waitsForUser: true }) });
            const { session, request } = startRequest();
            const toolCall = new ToolCallChatResponseContentImpl('guard', '__loopGuardContinue__', '{}');
            request.response.response.addContent(toolCall);
            toolCall.requestUserConfirmation();
            request.response.waitForInput();
            expect(activityOf(session)).to.include({ kind: 'approval', label: 'Continue?' });

            // the prompt is only completed after the session stopped waiting
            toolCall.confirm();
            request.response.stopWaitingForInput();
            expect(activityOf(session)).to.include({ kind: 'working', label: 'Working' });
        });

        it('reports a question with its header', () => {
            const { session, request } = startRequest();
            request.response.response.addContent(new QuestionResponseContentImpl(
                'Which database should I use?\nPick one.', [{ text: 'SQLite' }], request, () => { }, { header: 'Storage' }
            ));
            expect(activityOf(session)).to.include({
                kind: 'question', label: 'Storage: Which database should I use?', detail: 'Which database should I use?\nPick one.'
            });
        });

        it('reports a question that asks for a tool approval as an approval of that tool', () => {
            contributions.push({ describe: context => context.name === 'Bash' ? { kind: 'shell', label: 'Run tests', detail: 'npm test' } : undefined });
            const { session, request } = startRequest();
            request.response.response.addContent(new QuestionResponseContentImpl(
                'Claude Code wants to use the "Bash" tool.', [{ text: 'Allow' }], request, () => { },
                { toolApproval: { name: 'Bash', arguments: '{"command": "npm test"}' } }
            ));
            request.response.waitForInput();
            expect(activityOf(session)).to.include({ kind: 'approval', label: 'Approve: Run tests', detail: 'npm test' });
        });

        it('runs a tool call from its approval on if a question asked for the approval', () => {
            contributions.push({ describe: context => context.name === 'Bash' ? { kind: 'shell', label: 'Run tests', detail: 'npm test' } : undefined });
            const { session, request } = startRequest();
            request.response.response.addContent(new ToolCallChatResponseContentImpl('call-1', 'Bash', '{"command": "npm test"}'));
            flush();
            expect(activityOf(session)).to.include({ kind: 'shell', toolCallId: 'call-1' });
            const question = new QuestionResponseContentImpl(
                'Claude Code wants to use the "Bash" tool.', [{ text: 'Allow' }], request, () => { },
                { toolApproval: { name: 'Bash', arguments: '{"command": "npm test"}' } }
            );
            request.response.response.addContent(question);
            request.response.waitForInput();
            expect(activityOf(session)).to.include({ kind: 'approval' });

            clock.tick(120_000);
            question.selectedOption = { text: 'Allow' };
            request.response.stopWaitingForInput();
            expect(activityOf(session)).to.include({ kind: 'shell', label: 'Run tests', since: Date.now() }, 'runs from the approval on');
        });

        it('reports a tool waiting for input in its own UI as a review', () => {
            contributions.push({ describe: () => ({ kind: 'tool', label: 'Migration steps' }) });
            const { session, request } = startRequest();
            const toolCall = new ToolCallChatResponseContentImpl('call-1', 'userInteraction', '{}');
            request.response.response.addContent(toolCall);
            toolCall.requestUserInput();
            request.response.waitForInput();
            expect(activityOf(session)).to.include({ kind: 'review', label: 'Migration steps', toolCallId: 'call-1' });
        });
    });

    it('reports that a deleted session has no activity anymore', () => {
        const { session } = startRequest();
        events.length = 0;
        sessions.splice(0);
        sessionEvents.fire({ type: 'deleted', sessionId: session.id });
        expect(events).to.deep.equal([{ sessionId: session.id, activity: undefined }]);
        expect(activityOf(session)).to.be.undefined;
    });
});

describe('ChatToolCallActivityDescription', () => {

    it('describes the kinds of calls that tools of different packages share alike', () => {
        expect(ChatToolCallActivityDescription.findFiles(' *.spec.ts ')).to.deep.equal({ kind: 'search', label: 'Find files *.spec.ts', detail: '*.spec.ts' });
        expect(ChatToolCallActivityDescription.findFiles(undefined)).to.deep.equal({ kind: 'search', label: 'Find files by pattern' });
        expect(ChatToolCallActivityDescription.listFiles('src')).to.include({ kind: 'search', label: 'List files in src' });
        expect(ChatToolCallActivityDescription.listFiles('')).to.deep.equal({ kind: 'search', label: 'List files' });
        expect(ChatToolCallActivityDescription.webSearch('a'.repeat(100)).label).to.have.length(80);
        expect(ChatToolCallActivityDescription.webFetch(undefined)).to.deep.equal({ kind: 'web', label: 'Fetch a web page' });
        expect(ChatToolCallActivityDescription.updatePlan()).to.deep.equal({ kind: 'plan', label: 'Update the plan' });
    });
});

describe('ChatSessionActivity', () => {

    it('shortens a text to its first non-empty line', () => {
        expect(ChatSessionActivity.shorten('\n  npm test \nnpm run lint')).to.equal('npm test');
        expect(ChatSessionActivity.shorten('a'.repeat(100))).to.equal('a'.repeat(79) + '…');
    });

    it('returns the file name of a path', () => {
        expect(ChatSessionActivity.fileName('src/browser/parser.ts')).to.equal('parser.ts');
        expect(ChatSessionActivity.fileName('C:\\work\\parser.ts')).to.equal('parser.ts');
        expect(ChatSessionActivity.fileName('parser.ts')).to.equal('parser.ts');
    });
});
