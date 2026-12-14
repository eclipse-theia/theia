// *****************************************************************************
// Copyright (C) 2025 EclipseSource GmbH.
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

import * as React from '@theia/core/shared/react';
import { nls } from '@theia/core/lib/common/nls';
import { codicon, ContextMenuRenderer, LocalizedMarkdown, MarkdownRenderer, OpenerService } from '@theia/core/lib/browser';
import { ToolCallChatResponseContent } from '@theia/ai-chat/lib/common';
import { ToolRequest } from '@theia/ai-core';
import { CommandMenu, ContextExpressionMatcher, MenuPath } from '@theia/core/lib/common/menu';
import { GroupImpl } from '@theia/core/lib/browser/menu/composite-menu-node';
import { ElementExt } from '@theia/core/shared/@lumino/domutils';
import { ToolConfirmationMode as ToolConfirmationPreferenceMode } from '@theia/ai-chat/lib/common/chat-tool-preferences';
import { ToolConfirmationManager } from '@theia/ai-chat/lib/browser/chat-tool-preference-bindings';
import { PendingToolConfirmationTracker } from '@theia/ai-chat/lib/browser/pending-tool-confirmation-tracker';
import { MarkdownRender } from './markdown-part-renderer.js';
import { condenseArguments, formatArgsForTooltip } from './toolcall-utils.js';

export interface CountdownTimerProps {
    response: ToolCallChatResponseContent;
    compact?: boolean;
}

export const CountdownTimer: React.FC<CountdownTimerProps> = ({ response, compact }) => {
    const deadline = response.confirmationDeadline;
    const getRemainingSeconds = (): number => deadline === undefined ? 0 : Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const [remainingSeconds, setRemainingSeconds] = React.useState(getRemainingSeconds);

    React.useEffect(() => {
        setRemainingSeconds(getRemainingSeconds());
        if (deadline === undefined) {
            return;
        }
        const intervalId = setInterval(() => {
            const remaining = getRemainingSeconds();
            setRemainingSeconds(remaining);
            if (remaining <= 0) {
                clearInterval(intervalId);
            }
        }, 1000);
        return () => clearInterval(intervalId);
    }, [deadline]);

    if (remainingSeconds <= 0) {
        // eslint-disable-next-line no-null/no-null
        return null;
    }

    const time = `${Math.floor(remainingSeconds / 60)}:${(remainingSeconds % 60).toString().padStart(2, '0')}`;
    const label = nls.localize('theia/ai/chat-ui/toolconfirmation/autoCancel', 'Auto-cancels in {0}', time);
    return compact ? (
        <span className='theia-tool-confirmation-countdown' title={label} aria-label={label}>{time}</span>
    ) : (
        <div className='theia-tool-confirmation-countdown'>{label}</div>
    );
};

export type ToolConfirmationState = 'pending' | 'waiting' | 'allowed' | 'denied' | 'rejected';

export type ConfirmationScope = 'once' | 'session' | 'forever';

/**
 * Shared hook that manages the confirmation state machine for tool calls.
 *
 * Handles initial state computation, auto-allow/deny via preference mode,
 * and wiring up the response's confirmation and user-confirmation promises.
 */
export function useToolConfirmationState(
    response: ToolCallChatResponseContent,
    confirmationMode: ToolConfirmationPreferenceMode
): { confirmationState: ToolConfirmationState; rejectionReason: unknown } {
    const getInitialState = (): ToolConfirmationState => {
        if (confirmationMode === ToolConfirmationPreferenceMode.ALWAYS_ALLOW) {
            return 'allowed';
        }
        if (confirmationMode === ToolConfirmationPreferenceMode.DISABLED) {
            return 'denied';
        }
        if (response.finished) {
            return ToolCallChatResponseContent.isDenialResult(response.result) ? 'denied' : 'allowed';
        }
        return 'pending';
    };

    const [confirmationState, setConfirmationState] = React.useState<ToolConfirmationState>(getInitialState);
    const [rejectionReason, setRejectionReason] = React.useState<unknown>(undefined);

    React.useEffect(() => {
        if (confirmationMode === ToolConfirmationPreferenceMode.ALWAYS_ALLOW) {
            response.confirm();
            setConfirmationState('allowed');
            return;
        } else if (confirmationMode === ToolConfirmationPreferenceMode.DISABLED) {
            response.deny();
            setConfirmationState('denied');
            return;
        }
        response.confirmed
            .then(confirmed => {
                setConfirmationState(confirmed ? 'allowed' : 'denied');
            })
            .catch(reason => {
                setRejectionReason(reason);
                setConfirmationState('rejected');
            });
        response.needsUserConfirmation.then(() => {
            setConfirmationState(prev => prev === 'pending' ? 'waiting' : prev);
        });
    }, [response, confirmationMode]);

    return { confirmationState, rejectionReason };
}

