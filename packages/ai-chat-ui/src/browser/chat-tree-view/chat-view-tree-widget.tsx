// *****************************************************************************
// Copyright (C) 2024 EclipseSource GmbH.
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
    ChatAgent,
    ChatAgentService,
    ChatModel,
    ChatRequestModel,
    ChatResponseContent,
    ChatResponseModel,
    ChatService,
    EditableChatRequestModel,
    ChatSessionCompaction,
    ParsedChatRequestAgentPart,
    ParsedChatRequestFunctionPart,
    ParsedChatRequestVariablePart,
    type ChatRequest,
    type ChatHierarchyBranch,
} from '@theia/ai-chat';
import { AIVariableService } from '@theia/ai-core';
import { AIActivationService } from '@theia/ai-core/lib/browser';
import { CommandRegistry, ContributionProvider, Disposable, DisposableCollection, Emitter, Event, ILogger } from '@theia/core';
import {
    codicon,
    CompositeTreeNode,
    ContextMenuRenderer,
    DISABLED_CLASS,
    HoverService,
    isActivationKey,
    Key,
    KeyCode,
    Message,
    NodeProps,
    OpenerService,
    TreeModel,
    TreeNode,
    TreeProps,
    TreeWidget,
    UnsafeWidgetUtilities,
    Widget,
    type ReactWidget
} from '@theia/core/lib/browser';
import { ContextKey, ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { ChatFindHighlighter } from '../chat-find/chat-find-highlighter.js';
import { ChatFindMatch } from '../chat-find/chat-find-matcher.js';
import { ChatFindState, ChatFindWidget } from '../chat-find/chat-find-widget.js';
import { nls } from '@theia/core/lib/common/nls';
import {
    inject,
    injectable,
    named,
    postConstruct
} from '@theia/core/shared/inversify';
import * as React from '@theia/core/shared/react';
import { ImageContextVariable } from '@theia/ai-chat/lib/common/image-context-variable';
import { MarkdownStringImpl } from '@theia/core/lib/common/markdown-rendering';
import { ChatNodeToolbarActionContribution } from '../chat-node-toolbar-action-contribution.js';
import { ChatResponsePartRenderer } from '../chat-response-part-renderer.js';
import { formatTokenCount } from '../chat-token-usage-indicator-util.js';
import { MarkdownRendering, useMarkdownRendering } from '../chat-response-renderer/markdown-part-renderer.js';
import { ProgressMessage } from '../chat-progress-message.js';
import { AIChatTreeInputFactory, type AIChatTreeInputWidget } from './chat-view-tree-input-widget.js';
import { PromptVariantBadge } from './prompt-variant-badge.js';
import { ModelBadge } from './model-badge.js';

// TODO Instead of directly operating on the ChatRequestModel we could use an intermediate view model
export interface RequestNode extends TreeNode {
    request: ChatRequestModel,
    branch: ChatHierarchyBranch,
    sessionId: string,
    /** `true` if a compaction of the session excludes this request from future prompts. */
    isStale?: boolean
}
export const isRequestNode = (node: TreeNode): node is RequestNode => 'request' in node;

export interface EditableRequestNode extends RequestNode {
    request: EditableChatRequestModel
}
export const isEditableRequestNode = (node: TreeNode): node is EditableRequestNode => isRequestNode(node) && EditableChatRequestModel.is(node.request);

// TODO Instead of directly operating on the ChatResponseModel we could use an intermediate view model
export interface ResponseNode extends TreeNode {
    response: ChatResponseModel,
    sessionId: string,
    /** `true` if a compaction of the session excludes this response from future prompts. */
    isStale?: boolean
}
export const isResponseNode = (node: TreeNode): node is ResponseNode => 'response' in node;

export function isEnterKey(e: React.KeyboardEvent): boolean {
    return Key.ENTER.keyCode === KeyCode.createKeyCode(e.nativeEvent).key?.keyCode;
}

export const ChatWelcomeMessageProvider = Symbol('ChatWelcomeMessageProvider');
export interface ChatWelcomeMessageProvider {
    renderWelcomeMessage?(): React.ReactNode;
    renderDisabledMessage?(): React.ReactNode;
    readonly hasReadyModels?: boolean;
    readonly modelRequirementBypassed?: boolean;
    readonly defaultAgent?: string;
    readonly onStateChanged?: Event<void>;
    /** Optional priority for rendering order. Higher values render first. Default: 0 */
    readonly priority?: number;
}

@injectable()
export class ChatViewTreeWidget extends TreeWidget {

    static readonly ID = 'chat-tree-widget';
    static readonly CONTEXT_MENU = ['chat-tree-context-menu'];
    /** How long typing in the find bar must pause before a match in a collapsed message expands it. */
    protected static readonly FIND_EXPAND_DELAY_MS = 300;

    @inject(ContributionProvider) @named(ChatResponsePartRenderer)
    protected readonly chatResponsePartRenderers: ContributionProvider<ChatResponsePartRenderer<ChatResponseContent>>;

    @inject(ContributionProvider) @named(ChatNodeToolbarActionContribution)
    protected readonly chatNodeToolbarActionContributions: ContributionProvider<ChatNodeToolbarActionContribution>;

    @inject(ChatAgentService)
    protected chatAgentService: ChatAgentService;

    @inject(AIVariableService)
    protected readonly variableService: AIVariableService;

    @inject(CommandRegistry)
    protected commandRegistry: CommandRegistry;

    @inject(OpenerService)
    protected readonly openerService: OpenerService;

    @inject(HoverService)
    protected hoverService: HoverService;

    @inject(ContributionProvider) @named(ChatWelcomeMessageProvider)
    protected readonly welcomeMessageProviders: ContributionProvider<ChatWelcomeMessageProvider>;

    @inject(AIChatTreeInputFactory)
    protected inputWidgetFactory: AIChatTreeInputFactory;

    @inject(AIActivationService)
    protected readonly activationService: AIActivationService;

    @inject(ChatService)
    protected readonly chatService: ChatService;

    @inject(ContextKeyService)
    protected readonly contextKeyService: ContextKeyService;

    @inject(ILogger) @named('ai-chat-ui:ChatViewTreeWidget')
    protected readonly logger: ILogger;

    protected chatResponseFocusKey: ContextKey<boolean>;

    @inject(ChatFindWidget)
    protected readonly findWidget: ChatFindWidget;

    @inject(ChatFindHighlighter)
    protected readonly findHighlighter: ChatFindHighlighter;

    protected readonly onDidSubmitEditEmitter = new Emitter<ChatRequest>();
    onDidSubmitEdit = this.onDidSubmitEditEmitter.event;

    protected readonly chatInputs: Map<string, AIChatTreeInputWidget> = new Map();

    /** Ids of the request and response nodes whose message the user has collapsed. */
    protected readonly collapsedNodeIds = new Set<string>();

    /** The query of the find bar with its options, to tell a reveal after typing from a step to another match. */
    protected findQuery: string | undefined;
    protected findQueryChanged = false;
    /** The pending reveal of a match in a collapsed message, see {@link handleFindRevealRequest}. */
    protected findRevealTimeout: ReturnType<typeof setTimeout> | undefined;

    protected _shouldScrollToEnd = true;

    protected isEnabled = false;

    protected chatModelId: string;

    /** Tracks if we are at the bottom for showing the scroll-to-bottom button. */
    protected atBottom = true;
    /**
     * Track the visibility of the scroll button.
     */
    protected _showScrollButton = false;

    protected touchStartY: number | undefined;
    protected activeScrollbarDrag: { scroller: HTMLElement, lastScrollTop: number, pointerId: number } | undefined;

    onScrollLockChange?: (temporaryLocked: boolean) => void;

    set shouldScrollToEnd(shouldScrollToEnd: boolean) {
        this._shouldScrollToEnd = shouldScrollToEnd;
        this.shouldScrollToRow = this._shouldScrollToEnd;
    }

    get shouldScrollToEnd(): boolean {
        return this._shouldScrollToEnd;
    }

    constructor(
        @inject(TreeProps) props: TreeProps,
        @inject(TreeModel) model: TreeModel,
        @inject(ContextMenuRenderer) contextMenuRenderer: ContextMenuRenderer
    ) {
        super(props, model, contextMenuRenderer);

        this.id = ChatViewTreeWidget.ID;
        this.title.closable = false;

        model.root = {
            id: 'ChatTree',
            name: 'ChatRootNode',
            parent: undefined,
            visible: false,
            children: [],
        } as CompositeTreeNode;
    }

    @postConstruct()
    protected override init(): void {
        super.init();

        this.id = ChatViewTreeWidget.ID + '-treeContainer';
        this.addClass('treeContainer');

        this.chatResponseFocusKey = this.contextKeyService.createKey<boolean>('chatResponseFocus', false);
        this.node.setAttribute('tabindex', '0');
        this.node.setAttribute('aria-label', nls.localize('theia/ai/chat-ui/chatResponses', 'Chat responses'));

        this.findWidget.fallbackFocusTarget = this.node;
        this.toDispose.pushAll([
            this.findWidget,
            this.findHighlighter,
            this.findWidget.onDidChangeState(state => this.handleFindStateChange(state)),
            this.findWidget.onDidRequestReveal(match => this.handleFindRevealRequest(match)),
            Disposable.create(() => clearTimeout(this.findRevealTimeout))
        ]);

        this.toDispose.pushAll([
            this.toDisposeOnChatModelChange,
            this.activationService.onDidChangeCanRun(change => {
                this.chatInputs.forEach(widget => {
                    widget.setEnabled(change);
                });
                this.update();
            }),
            this.onAtBottomStateChange(atBottom => {
                this.handleAtBottomStateChange(atBottom);
            })
        ]);

        for (const provider of this.welcomeMessageProviders.getContributions()) {
            if (provider.onStateChanged) {
                this.toDispose.push(
                    provider.onStateChanged(() => {
                        this.update();
                    })
                );
            }
        }

        // Re-render node toolbars when a contribution signals its actions changed (e.g. a gating setting toggled).
        for (const contribution of this.chatNodeToolbarActionContributions.getContributions()) {
            if (contribution.onDidChange) {
                this.toDispose.push(contribution.onDidChange(() => this.update()));
            }
        }

    }

    public setEnabled(enabled: boolean): void {
        this.isEnabled = enabled;
        if (!enabled) {
            this.findWidget.dismiss();
        }
        this.update();
    }

    /** Opens the find bar over the response tree (or refocuses it when already open). */
    showFind(): void {
        this.findWidget.open();
    }

    hideFind(): void {
        this.findWidget.dismiss();
    }

    get isFindVisible(): boolean {
        return this.findWidget.isOpen;
    }

    /** Whether the tracked session has content to search; false while the welcome/session-list screen shows. */
    get canFind(): boolean {
        return this.findWidget.canFind;
    }

    protected handleFindStateChange(state: ChatFindState): void {
        // Every reveal follows a state change: with another query, it comes from typing or toggling an option.
        const query = state.regexp?.toString();
        this.findQueryChanged = query !== this.findQuery;
        this.findQuery = query;
        if (!state.current) {
            // The bar was closed or the query has no match: a pending reveal no longer applies.
            clearTimeout(this.findRevealTimeout);
        }
        this.findHighlighter.update(this.node, state.regexp, state.matches, state.current);
    }

    /**
     * Reveals a match requested by the find bar. While a query is typed or an option toggled, a match in a collapsed
     * message is only revealed once typing pauses, as expanding the message of each intermediate match would make the
     * view jump. Stepping to the next or previous match reveals it right away.
     */
    protected handleFindRevealRequest(match: ChatFindMatch): void {
        clearTimeout(this.findRevealTimeout);
        const row = this.rows.get(match.nodeId);
        const collapsed = row !== undefined && (isRequestNode(row.node) || isResponseNode(row.node)) && this.isCollapsed(row.node);
        if (!collapsed || !this.findQueryChanged) {
            this.revealFindMatch(match);
            return;
        }
        this.findRevealTimeout = setTimeout(() => {
            const current = this.findWidget.currentMatch;
            // Skip the reveal when it no longer applies: the bar was closed, or the query has no match there anymore.
            if (this.isFindVisible && current && ChatFindMatch.key(current) === ChatFindMatch.key(match)) {
                this.revealFindMatch(match);
            }
        }, ChatViewTreeWidget.FIND_EXPAND_DELAY_MS);
    }

    /**
     * Reveals a match: mounts the owning row via virtuoso when it is not rendered yet, then re-applies the highlights
     * and scrolls the matched text itself into view (rows can be taller than the viewport).
     */
    protected revealFindMatch(match: ChatFindMatch): void {
        const row = this.rows.get(match.nodeId);
        if (row === undefined) {
            return;
        }
        // A collapsed message does not render its content: expand it and wait until the match is rendered,
        // at most about half a second at 60 Hz.
        const expanded = (isRequestNode(row.node) || isResponseNode(row.node)) && this.isCollapsed(row.node);
        if (expanded) {
            this.collapsedNodeIds.delete(match.nodeId);
            this.update();
        }
        let framesLeft = expanded ? 30 : 0;
        const settle = (): void => {
            this.findHighlighter.refresh();
            if (!this.findHighlighter.hasCurrentTarget && framesLeft-- > 0) {
                requestAnimationFrame(settle);
                return;
            }
            if (expanded) {
                // Expansion can make Virtuoso report that the viewport left the bottom. Cancel any debounced
                // auto-follow from that layout change before placing the find result in view.
                this.scheduleUpdateScrollToRow.cancel();
            }
            this.findHighlighter.scrollCurrentIntoView(this.node);
        };
        if (this.findHighlighter.findRow(this.node, match.nodeId)) {
            requestAnimationFrame(settle);
            return;
        }
        this.view?.list?.scrollIntoView({
            index: row.index,
            align: 'center',
            done: settle
        });
    }

    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        // Registered per attach, not in `init()`: `addEventListener` disposes on detach, so listeners registered
        // once would be lost the first time the view is moved (e.g. to the main area), leaving `chatResponseFocus`
        // stuck and every keybinding scoped to it dead until the page is reloaded.
        this.addEventListener(this.node, 'focusin', () => this.chatResponseFocusKey.set(true));
        this.addEventListener(this.node, 'focusout', () => this.chatResponseFocusKey.set(false));
        this.addEventListener(this.node, 'wheel', this.handleWheelIntent.bind(this), true);
        this.addEventListener(this.node, 'keydown', this.handleScrollKeydown.bind(this), true);
        this.addEventListener(this.node, 'touchstart', this.handleTouchStart.bind(this), true);
        this.addEventListener(this.node, 'touchmove', this.handleTouchMove.bind(this), true);
        this.addEventListener(this.node, 'touchend', this.clearTouchStart.bind(this), true);
        this.addEventListener(this.node, 'touchcancel', this.clearTouchStart.bind(this), true);
        this.addEventListener(this.node, 'pointerdown', this.handlePointerDown.bind(this), true);
        this.addEventListener(this.node, 'pointerup', this.clearScrollbarDrag.bind(this), true);
        this.addEventListener(this.node, 'pointercancel', this.clearScrollbarDrag.bind(this), true);
        this.addEventListener(this.node, 'scroll', this.handleScrollDuringScrollbarDrag.bind(this), true);
        this.addEventListener(this.node, 'blur', this.clearScrollIntent.bind(this), true);
        this.addEventListener(this.node, 'click', this.handleDetailsExpansion.bind(this), true);
        const view = this.node.ownerDocument.defaultView;
        if (view) {
            const clearScrollbarDrag = this.clearScrollbarDrag.bind(this);
            view.addEventListener('pointerup', clearScrollbarDrag, true);
            view.addEventListener('pointercancel', clearScrollbarDrag, true);
            this.toDisposeOnDetach.push(Disposable.create(() => {
                view.removeEventListener('pointerup', clearScrollbarDrag, true);
                view.removeEventListener('pointercancel', clearScrollbarDrag, true);
                this.clearScrollIntent();
            }));
        }
        // The tree node is a React root, so the find bar is attached as a sibling right before it,
        // the same way the core TreeWidget hosts its SearchBox.
        if (this.findWidget.isAttached) {
            Widget.detach(this.findWidget);
        }
        if (this.node.parentElement) {
            UnsafeWidgetUtilities.attach(this.findWidget, this.node.parentElement, this.node);
        }
    }

    protected override onBeforeDetach(msg: Message): void {
        this.clearScrollIntent();
        this.chatResponseFocusKey.set(false);
        if (this.findWidget.isAttached) {
            Widget.detach(this.findWidget);
        }
        super.onBeforeDetach(msg);
    }

    /** Toggles auto-scroll and the scroll-to-bottom button based on whether the viewport includes the bottom of the list. */
    protected handleAtBottomStateChange(isAtBottom: boolean): void {
        if (isAtBottom !== this.atBottom) {
            this.atBottom = isAtBottom;
            if (isAtBottom) {
                // Arrived at bottom — re-enable auto-scroll and hide the button
                this._showScrollButton = false;
                this.setTemporaryScrollLock(false);
            } else {
                // The viewport may leave the bottom because its size or the content changed. Only a user
                // action locks auto-scroll; otherwise ask the tree to follow the new end position.
                this._showScrollButton = !this.shouldScrollToEnd;
                if (this.shouldScrollToEnd && !this.findWidget.currentMatch) {
                    this.scheduleUpdateScrollToRow();
                }
            }
            this.update();
        }
    }

    protected handleWheelIntent(event: WheelEvent): void {
        const target = event.target;
        if (event.deltaY < 0 && !this.isEditableScrollTarget(target) && this.canChatScrollerConsumeUpwardScroll(target)) {
            this.lockAutoScrollForUserAction();
        }
    }

    protected handleScrollKeydown(event: KeyboardEvent): void {
        const target = event.target;
        if (this.isEditableScrollTarget(target)) {
            return;
        }
        const scrollsUp = event.key === 'ArrowUp' || event.key === 'PageUp' || event.key === 'Home' || (event.key === ' ' && event.shiftKey);
        if (scrollsUp && this.canChatScrollerConsumeUpwardScroll(event.target)) {
            this.lockAutoScrollForUserAction();
        }
    }

    protected handleTouchStart(event: TouchEvent): void {
        this.touchStartY = event.touches[0]?.clientY;
    }

    protected handleTouchMove(event: TouchEvent): void {
        const currentY = event.touches[0]?.clientY;
        if (currentY !== undefined && this.touchStartY !== undefined && currentY > this.touchStartY &&
            this.canChatScrollerConsumeUpwardScroll(event.target)) {
            this.lockAutoScrollForUserAction();
        }
        this.touchStartY = currentY;
    }

    protected clearTouchStart(): void {
        this.touchStartY = undefined;
    }

    protected handlePointerDown(event: PointerEvent): void {
        const scrollers = this.getScrollableAncestors(event.target);
        const scroller = scrollers[scrollers.length - 1];
        if (!scroller || event.target !== scroller) {
            return;
        }
        const bounds = scroller.getBoundingClientRect();
        // A scrollbar occupies the right edge of the scroller. Allow for overlay scrollbars, whose width is zero.
        const scrollbarWidth = Math.max(12, bounds.width - scroller.clientWidth);
        if (event.clientX >= bounds.right - scrollbarWidth) {
            this.activeScrollbarDrag = { scroller, lastScrollTop: scroller.scrollTop, pointerId: event.pointerId };
        }
    }

    protected handleScrollDuringScrollbarDrag(event: globalThis.Event): void {
        const drag = this.activeScrollbarDrag;
        if (drag && event.target === drag.scroller) {
            const scrollTop = drag.scroller.scrollTop;
            if (scrollTop < drag.lastScrollTop) {
                this.lockAutoScrollForUserAction();
            }
            drag.lastScrollTop = scrollTop;
        }
    }

    protected clearScrollbarDrag(event?: PointerEvent): void {
        if (!event || this.activeScrollbarDrag?.pointerId === event.pointerId) {
            this.activeScrollbarDrag = undefined;
        }
    }

    protected clearScrollIntent(): void {
        this.touchStartY = undefined;
        this.activeScrollbarDrag = undefined;
    }

    protected handleDetailsExpansion(event: MouseEvent): void {
        const target = event.target;
        if (!(target instanceof Element) || target.closest('button, a, input, select, textarea, [contenteditable="true"]')) {
            return;
        }
        const summary = target.closest('summary');
        if (summary?.parentElement instanceof HTMLDetailsElement && !summary.parentElement.open) {
            this.lockAutoScrollForUserAction();
        }
    }

    protected lockAutoScrollForUserAction(): void {
        if (!this.shouldScrollToEnd && this._showScrollButton) {
            return;
        }
        this.setTemporaryScrollLock(true);
        this._showScrollButton = true;
        this.update();
    }

    protected canChatScrollerConsumeUpwardScroll(target: EventTarget | null): boolean {
        const scrollers = this.getScrollableAncestors(target);
        const chatScroller = scrollers[scrollers.length - 1] ?? (target === this.node ? this.findChatScroller() : undefined);
        return !!chatScroller && chatScroller.scrollTop > 0 && !scrollers.slice(0, -1).some(scroller => scroller.scrollTop > 0);
    }

    protected isEditableScrollTarget(target: EventTarget | null): boolean {
        return target instanceof Element && !!target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .theia-ChatInput');
    }

    protected findChatScroller(): HTMLElement | undefined {
        const scroller = this.node.querySelector<HTMLElement>('[data-virtuoso-scroller]');
        return scroller && this.isScrollable(scroller) ? scroller : undefined;
    }

    protected getScrollableAncestors(target: EventTarget | null): HTMLElement[] {
        const scrollers: HTMLElement[] = [];
        let element = target instanceof Element ? target : undefined;
        while (element && element !== this.node) {
            if (element instanceof HTMLElement && this.isScrollable(element)) {
                scrollers.push(element);
            }
            element = element.parentElement ?? undefined;
        }
        return scrollers;
    }

    protected isScrollable(element: HTMLElement): boolean {
        const overflowY = window.getComputedStyle(element).overflowY || element.style.overflowY;
        return (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') && element.scrollHeight > element.clientHeight;
    }

    protected setTemporaryScrollLock(enabled: boolean): void {
        // Immediately apply scroll lock changes without delay
        this.onScrollLockChange?.(enabled);
        // Update cached scrollToRow so that outdated values do not cause unwanted scrolling on update()
        this.updateScrollToRow();
    }

    protected override renderTree(model: TreeModel): React.ReactNode {
        if (!this.isEnabled) {
            return this.renderDisabledMessage();
        }

        const tree = CompositeTreeNode.is(model.root) && model.root.children?.length > 0
            ? super.renderTree(model)
            : this.renderWelcomeMessage();

        return <React.Fragment>
            {tree}
            {this.renderScrollToBottomButton()}
        </React.Fragment>;
    }

    /** Shows the scroll to bottom button if not at the bottom (debounced). */
    protected renderScrollToBottomButton(): React.ReactNode {
        if (!this._showScrollButton) {
            return undefined;
        }
        // Down-arrow, Theia codicon, fixed overlay on widget
        return <button
            className="theia-ChatTree-ScrollToBottom codicon codicon-arrow-down"
            title={nls.localize('theia/ai/chat-ui/chat-view-tree-widget/scrollToBottom', 'Jump to latest message')}
            onClick={() => this.handleScrollToBottomButtonClick()}
        />;
    }

    /** Scrolls to the bottom row and updates atBottom state. */
    protected handleScrollToBottomButtonClick(): void {
        this.scrollToRow = this.rows.size;
        this.atBottom = true;
        this._showScrollButton = false;
        this.setTemporaryScrollLock(false);
        this.update();
    }

    /**
     * Returns providers sorted by priority (highest first).
     */
    protected getSortedWelcomeMessageProviders(): ChatWelcomeMessageProvider[] {
        return this.welcomeMessageProviders.getContributions()
            .toSorted((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    }

    /**
     * Returns the highest-priority provider for backward-compatible property access.
     */
    protected get welcomeMessageProvider(): ChatWelcomeMessageProvider | undefined {
        return this.getSortedWelcomeMessageProviders()[0];
    }

    protected renderDisabledMessage(): React.ReactNode {
        const providers = this.getSortedWelcomeMessageProviders();
        const nodes = providers
            .map(p => p.renderDisabledMessage?.())
            .filter((node): node is React.ReactNode => node !== undefined);
        return this.renderContributedWelcomeContent('theia-WelcomeMessage-Container', nodes);
    }

    protected renderWelcomeMessage(): React.ReactNode {
        const providers = this.getSortedWelcomeMessageProviders();
        const nodes = providers
            .map(p => p.renderWelcomeMessage?.())
            .filter((node): node is React.ReactNode => node !== undefined);
        return this.renderContributedWelcomeContent('theia-WelcomeMessage-Container', nodes);
    }

    protected renderContributedWelcomeContent(containerClass: string, nodes: React.ReactNode[]): React.ReactNode {
        if (nodes.length === 0) {
            return <></>;
        }
        const withDividers: React.ReactNode[] = [];
        nodes.forEach((node, index) => {
            if (index > 0) {
                withDividers.push(<div key={`welcome-divider-${index}`} className='theia-WelcomeMessage-Divider' />);
            }
            withDividers.push(node);
        });
        return <div className={containerClass}>
            <div className='theia-WelcomeMessage-Container-Inner'>
                {withDividers}
            </div>
        </div>;
    }

    protected mapRequestToNode(branch: ChatHierarchyBranch): RequestNode {
        return {
            parent: this.model.root as CompositeTreeNode,
            get id(): string {
                return this.request.id;
            },
            get request(): ChatRequestModel {
                return branch.get();
            },
            branch,
            sessionId: this.chatModelId
        };
    }

    protected mapResponseToNode(response: ChatResponseModel): ResponseNode {
        return {
            id: response.id,
            parent: this.model.root as CompositeTreeNode,
            response,
            sessionId: this.chatModelId
        };
    }

    protected readonly toDisposeOnChatModelChange = new DisposableCollection();

    /**
     * Tracks the ChatModel handed over.
     * Tracking multiple chat models will result in a weird UI
     */
    public trackChatModel(chatModel: ChatModel): void {
        this.toDisposeOnChatModelChange.dispose();
        this.recreateModelTree(chatModel);
        this.findWidget.setChatModel(chatModel);

        chatModel.getRequests().forEach(request => {
            if (!request.response.isComplete) {
                request.response.onDidChange(() => this.scheduleUpdateScrollToRow());
            }
        });
        this.toDisposeOnChatModelChange.pushAll([
            Disposable.create(() => {
                this.chatInputs.forEach(widget => widget.dispose());
                this.chatInputs.clear();
            }),
            chatModel.onDidChange(event => {
                if (event.kind === 'enableEdit') {
                    this.scrollToRow = this.rows.get(event.request.id)?.index;
                    this.update();
                    return;
                } else if (event.kind === 'cancelEdit') {
                    this.disposeChatInputWidget(event.request);
                    this.scrollToRow = undefined;
                    this.update();
                    return;
                } else if (event.kind === 'changeHierarchyBranch') {
                    this.scrollToRow = undefined;
                }

                this.recreateModelTree(chatModel);

                if (event.kind === 'addRequest' && !event.request.response.isComplete) {
                    event.request.response.onDidChange(() => this.scheduleUpdateScrollToRow());
                } else if (event.kind === 'submitEdit') {
                    event.branch.succeedingBranches().forEach(branch => {
                        this.disposeChatInputWidget(branch.get());
                    });
                    this.onDidSubmitEditEmitter.fire(
                        event.newRequest,
                    );
                }
            })
        ]);
    }

    protected disposeChatInputWidget(request: ChatRequestModel): void {
        const widget = this.chatInputs.get(request.id);
        if (widget) {
            widget.dispose();
            this.chatInputs.delete(request.id);
        }
    }

    protected override doUpdateRows(): void {
        super.doUpdateRows();
        // Follow new requests and responses to the end of the chat, unless auto-scroll is locked.
        this.scheduleUpdateScrollToRow();
    }

    protected override getScrollToRow(): number | undefined {
        // Only scroll to end if auto-scroll is enabled (not locked)
        if (this.shouldScrollToEnd) {
            return this.rows.size;
        }
        // When auto-scroll is disabled, don't auto-scroll at all
        return undefined;
    }

    protected async recreateModelTree(chatModel: ChatModel): Promise<void> {
        if (CompositeTreeNode.is(this.model.root)) {
            const nodes: TreeNode[] = [];
            this.chatModelId = chatModel.id;
            const staleRequests = new Set(ChatSessionCompaction.getStaleRequests(chatModel));
            chatModel.getBranches().forEach(branch => {
                const request = branch.get();
                const isStale = staleRequests.has(request);
                nodes.push(Object.assign(this.mapRequestToNode(branch), { isStale }));
                nodes.push(Object.assign(this.mapResponseToNode(request.response), { isStale }));
            });
            this.model.root.children = nodes;
            this.model.refresh();
        }
    }

    /** The label of a request or response for screen readers. It also says when a compaction excludes the message from future prompts. */
    protected getChatNodeAriaLabel(node: RequestNode | ResponseNode): string {
        const label = isRequestNode(node)
            ? nls.localize('theia/ai/chat-ui/yourMessage', 'Your message')
            : nls.localize('theia/ai/chat-ui/responseFrom', 'Response from {0}', this.getAgentLabel(node));
        return node.isStale
            ? nls.localize('theia/ai/chat-ui/compactedMessage', '{0}, compacted and not sent in future prompts', label)
            : label;
    }

    protected override renderNode(
        node: TreeNode,
        props: NodeProps
    ): React.ReactNode {
        if (!TreeNode.isVisible(node)) {
            return undefined;
        }
        if (!(isRequestNode(node) || isResponseNode(node))) {
            return super.renderNode(node, props);
        }
        const ariaLabel = this.getChatNodeAriaLabel(node);
        return <React.Fragment key={node.id}>
            <div
                className={`theia-ChatNode${node.isStale ? ' theia-ChatNode-stale' : ''}`}
                data-node-id={node.id}
                role='article'
                aria-label={ariaLabel}
                onContextMenu={e => this.handleContextMenu(node, e)}
            >
                {this.renderAgent(node)}
                {!this.isCollapsed(node) && this.renderDetail(node)}
            </div>
        </React.Fragment>;
    }

    protected renderAgent(node: RequestNode | ResponseNode): React.ReactNode {
        const inProgress = isResponseNode(node) && !node.response.isComplete && !node.response.isCanceled && !node.response.isError;
        const waitingForInput = isResponseNode(node) && node.response.isWaitingForInput;
        const toolbarContributions = !inProgress
            ? this.chatNodeToolbarActionContributions.getContributions()
                .flatMap(c => c.getToolbarActions(node))
                .filter(action => this.commandRegistry.isEnabled(action.commandId, node))
                .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
            : [];
        const agentLabel = React.createRef<HTMLHeadingElement>();
        const agentDescription = this.getAgent(node)?.description;

        const promptVariantId = isResponseNode(node) ? node.response.promptVariantId : undefined;
        const isPromptVariantEdited = isResponseNode(node) ? !!node.response.isPromptVariantEdited : false;
        const languageModel = isResponseNode(node) ? node.response.languageModel : undefined;

        return <React.Fragment>
            <div className='theia-ChatNodeHeader'>
                {this.renderCollapseToggle(node)}
                <div className={`theia-AgentAvatar ${this.getAgentIconClassName(node)}`}></div>
                <h3 ref={agentLabel}
                    className='theia-AgentLabel'
                    onMouseEnter={() => {
                        const tokenUsage = isResponseNode(node) ? node.response.tokenUsage : undefined;
                        const hasTokenInfo = tokenUsage && (tokenUsage.inputTokens > 0 || tokenUsage.outputTokens > 0);
                        const tokenInfo = hasTokenInfo
                            ? `${nls.localize('theia/ai/chat-ui/tokenUsageLabel', 'Token Usage')}: ${nls.localizeByDefault(
                                'Input: {0}', formatTokenCount(tokenUsage.inputTokens))} | ${nls.localizeByDefault(
                                    'Output: {0}', formatTokenCount(tokenUsage.outputTokens))}`
                            : undefined;
                        if (agentDescription || tokenInfo) {
                            const md = new MarkdownStringImpl();
                            if (agentDescription) {
                                md.appendMarkdown(agentDescription);
                            }
                            if (agentDescription && tokenInfo) {
                                md.appendMarkdown('\n\n---\n\n');
                            }
                            if (tokenInfo) {
                                md.appendMarkdown(tokenInfo);
                            }
                            this.hoverService.requestHover({
                                content: md,
                                target: agentLabel.current!,
                                position: 'right'
                            });
                        }
                    }}>
                    {this.getAgentLabel(node)}
                </h3>
                {promptVariantId && (
                    <PromptVariantBadge
                        variantId={promptVariantId}
                        isEdited={isPromptVariantEdited}
                        hoverService={this.hoverService}
                    />
                )}
                {languageModel && (
                    <ModelBadge
                        modelId={languageModel}
                        hoverService={this.hoverService}
                    />
                )}
                {inProgress && !waitingForInput &&
                    <span className='theia-ChatContentInProgress' role='status' aria-live='polite'>
                        <span className={`${codicon('loading')} codicon-modifier-spin`} aria-hidden={true}></span>
                        {nls.localize('theia/ai/chat-ui/chat-view-tree-widget/generating', 'Generating')}
                    </span>}
                {inProgress && waitingForInput &&
                    <span className='theia-ChatContentInProgress' role='status' aria-live='polite'>
                        <span className={`${codicon('loading')} codicon-modifier-spin`} aria-hidden={true}></span>
                        {nls.localizeByDefault('Waiting for input')}
                    </span>}
                {!inProgress &&
                    <div className='theia-ChatNodeToolbar'>
                        {toolbarContributions.length > 0 &&
                            toolbarContributions.map(action =>
                                <span
                                    key={action.commandId}
                                    className={`theia-ChatNodeToolbarAction ${action.icon}`}
                                    title={action.tooltip}
                                    aria-label={action.tooltip}
                                    tabIndex={0}
                                    onClick={e => {
                                        e.stopPropagation();
                                        this.commandRegistry.executeCommand(action.commandId, node);
                                    }}
                                    onKeyDown={e => {
                                        if (isEnterKey(e)) {
                                            e.stopPropagation();
                                            this.commandRegistry.executeCommand(action.commandId, node);
                                        }
                                    }}
                                    role='button'
                                ></span>
                            )}
                    </div>}
            </div>
        </React.Fragment>;
    }

    /** The toggle stays in place while the message cannot be collapsed, so that the header does not shift. */
    protected renderCollapseToggle(node: RequestNode | ResponseNode): React.ReactNode {
        const enabled = this.canCollapse(node);
        const collapsed = this.isCollapsed(node);
        const label = collapsed
            ? nls.localize('theia/ai/chat-ui/expandMessage', 'Expand Message')
            : nls.localize('theia/ai/chat-ui/collapseMessage', 'Collapse Message');
        return <span
            className={`${codicon(collapsed ? 'chevron-right' : 'chevron-down', true)}${enabled ? '' : ' ' + DISABLED_CLASS}`}
            title={label}
            aria-label={label}
            aria-expanded={!collapsed}
            aria-disabled={!enabled}
            tabIndex={enabled ? 0 : -1}
            onClick={e => {
                e.stopPropagation();
                this.toggleCollapsed(node);
            }}
            onKeyDown={e => {
                if (isActivationKey(e)) {
                    e.preventDefault();
                    e.stopPropagation();
                    this.toggleCollapsed(node);
                }
            }}
            role='button'
        ></span>;
    }

    /**
     * A request being edited and a response in progress always show their content: hiding it would cancel the edit, or
     * hide pending interactions such as tool confirmations and questions, including those of delegated agents.
     */
    protected canCollapse(node: RequestNode | ResponseNode): boolean {
        return isRequestNode(node) ? !EditableChatRequestModel.isEditing(node.request) : node.response.isComplete;
    }

    protected isCollapsed(node: RequestNode | ResponseNode): boolean {
        return this.collapsedNodeIds.has(node.id) && this.canCollapse(node);
    }

    protected toggleCollapsed(node: RequestNode | ResponseNode): void {
        if (!this.canCollapse(node)) {
            return;
        }
        if (this.collapsedNodeIds.delete(node.id)) {
            this.lockAutoScrollForUserAction();
            this.update();
            return;
        }
        this.collapsedNodeIds.add(node.id);
        // When the message starts above the viewport, its header is pinned to the top. Collapsing it would leave
        // it out of view, so scroll to its start instead.
        const row = this.rows.get(node.id);
        const element = this.findHighlighter.findRow(this.node, node.id);
        if (row && element && element.getBoundingClientRect().top < this.node.getBoundingClientRect().top) {
            this.view?.list?.scrollToIndex({ index: row.index, align: 'start' });
        }
        this.update();
    }

    protected getAgentLabel(node: RequestNode | ResponseNode): string {
        if (isRequestNode(node)) {
            // TODO find user name
            return nls.localizeByDefault('You');
        }
        return this.getAgent(node)?.name ?? nls.localize('theia/ai/chat-ui/chat-view-tree-widget/ai', 'AI');
    }

    protected getAgent(node: RequestNode | ResponseNode): ChatAgent | undefined {
        if (isRequestNode(node)) {
            return undefined;
        }
        return node.response.agentId ? this.chatAgentService.getAgent(node.response.agentId) : undefined;
    }

    protected getAgentIconClassName(node: RequestNode | ResponseNode): string | undefined {
        if (isRequestNode(node)) {
            return codicon('account');
        }

        const agent = node.response.agentId ? this.chatAgentService.getAgent(node.response.agentId) : undefined;
        return agent?.iconClass ?? codicon('copilot');
    }

    protected renderDetail(node: RequestNode | ResponseNode): React.ReactNode {
        if (isRequestNode(node)) {
            return this.renderChatRequest(node);
        }
        if (isResponseNode(node)) {
            return this.renderChatResponse(node);
        };
    }

    protected renderChatRequest(node: RequestNode): React.ReactNode {
        return <ChatRequestRender
            node={node}
            hoverService={this.hoverService}
            chatAgentService={this.chatAgentService}
            variableService={this.variableService}
            openerService={this.openerService}
            provideChatInputWidget={() => {
                const editableNode = node;
                if (isEditableRequestNode(editableNode)) {
                    let widget = this.chatInputs.get(editableNode.id);
                    if (!widget) {
                        widget = this.inputWidgetFactory({
                            node: editableNode,
                            initialValue: editableNode.request.message.request.text,
                            onQuery: async (query, modeId, capabilityOverrides, genericCapabilitySelections, serverToolSelections) => {
                                // Carry the edit widget's current selections so an edited+resent request honors
                                // the capabilities (e.g. enabled server tools) the user picked while editing.
                                editableNode.request.submitEdit({ text: query, modeId, capabilityOverrides, genericCapabilitySelections, serverToolSelections });
                            },
                            branch: editableNode.branch
                        });

                        this.chatInputs.set(editableNode.id, widget);

                        widget.disposed.connect(() => {
                            this.chatInputs.delete(editableNode.id);
                            editableNode.request.cancelEdit();
                        });
                    }

                    return widget;
                }

                return;
            }}
        />;
    }

    protected renderChatResponse(node: ResponseNode): React.ReactNode {
        return (
            <div className={'theia-ResponseNode'}>
                {!node.response.isComplete
                    && node.response.response.content.length === 0
                    && node.response.progressMessages
                        .filter(c => c.show === 'untilFirstContent')
                        .map((c, i) =>
                            <ProgressMessage {...c} key={`${node.id}-progress-untilFirstContent-${i}`} />
                        )
                }
                {node.response.response.content.map((c, i) =>
                    <div className='theia-ResponseNode-Content' key={`${node.id}-content-${i}`}>{this.getChatResponsePartRenderer(c, node)}</div>
                )}
                {!node.response.isComplete
                    && node.response.progressMessages
                        .filter(c => c.show === 'whileIncomplete')
                        .map((c, i) =>
                            <ProgressMessage {...c} key={`${node.id}-progress-whileIncomplete-${i}`} />
                        )
                }
                {node.response.progressMessages
                    .filter(c => c.show === 'forever')
                    .map((c, i) =>
                        <ProgressMessage {...c} key={`${node.id}-progress-afterComplete-${i}`} />
                    )
                }
            </div>
        );
    }

    protected getChatResponsePartRenderer(content: ChatResponseContent, node: ResponseNode): React.ReactNode {
        const renderer = this.chatResponsePartRenderers.getContributions().reduce<[number, ChatResponsePartRenderer<ChatResponseContent> | undefined]>(
            (prev, current) => {
                const prio = current.canHandle(content);
                if (prio > prev[0]) {
                    return [prio, current];
                } return prev;
            },
            [-1, undefined])[1];
        if (!renderer) {
            this.logger.error('No renderer found for content', content);
            return <div>{nls.localize('theia/ai/chat-ui/chat-view-tree-widget/noRenderer', 'Error: No renderer found')}</div>;
        }
        return renderer.render(content, node);
    }

    protected handleContextMenu(node: TreeNode | undefined, event: React.MouseEvent<HTMLElement>): void {
        this.contextMenuRenderer.render({
            menuPath: ChatViewTreeWidget.CONTEXT_MENU,
            anchor: { x: event.clientX, y: event.clientY },
            args: [node],
            context: event.currentTarget
        });
        event.preventDefault();
    }

    protected override handleSpace(event: KeyboardEvent): boolean {
        // We need to return false to prevent the handler within
        // packages/core/src/browser/widgets/widget.ts
        // Otherwise, the space key will never be handled by the monaco editor
        return false;
    }
}

interface WidgetContainerProps {
    widget: ReactWidget;
}

const WidgetContainer: React.FC<WidgetContainerProps> = ({ widget }) => {
    // eslint-disable-next-line no-null/no-null
    const containerRef = React.useRef<HTMLDivElement | null>(null);

    React.useEffect(() => {
        if (containerRef.current && !widget.isAttached) {
            Widget.attach(widget, containerRef.current);
        }
    }, [containerRef.current]);

    // Clean up
    React.useEffect(() =>
        () => {
            setTimeout(() => {
                // Delay clean up to allow react to finish its rendering cycle
                widget.clearFlag(Widget.Flag.IsAttached);
                widget.dispose();
            });
        }, []);

    return <div ref={containerRef} />;
};

export const ChatRequestRender = (
    {
        node, hoverService, chatAgentService, variableService, openerService,
        provideChatInputWidget
    }: {
        node: RequestNode,
        hoverService: HoverService,
        chatAgentService: ChatAgentService,
        variableService: AIVariableService,
        openerService: OpenerService,
        provideChatInputWidget: () => ReactWidget | undefined,
    }) => {
    const parts = node.request.message.parts;
    if (EditableChatRequestModel.isEditing(node.request)) {
        const widget = provideChatInputWidget();
        if (widget) {
            return <div className="theia-RequestNode">
                <WidgetContainer widget={widget}></WidgetContainer>
            </div>;
        }
    }

    const renderFooter = () => {
        if (node.branch.items.length < 2) {
            return;
        }

        const isFirst = node.branch.activeBranchIndex === 0;
        const isLast = node.branch.activeBranchIndex === node.branch.items.length - 1;

        return (
            <div className='theia-RequestNode-Footer'>
                <div className={`item ${isFirst ? '' : 'enabled'}`}>
                    <div className="codicon codicon-chevron-left action-label" title="Previous" onClick={() => {
                        node.branch.enablePrevious();
                    }}></div>
                </div>
                <small>
                    <span>{node.branch.activeBranchIndex + 1}/</span>
                    <span>{node.branch.items.length}</span>
                </small>
                <div className={`item ${isLast ? '' : 'enabled'}`}>
                    <div className='codicon codicon-chevron-right action-label' title="Next" onClick={() => {
                        node.branch.enableNext();
                    }}></div>
                </div>
            </div>
        );
    };

    // Single-pass: parse inline image parts once and index by part position
    const inlineImageByIndex = ImageContextVariable.extractInlineImagesWithIndices(parts);
    const inlineImageDataSet = new Set<string>(Array.from(inlineImageByIndex.values()).map(v => v.data));

    const renderContextImages = () => {
        const seenData = new Set<string>();
        const resolvedImages = (node.request.context?.variables ?? [])
            .filter(v => ImageContextVariable.isResolvedImageContext(v))
            .map(v => ImageContextVariable.parseResolved(v))
            .filter((v): v is NonNullable<typeof v> => v !== undefined)
            .filter(v => !inlineImageDataSet.has(v.data))
            .filter(v => {
                if (seenData.has(v.data)) {
                    return false;
                }
                seenData.add(v.data);
                return true;
            });
        if (resolvedImages.length === 0) {
            return undefined;
        }
        return (
            <div className='theia-RequestNode-ImagePreview'>
                {resolvedImages.map((resolved, i) => {
                    const altText = resolved.name ?? resolved.wsRelativePath?.split('/').pop() ?? 'Image';
                    return (
                        <div key={i} className='theia-RequestNode-ImagePreview-Item'>
                            <img
                                src={`data:${resolved.mimeType};base64,${resolved.data}`}
                                alt={altText}
                            />
                        </div>
                    );
                })}
            </div>
        );
    };

    return (
        <div className="theia-RequestNode">
            <p>
                {parts.map((part, index) => {
                    const resolvedInlineImage = inlineImageByIndex.get(index);
                    if (resolvedInlineImage) {
                        const altText = resolvedInlineImage.name ?? resolvedInlineImage.wsRelativePath?.split('/').pop() ?? 'Image';
                        return (
                            <span key={index} className='theia-RequestNode-ImagePreview-Item theia-RequestNode-ImagePreview-Inline'>
                                <img
                                    src={`data:${resolvedInlineImage.mimeType};base64,${resolvedInlineImage.data}`}
                                    alt={altText}
                                />
                            </span>
                        );
                    }
                    if (part instanceof ParsedChatRequestAgentPart || part instanceof ParsedChatRequestVariablePart || part instanceof ParsedChatRequestFunctionPart) {
                        let description = undefined;
                        let className = '';
                        if (part instanceof ParsedChatRequestAgentPart) {
                            description = chatAgentService.getAgent(part.agentId)?.description;
                            className = 'theia-RequestNode-AgentLabel';
                        } else if (part instanceof ParsedChatRequestVariablePart) {
                            description = variableService.getVariable(part.variableName)?.description;
                            className = 'theia-RequestNode-VariableLabel';
                        } else if (part instanceof ParsedChatRequestFunctionPart) {
                            description = part.toolRequest?.description;
                            className = 'theia-RequestNode-FunctionLabel';
                        }
                        return (
                            <HoverableLabel
                                key={index}
                                text={part.text}
                                description={description}
                                hoverService={hoverService}
                                className={className}
                            />
                        );
                    } else {
                        const ref = useMarkdownRendering(
                            MarkdownRendering.prepareRequestText(part.text),
                            openerService,
                            true,
                            undefined,
                            // User requests are authored by the user, so their resources are trusted and rendered directly.
                            false
                        );
                        return (
                            <span key={index} ref={ref}></span>
                        );
                    }
                })}
            </p>
            {renderContextImages()}
            {renderFooter()}
        </div>
    );
};

const HoverableLabel = (
    {
        text, description, hoverService, className
    }: {
        text: string,
        description?: string,
        hoverService: HoverService,
        className: string
    }) => {
    const spanRef = React.createRef<HTMLSpanElement>();
    return (
        <span
            className={className}
            ref={spanRef}
            onMouseEnter={() => {
                if (description) {
                    hoverService.requestHover({
                        content: description,
                        target: spanRef.current!,
                        position: 'right'
                    });
                }
            }}
        >
            {text}
        </span>
    );
};