export function createConfirmationHandlers(
    toolId: string | undefined,
    response: ToolCallChatResponseContent,
    toolConfirmationManager: ToolConfirmationManager,
    chatId: string,
    toolRequest?: ToolRequest
): { handleAllow: (scope: ConfirmationScope) => void; handleDeny: (scope: ConfirmationScope, reason?: string) => void } {
    const handleAllow = (scope: ConfirmationScope): void => {
        if (scope === 'forever' && toolId) {
            toolConfirmationManager.setConfirmationMode(toolId, ToolConfirmationPreferenceMode.ALWAYS_ALLOW, toolRequest);
        } else if (scope === 'session' && toolId) {
            toolConfirmationManager.setSessionConfirmationMode(toolId, ToolConfirmationPreferenceMode.ALWAYS_ALLOW, chatId);
        }
        response.confirm();
    };
    const handleDeny = (scope: ConfirmationScope, reason?: string): void => {
        if (scope === 'forever' && toolId) {
            toolConfirmationManager.setConfirmationMode(toolId, ToolConfirmationPreferenceMode.DISABLED);
        } else if (scope === 'session' && toolId) {
            toolConfirmationManager.setSessionConfirmationMode(toolId, ToolConfirmationPreferenceMode.DISABLED, chatId);
        }
        response.deny(reason);
    };
    return { handleAllow, handleDeny };
}

export interface ToolConfirmationCallbacks {
    toolRequest?: ToolRequest;
    onAllow: (scope: ConfirmationScope) => void;
    onDeny: (scope: ConfirmationScope, reason?: string) => void;
}

export interface ToolConfirmationKeybindingHints {
    allow?: string;
    deny?: string;
}

export interface ToolConfirmationActionsProps extends ToolConfirmationCallbacks {
    toolName: string;
    contextMenuRenderer: ContextMenuRenderer;
    autoFocus?: boolean;
    keybindingHints?: ToolConfirmationKeybindingHints;
}

export class InlineActionMenuNode implements CommandMenu {
    constructor(
        readonly id: string,
        readonly label: string,
        private readonly action: () => void,
        readonly sortString: string,
        readonly icon?: string
    ) { }

    isVisible<T>(_effectiveMenuPath: MenuPath, _contextMatcher: ContextExpressionMatcher<T>, _context: T | undefined): boolean {
        return true;
    }

    isEnabled(): boolean {
        return true;
    }

    isToggled(): boolean {
        return false;
    }

    async run(): Promise<void> {
        this.action();
    }
}

/**
 * Scrolls the closest scroll container of `element`, and nothing else, by as little as needed to show `element`.
 *
 * Deliberately not `Element.scrollIntoView()`: that scrolls every scrollable ancestor up to the viewport, also
 * those with `overflow: hidden`, which shifts the whole application shell.
 */
export function revealInScrollContainer(element: Element): void {
    let container = element.parentElement;
    while (container) {
        const overflowY = container.ownerDocument.defaultView?.getComputedStyle(container).overflowY;
        if ((overflowY === 'auto' || overflowY === 'scroll') && container.scrollHeight > container.clientHeight) {
            ElementExt.scrollIntoViewIfNeeded(container, element);
            return;
        }
        container = container.parentElement;
    }
}

/**
 * State of the {@link ToolConfirmationActions}:
 * - 'buttons': the Allow / Deny split buttons
 * - 'always-allow': the warning shown before a tool with `confirmAlwaysAllow` is allowed for the chat or always
 * - 'deny-reason': the user enters a reason for the denial
 */
type ToolConfirmationActionsState =
    | { kind: 'buttons' }
    | { kind: 'always-allow'; scope: Exclude<ConfirmationScope, 'once'> }
    | { kind: 'deny-reason'; denyReason: string };

/**
 * Allow / Deny split buttons of a tool confirmation. The main buttons allow or deny once; an entry of their
 * dropdown acts at once with its scope, after the auto-approval warning if the tool requires one.
 */
export const ToolConfirmationActions: React.FC<ToolConfirmationActionsProps> = ({
    toolName,
    toolRequest,
    onAllow,
    onDeny,
    contextMenuRenderer,
    autoFocus,
    keybindingHints
}) => {
    const [uiState, setUiState] = React.useState<ToolConfirmationActionsState>({ kind: 'buttons' });
    // eslint-disable-next-line no-null/no-null
    const denyReasonInputRef = React.useRef<HTMLInputElement>(null);
    // eslint-disable-next-line no-null/no-null
    const allowButtonRef = React.useRef<HTMLButtonElement>(null);
    // eslint-disable-next-line no-null/no-null
    const stepRef = React.useRef<HTMLDivElement>(null);
    // eslint-disable-next-line no-null/no-null
    const cancelAlwaysAllowButtonRef = React.useRef<HTMLButtonElement>(null);

    // Also when the buttons come back after a canceled step.
    React.useEffect(() => {
        if (autoFocus && uiState.kind === 'buttons' && allowButtonRef.current) {
            allowButtonRef.current.focus();
        }
    }, [autoFocus, uiState.kind]);

    // The warning and the deny reason input replace the buttons in place and are taller than them, so their own
    // buttons may open below the visible part of the chat: bring them into view when they open, not while typing.
    React.useLayoutEffect(() => {
        if (uiState.kind === 'buttons') {
            return;
        }
        if (stepRef.current) {
            revealInScrollContainer(stepRef.current);
        }
        // The button that had the focus is gone: keep the focus in the card, on the safe choice for the warning.
        if (uiState.kind === 'deny-reason') {
            denyReasonInputRef.current?.focus({ preventScroll: true });
        } else {
            cancelAlwaysAllowButtonRef.current?.focus({ preventScroll: true });
        }
    }, [uiState.kind]);

    const needsAlwaysAllowConfirmation = !!toolRequest?.confirmAlwaysAllow;

    const handleAllowWithScope = React.useCallback((scope: Exclude<ConfirmationScope, 'once'>) => {
        if (needsAlwaysAllowConfirmation) {
            setUiState({ kind: 'always-allow', scope });
            return;
        }
        onAllow(scope);
    }, [onAllow, needsAlwaysAllowConfirmation]);

    const handleConfirmAlwaysAllow = React.useCallback(() => {
        if (uiState.kind !== 'always-allow') {
            return;
        }
        setUiState({ kind: 'buttons' });
        onAllow(uiState.scope);
    }, [onAllow, uiState]);

    const handleCancelSecondaryState = React.useCallback(() => {
        setUiState({ kind: 'buttons' });
    }, []);

    const handleDenyWithReason = React.useCallback(() => {
        setUiState({ kind: 'deny-reason', denyReason: '' });
    }, []);

    const handleSubmitDenyReason = React.useCallback(() => {
        if (uiState.kind !== 'deny-reason') {
            return;
        }
        onDeny('once', uiState.denyReason.trim() || undefined);
        setUiState({ kind: 'buttons' });
    }, [onDeny, uiState]);

    const handleDenyReasonKeyDown = React.useCallback((e: React.KeyboardEvent) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            handleSubmitDenyReason();
        } else if (e.key === 'Escape') {
            e.preventDefault();
            handleCancelSecondaryState();
        }
    }, [handleSubmitDenyReason, handleCancelSecondaryState]);

    const DROPDOWN_SCOPES: Exclude<ConfirmationScope, 'once'>[] = ['session', 'forever'];

    // The loop-guard "continue?" prompt reuses this Allow/Deny UI but reads better as Continue/Stop.
    const isLoopGuard = toolName === LOOP_GUARD_CONTINUE_TOOL_ID;

    const scopeLabel = (type: 'allow' | 'deny', scope: ConfirmationScope): string => {
        if (type === 'allow') {
            if (isLoopGuard) {
                switch (scope) {
                    case 'once': return nls.localizeByDefault('Continue');
                    case 'session': return nls.localize('theia/ai/chat-ui/toolconfirmation/loopguard/continue-session', 'Continue, don\'t ask again this chat');
                    case 'forever': return nls.localize('theia/ai/chat-ui/toolconfirmation/loopguard/continue-forever', 'Continue, never ask again');
                }
            }
            // The ellipsis says that the auto-approval warning follows, like the shell card's "Allow all ..." entries.
            if (needsAlwaysAllowConfirmation) {
                switch (scope) {
                    case 'session': return nls.localize('theia/ai/chat-ui/toolconfirmation/allow-session-with-warning', 'Allow for this Chat...');
                    case 'forever': return nls.localize('theia/ai/chat-ui/toolconfirmation/allow-forever-with-warning', 'Always Allow...');
                }
            }
            switch (scope) {
                case 'once': return nls.localizeByDefault('Allow');
                case 'session': return nls.localize('theia/ai/chat-ui/toolconfirmation/allow-session', 'Allow for this Chat');
                case 'forever': return nls.localizeByDefault('Always Allow');
            }
        } else {
            if (isLoopGuard) {
                switch (scope) {
                    case 'once': return nls.localizeByDefault('Stop');
                    case 'session': return nls.localize('theia/ai/chat-ui/toolconfirmation/loopguard/stop-session', 'Stop, don\'t ask again this chat');
                    case 'forever': return nls.localize('theia/ai/chat-ui/toolconfirmation/loopguard/stop-forever', 'Stop, never ask again');
                }
            }
            switch (scope) {
                case 'once': return nls.localizeByDefault('Deny');
                case 'session': return nls.localize('theia/ai/chat-ui/toolconfirmation/deny-session', 'Deny for this Chat');
                case 'forever': return nls.localize('theia/ai/chat-ui/toolconfirmation/deny-forever', 'Always Deny');
            }
        }
    };

    const getAlwaysAllowWarning = (): string => {
        if (typeof toolRequest?.confirmAlwaysAllow === 'string') {
            return toolRequest.confirmAlwaysAllow;
        }
        return nls.localize(
            'theia/ai/chat-ui/toolconfirmation/alwaysAllowGenericWarning',
            'This tool requires confirmation before auto-approval can be enabled. ' +
            'Once enabled, all future invocations will execute without confirmation. ' +
            'Only enable this if you trust this tool and understand the potential risks.'
        );
    };

    const showDropdownMenu = React.useCallback((
        event: React.MouseEvent<HTMLButtonElement>,
        type: 'allow' | 'deny'
    ) => {
        const menu = new GroupImpl('tool-confirmation-dropdown');

        const scopesGroup = new GroupImpl('scopes', '1');
        DROPDOWN_SCOPES.forEach((scope, index) => {
            scopesGroup.addNode(new InlineActionMenuNode(
                `tool-confirmation-${type}-${scope}`,
                scopeLabel(type, scope),
                type === 'allow' ? () => handleAllowWithScope(scope) : () => onDeny(scope),
                String(index)
            ));
        });
        menu.addNode(scopesGroup);

        if (type === 'deny') {
            const reasonGroup = new GroupImpl('reason', '2');
            reasonGroup.addNode(new InlineActionMenuNode(
                'tool-confirmation-deny-with-reason',
                nls.localize('theia/ai/chat-ui/toolconfirmation/deny-with-reason', 'Deny with reason...'),
                handleDenyWithReason,
                '0'
            ));
            menu.addNode(reasonGroup);
        }

        const splitButtonContainer = event.currentTarget.parentElement;
        const containerRect = splitButtonContainer?.getBoundingClientRect() ?? event.currentTarget.getBoundingClientRect();
        contextMenuRenderer.render({
            menuPath: ['tool-confirmation-context-menu'],
            menu,
            anchor: { x: containerRect.left, y: containerRect.bottom },
            context: event.currentTarget,
            skipSingleRootNode: true
        });
    }, [contextMenuRenderer, handleDenyWithReason, handleAllowWithScope, onDeny, scopeLabel]);

    const renderSplitButton = (type: 'allow' | 'deny'): React.ReactNode => {
        const handleMain = type === 'allow' ? () => onAllow('once') : () => onDeny('once');
        const keybindingHint = type === 'allow' ? keybindingHints?.allow : keybindingHints?.deny;
        const mainLabel = scopeLabel(type, 'once');
        const mainTitle = keybindingHint ? `${mainLabel} (${keybindingHint})` : undefined;

        return (
            <div
                className={`theia-tool-confirmation-split-button ${type}`}
                style={{ display: 'inline-flex', position: 'relative' }}
            >
                <button
                    ref={type === 'allow' ? allowButtonRef : undefined}
                    className={`theia-button ${type === 'allow' ? 'main' : 'secondary'} theia-tool-confirmation-main-btn`}
                    onClick={handleMain}
                    title={mainTitle}
                >
                    {mainLabel}
                </button>
                <button
                    className={`theia-button ${type === 'allow' ? 'main' : 'secondary'} theia-tool-confirmation-chevron-btn`}
                    onClick={e => showDropdownMenu(e, type)}
                    aria-haspopup="true"
                    tabIndex={0}
                    title={type === 'allow'
                        ? nls.localize('theia/ai/chat-ui/toolconfirmation/allow-options-dropdown-tooltip', 'More Allow Options')
                        : nls.localize('theia/ai/chat-ui/toolconfirmation/deny-options-dropdown-tooltip', 'More Deny Options')}
                >
                    <span className={codicon('chevron-down')}></span>
                </button>
            </div>
        );
    };

    if (uiState.kind === 'always-allow') {
        return (
            <div className="theia-tool-confirmation-always-allow-modal" ref={stepRef}>
                <div className="theia-tool-confirmation-header">
                    <span className={codicon('warning')}></span>
                    {nls.localize('theia/ai/chat-ui/toolconfirmation/alwaysAllowTitle', 'Enable Auto-Approval for "{0}"?', toolName)}
                </div>
                <div className="theia-tool-confirmation-warning">
                    {getAlwaysAllowWarning()}
                </div>
                <div className="theia-tool-confirmation-actions">
                    <button
                        ref={cancelAlwaysAllowButtonRef}
                        className="theia-button secondary"
                        onClick={handleCancelSecondaryState}
                    >
                        {nls.localizeByDefault('Cancel')}
                    </button>
                    <button
                        className="theia-button main"
                        onClick={handleConfirmAlwaysAllow}
                    >
                        {nls.localize('theia/ai/chat-ui/toolconfirmation/alwaysAllowConfirm', 'I understand, enable auto-approval')}
                    </button>
                </div>
            </div>
        );
    }

    if (uiState.kind === 'deny-reason') {
        return (
            <div className="theia-tool-confirmation-deny-reason" ref={stepRef}>
                <input
                    ref={denyReasonInputRef}
                    type="text"
                    className="theia-input theia-tool-confirmation-deny-reason-input"
                    placeholder={nls.localize('theia/ai/chat-ui/toolconfirmation/deny-reason-placeholder', 'Enter reason for denial...')}
                    value={uiState.denyReason}
                    onChange={e => setUiState({ kind: 'deny-reason', denyReason: e.target.value })}
                    onKeyDown={handleDenyReasonKeyDown}
                />
                <div className="theia-tool-confirmation-deny-reason-actions">
                    <button
                        className="theia-button secondary"
                        onClick={handleCancelSecondaryState}
                    >
                        {nls.localizeByDefault('Cancel')}
                    </button>
                    <button
                        className="theia-button main"
                        onClick={handleSubmitDenyReason}
                    >
                        {nls.localizeByDefault('Deny')}
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="theia-tool-confirmation-actions">
            {renderSplitButton('deny')}
            {renderSplitButton('allow')}
        </div>
    );
};

export interface ToolConfirmationProps extends Pick<ToolConfirmationCallbacks, 'toolRequest'> {
    response: ToolCallChatResponseContent;
    onAllow: (scope?: ConfirmationScope) => void;
    onDeny: (scope?: ConfirmationScope, reason?: string) => void;
    contextMenuRenderer: ContextMenuRenderer;
    openerService: OpenerService;
    pendingTracker?: PendingToolConfirmationTracker;
    keybindingHints?: ToolConfirmationKeybindingHints;
    chatId?: string;
    markdownRenderer?: MarkdownRenderer;
}

/**
 * Command that opens the AI Configuration view on the Tools tab; its id is duplicated here as a
 * string constant to keep ai-chat-ui free of an ai-ide dependency.
 */
const OPEN_TOOLS_CONFIGURATION_COMMAND_ID = 'aiConfiguration:openTools';

/**
 * Synthetic tool id used by the loop-guard "continue?" prompt (see `FrontendChatToolRequestService`).
 * Duplicated here as a string constant so the confirmation UI can show a loop-specific prompt without
 * ai-chat-ui depending on that backend module. Keep in sync with `LOOP_GUARD_CONTINUE_TOOL_ID`.
 */
const LOOP_GUARD_CONTINUE_TOOL_ID = '__loopGuardContinue__';

const ToolConfirmationIntro: React.FC<{ markdownRenderer: MarkdownRenderer }> = ({ markdownRenderer }) => (
    <div className="theia-tool-confirmation-intro">
        <LocalizedMarkdown
            localizationKey="theia/ai/chat-ui/toolconfirmation/intro"
            defaultMarkdown={
                'AI agents may want to use tools to act on your workspace. ' +
                'By default each tool call needs your confirmation. ' +
                'You can change this default or pre-approve individual tools in the [Tools configuration view]({0}).'
            }
            args={[`command:${OPEN_TOOLS_CONFIGURATION_COMMAND_ID}`]}
            markdownRenderer={markdownRenderer}
            markdownOptions={{
                isTrusted: { enabledCommands: [OPEN_TOOLS_CONFIGURATION_COMMAND_ID] }
            }}
        />
    </div>
);

export const ToolConfirmation: React.FC<ToolConfirmationProps> = ({
    response, toolRequest, onAllow, onDeny, contextMenuRenderer, openerService, pendingTracker, keybindingHints, chatId, markdownRenderer
}) => {
    const [state, setState] = React.useState<ToolConfirmationState>('waiting');
    // Pure initializer (no side effects): decide whether the intro should render. Marking the chat
    // as "intro shown" happens in the effect below to keep the initializer pure for StrictMode.
    const [showIntro] = React.useState<boolean>(
        () => !!(pendingTracker && chatId && markdownRenderer && !pendingTracker.hasShownIntro(chatId))
    );

    const handleAllow = React.useCallback((scope: ConfirmationScope) => {
        setState('allowed');
        onAllow(scope);
    }, [onAllow]);

    const handleDeny = React.useCallback((scope: ConfirmationScope, reason?: string) => {
        setState('denied');
        onDeny(scope, reason);
    }, [onDeny]);

    React.useEffect(() => {
        if (showIntro && pendingTracker && chatId) {
            pendingTracker.markIntroShown(chatId);
        }
    }, []);

    React.useEffect(() => {
        if (!pendingTracker || !chatId || state !== 'waiting') {
            return;
        }
        const disposable = pendingTracker.register({
            chatId,
            response,
            allow: () => handleAllow('once'),
            deny: () => handleDeny('once')
        });
        return () => disposable.dispose();
    }, [pendingTracker, chatId, response, handleAllow, handleDeny, state]);

    if (state === 'allowed') {
        return (
            <div className="theia-tool-confirmation-status allowed">
                <span className={codicon('check')}></span> {nls.localize('theia/ai/chat-ui/toolconfirmation/allowed', 'Tool execution allowed')}
            </div>
        );
    }

    if (state === 'denied') {
        return (
            <div className="theia-tool-confirmation-status denied">
                <span className={codicon('close')}></span> {nls.localize('theia/ai/chat-ui/toolconfirmation/denied', 'Tool execution denied')}
            </div>
        );
    }

    const toolNameContent = (
        <>
            <span className="label">{nls.localizeByDefault('Tool')}:</span>
            <span className="value">{response.name}</span>
        </>
    );

    const isLoopGuardPrompt = response.name === LOOP_GUARD_CONTINUE_TOOL_ID;
    if (isLoopGuardPrompt) {
        // A different kind of confirmation: the agent keeps repeating the same failing tool call. Ask the
        // user whether to continue, reusing the Allow(=continue)/Deny(=stop) actions and their
        // remember-my-decision scopes.
        let repeatedTool: string | undefined;
        let repeatedErrors: number | undefined;
        try {
            const parsed = JSON.parse(response.arguments ?? '{}');
            repeatedTool = typeof parsed.tool === 'string' ? parsed.tool : undefined;
            repeatedErrors = typeof parsed.repeatedErrors === 'number' ? parsed.repeatedErrors : undefined;
        } catch {
            // keep the generic message below
        }
        const message = repeatedTool && repeatedErrors !== undefined
            ? nls.localize(
                'theia/ai/chat-ui/toolconfirmation/loopguard/messageDetailed',
                'The agent has called "{0}" with the same arguments and gotten the same error {1} times in a row. Continue retrying?',
                repeatedTool, `${repeatedErrors}`)
            : nls.localize(
                'theia/ai/chat-ui/toolconfirmation/loopguard/message',
                'The agent appears to be stuck repeating the same failing tool call. Continue retrying?');
        return (
            <div className="theia-tool-confirmation">
                <div className="theia-tool-confirmation-header">
                    <span className={codicon('sync')}></span> {nls.localize('theia/ai/chat-ui/toolconfirmation/loopguard/header', 'Possible loop detected')}
                </div>
                <div className="theia-tool-confirmation-info">
                    <div className="theia-tool-confirmation-description">{message}</div>
                </div>
                <ToolConfirmationActions
                    toolName={response.name ?? LOOP_GUARD_CONTINUE_TOOL_ID}
                    toolRequest={toolRequest}
                    onAllow={handleAllow}
                    onDeny={handleDeny}
                    contextMenuRenderer={contextMenuRenderer}
                    autoFocus={true}
                    keybindingHints={keybindingHints}
                />
                <CountdownTimer response={response} />
            </div>
        );
    }

    return (
        <>
            {showIntro && markdownRenderer && <ToolConfirmationIntro markdownRenderer={markdownRenderer} />}
            <div className="theia-tool-confirmation">
                <div className="theia-tool-confirmation-header">
                    <span className={codicon('shield')}></span> {nls.localize('theia/ai/chat-ui/toolconfirmation/header', 'Confirm Tool Execution')}
                </div>
                <div className="theia-tool-confirmation-info">
                    {toolRequest?.description ? (
                        <details className="theia-tool-confirmation-name">
                            <summary>{toolNameContent}</summary>
                            <div className="theia-tool-confirmation-description">
                                {toolRequest.description}
                            </div>
                        </details>
                    ) : (
                        <div className="theia-tool-confirmation-name">{toolNameContent}</div>
                    )}
                    <ToolArgsDisplay args={response.arguments} openerService={openerService} />
                </div>
                <ToolConfirmationActions
                    toolName={response.name ?? 'unknown'}
                    toolRequest={toolRequest}
                    onAllow={handleAllow}
                    onDeny={handleDeny}
                    contextMenuRenderer={contextMenuRenderer}
                    autoFocus={true}
                    keybindingHints={keybindingHints}
                />
                <CountdownTimer response={response} />
            </div>
        </>
    );
};

interface ToolArgsDisplayProps {
    args: string | undefined;
    openerService: OpenerService;
}

const ToolArgsDisplay: React.FC<ToolArgsDisplayProps> = ({ args, openerService }) => {
    const trimmedArgs = args?.trim();
    if (!trimmedArgs || trimmedArgs === '{}') {
        // eslint-disable-next-line no-null/no-null
        return null;
    }
    const summaryLabel = condenseArguments(trimmedArgs) ?? '\u2026';
    return (
        <details className="theia-tool-confirmation-args">
            <summary>
                <span className="label">{nls.localizeByDefault('Arguments')}:</span>
                <span className="theia-tool-confirmation-args-summary">{summaryLabel}</span>
            </summary>
            <MarkdownRender
                text={formatArgsForTooltip(trimmedArgs)}
                openerService={openerService}
                className="theia-tool-confirmation-args-content"
            />
        </details>
    );
};

export interface WithToolCallConfirmationProps {
    response: ToolCallChatResponseContent;
    confirmationMode: ToolConfirmationPreferenceMode;
    toolConfirmationManager: ToolConfirmationManager;
    toolRequest?: ToolRequest;
    chatId: string;
    getArgumentsLabel?: (toolName: string | undefined, args: string | undefined) => string;
    showArgsTooltip?: (response: ToolCallChatResponseContent, target: HTMLElement | undefined) => void;
    requestCanceled: boolean;
    contextMenuRenderer: ContextMenuRenderer;
    openerService: OpenerService;
    pendingTracker?: PendingToolConfirmationTracker;
    keybindingHints?: ToolConfirmationKeybindingHints;
    markdownRenderer?: MarkdownRenderer;
}

export function withToolCallConfirmation<P extends object>(
    WrappedComponent: React.ComponentType<P>
): React.FC<P & { toolConfirmation: WithToolCallConfirmationProps }> {
    const WithConfirmation: React.FC<P & { toolConfirmation: WithToolCallConfirmationProps }> = props => {
        const {
            toolConfirmation,
            ...componentProps
        } = props;
        const {
            response,
            confirmationMode,
            toolConfirmationManager,
            toolRequest,
            chatId,
            getArgumentsLabel,
            showArgsTooltip,
            requestCanceled,
            contextMenuRenderer,
            openerService,
            pendingTracker,
            keybindingHints,
            markdownRenderer
        } = toolConfirmation;

        const { confirmationState } = useToolConfirmationState(response, confirmationMode);
        const pendingRef = React.useRef<HTMLElement | undefined>(undefined);

        const argsLabel = getArgumentsLabel?.(response.name, response.arguments) ?? '';

        const handleAllow = React.useCallback((scope: ConfirmationScope = 'once') => {
            if (scope === 'forever' && response.name) {
                toolConfirmationManager.setConfirmationMode(response.name, ToolConfirmationPreferenceMode.ALWAYS_ALLOW, toolRequest);
            } else if (scope === 'session' && response.name) {
                toolConfirmationManager.setSessionConfirmationMode(response.name, ToolConfirmationPreferenceMode.ALWAYS_ALLOW, chatId);
            }
            response.confirm();
        }, [response, toolConfirmationManager, chatId, toolRequest]);

        const handleDeny = React.useCallback((scope: ConfirmationScope = 'once', reason?: string) => {
            if (scope === 'forever' && response.name) {
                toolConfirmationManager.setConfirmationMode(response.name, ToolConfirmationPreferenceMode.DISABLED);
            } else if (scope === 'session' && response.name) {
                toolConfirmationManager.setSessionConfirmationMode(response.name, ToolConfirmationPreferenceMode.DISABLED, chatId);
            }
            response.deny(reason);
        }, [response, toolConfirmationManager, chatId]);

        if (confirmationState === 'rejected' || (requestCanceled && !response.finished)) {
            return (
                <div className="theia-tool-confirmation-status rejected">
                    <span className={codicon('error')}></span> {nls.localize('theia/ai/chat-ui/toolconfirmation/canceled', 'Tool execution canceled')}
                </div>
            );
        }

        if (confirmationState === 'denied') {
            return (
                <div className="theia-tool-confirmation-status denied">
                    <span className={codicon('error')}></span> {nls.localize('theia/ai/chat-ui/toolconfirmation/executionDenied', 'Tool execution denied')}
                </div>
            );
        }

        if (confirmationState === 'pending') {
            return (
                <div className="theia-tool-confirmation-status pending"
                    ref={(el: HTMLElement | null) => { pendingRef.current = el ?? undefined; }}
                    onMouseEnter={() => showArgsTooltip?.(response, pendingRef.current)}
                >
                    <span className={`${codicon('loading')} theia-animation-spin`}></span> {response.name}
                    (<span className='theia-toolCall-args-label'>{argsLabel}</span>)
                </div>
            );
        }

        if (confirmationState === 'waiting' && !requestCanceled && !response.finished) {
            return (
                <ToolConfirmation
                    response={response}
                    toolRequest={toolRequest}
                    onAllow={handleAllow}
                    onDeny={handleDeny}
                    contextMenuRenderer={contextMenuRenderer}
                    openerService={openerService}
                    pendingTracker={pendingTracker}
                    keybindingHints={keybindingHints}
                    chatId={chatId}
                    markdownRenderer={markdownRenderer}
                />
            );
        }

        return <WrappedComponent {...componentProps as P} />;
    };

    WithConfirmation.displayName = `withToolCallConfirmation(${WrappedComponent.displayName || WrappedComponent.name || 'Component'})`;
    return WithConfirmation;
}
