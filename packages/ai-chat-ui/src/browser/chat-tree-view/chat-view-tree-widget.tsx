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
import { ChatConversationRail } from './chat-conversation-rail.js';
import { ChatConversationRailMarker, ChatConversationRailPreview, ChatConversationRailService } from './chat-conversation-rail-service.js';
import { CHAT_VIEW_CONVERSATION_OVERVIEW_ENABLED, ChatViewPreferences } from '../chat-view-preferences.js';

// TODO Instead of directly operating on the ChatRequestModel we could use an intermediate view model
export interface RequestNode extends TreeNode {
    request: ChatRequestModel,
    branch: ChatHierarchyBranch,
    sessionId: string
}
export const isRequestNode = (node: TreeNode): node is RequestNode => 'request' in node;

export interface EditableRequestNode extends RequestNode {
    request: EditableChatRequestModel
}
export const isEditableRequestNode = (node: TreeNode): node is EditableRequestNode => isRequestNode(node) && EditableChatRequestModel.is(node.request);

// TODO Instead of directly operating on the ChatResponseModel we could use an intermediate view model
export interface ResponseNode extends TreeNode {
    response: ChatResponseModel,
    sessionId: string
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
    /** Content is rendered a few frames after its row was expanded or mounted: wait at most about half a second at 60 Hz. */
    protected static readonly REVEAL_MAX_FRAMES = 30;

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

    @inject(ChatConversationRailService)
    protected readonly chatConversationRailService: ChatConversationRailService;

    @inject(ChatViewPreferences)
    protected readonly chatViewPreferences: ChatViewPreferences;

    protected railMarkers: ChatConversationRailMarker[] = [];
    /** The conversation the markers of the rail were computed for. */
    protected railChatModel: ChatModel | undefined;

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

    /** Ids of the request nodes that are on screen, themselves or through their response. */
    protected activeRailRequestIds: ReadonlySet<string> = new Set();
    protected readonly onDidChangeActiveRailRequestIdsEmitter = new Emitter<void>();
    protected railUpdateScheduled = false;
    /** How often in a row the rail was measured while no message was on screen. */
    protected railMeasureRetries = 0;
    /** Minimum height of a marker of the rail in pixels, as defined in the CSS. Read once the view is attached. */
    protected railMarkerSpacing: number | undefined;
    /** Whether the conversation is taller than the view. The rail is only shown then. */
    protected conversationCanScroll = false;

    /** Tracks if we are at the bottom for showing the scroll-to-bottom button. */
    protected atBottom = true;
    /**
     * Track the visibility of the scroll button.
     */
    protected _showScrollButton = false;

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
        super({
            ...props,
            viewProps: {
                ...props.viewProps,
                // Virtuoso mounts rows on its own, e.g. after a jump over a long distance: measure the rail again then.
                itemsRendered: items => {
                    props.viewProps?.itemsRendered?.(items);
                    this.scheduleRailUpdate();
                }
            }
        }, model, contextMenuRenderer);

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
            Disposable.create(() => clearTimeout(this.findRevealTimeout)),
            this.chatViewPreferences.onPreferenceChanged(event => {
                if (event.preferenceName === CHAT_VIEW_CONVERSATION_OVERVIEW_ENABLED) {
                    this.update();
                }
            })
        ]);

        this.toDispose.pushAll([
            this.onDidChangeActiveRailRequestIdsEmitter,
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

    /** Measures the state of the rail once per frame, however often it is called. Does nothing while the rail is disabled. */
    protected scheduleRailUpdate = (): void => {
        if (this.railUpdateScheduled || !this.chatViewPreferences[CHAT_VIEW_CONVERSATION_OVERVIEW_ENABLED]) {
            return;
        }
        this.railUpdateScheduled = true;
        requestAnimationFrame(() => {
            this.railUpdateScheduled = false;
            this.updateRailState();
        });
    };

    /** Determines which requests are on screen and whether the conversation can scroll. */
    protected updateRailState(): void {
        const viewport = this.node.getBoundingClientRect();
        const active = new Set<string>();
        for (const element of this.node.querySelectorAll<HTMLElement>('.theia-ChatNode[data-node-id]')) {
            const row = this.rows.get(element.dataset.nodeId ?? '');
            const rect = element.getBoundingClientRect();
            if (!row || rect.bottom <= viewport.top || rect.top >= viewport.bottom) {
                continue;
            }
            if (isRequestNode(row.node)) {
                active.add(row.node.id);
            } else if (isResponseNode(row.node)) {
                active.add(row.node.response.requestId);
            }
        }
        // No message is on screen while virtuoso still renders the rows it scrolled to, e.g. after a jump: measure again in the next frames.
        if (!active.size && this.railMarkers.length && viewport.height > 0 && this.railMeasureRetries < ChatViewTreeWidget.REVEAL_MAX_FRAMES) {
            this.railMeasureRetries++;
            this.scheduleRailUpdate();
            return;
        }
        this.railMeasureRetries = 0;
        // The rail listens for the requests on screen itself: only render the view when the rail has to be shown or hidden.
        if (active.size !== this.activeRailRequestIds.size || [...active].some(id => !this.activeRailRequestIds.has(id))) {
            this.activeRailRequestIds = active;
            this.onDidChangeActiveRailRequestIdsEmitter.fire();
        }
        const scroller = this.getConversationScroller();
        const canScroll = !!scroller && scroller.scrollHeight > scroller.clientHeight;
        if (canScroll !== this.conversationCanScroll) {
            this.conversationCanScroll = canScroll;
            this.update();
        }
    }

    /** The element of virtuoso that scrolls the conversation. */
    protected getConversationScroller(): HTMLElement | undefined {
        return this.node.querySelector<HTMLElement>('[data-virtuoso-scroller]') ?? undefined;
    }

    protected getActiveRailRequestIds = (): ReadonlySet<string> => this.activeRailRequestIds;

    protected getRailMarkerPreview = (marker: ChatConversationRailMarker): ChatConversationRailPreview | undefined =>
        this.railChatModel && this.chatConversationRailService.getPreview(this.railChatModel, marker);

    /** The number of markers that fit into the rail at their minimum spacing, which the CSS defines. */
    protected getRailCapacity(): number {
        if (!this.railMarkerSpacing) {
            this.railMarkerSpacing = parseFloat(getComputedStyle(this.node).getPropertyValue('--chat-conversation-rail-marker-spacing')) || undefined;
        }
        return this.railMarkerSpacing ? Math.floor(this.node.clientHeight / this.railMarkerSpacing) : Infinity;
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
        // A collapsed message does not render its content: wait until the match is rendered.
        const expanded = this.expandMessage(row.node);
        this.whenRowRendered(row, 'center', expanded ? ChatViewTreeWidget.REVEAL_MAX_FRAMES : 0, () => {
            this.findHighlighter.refresh();
            return this.findHighlighter.hasCurrentTarget;
        }, () => this.findHighlighter.scrollCurrentIntoView(this.node));
    }

    /** Expands the message of the given node. Returns whether it was collapsed. */
    protected expandMessage(node: TreeNode): boolean {
        if (!(isRequestNode(node) || isResponseNode(node)) || !this.isCollapsed(node)) {
            return false;
        }
        this.collapsedNodeIds.delete(node.id);
        this.update();
        return true;
    }

    /**
     * Mounts the given row via virtuoso when it is not rendered yet. Then calls `done` once `isRendered` returns `true`,
     * or after it was checked for the given number of frames.
     */
    protected whenRowRendered(row: TreeWidget.NodeRow, align: 'start' | 'center', frames: number, isRendered: () => boolean, done: () => void): void {
        let framesLeft = frames;
        const settle = (): void => {
            if (!isRendered() && framesLeft-- > 0) {
                requestAnimationFrame(settle);
                return;
            }
            done();
        };
        if (this.findHighlighter.findRow(this.node, row.node.id)) {
            requestAnimationFrame(settle);
            return;
        }
        this.view?.list?.scrollIntoView({ index: row.index, align, done: settle });
    }

    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        // Registered per attach, not in `init()`: `addEventListener` disposes on detach, so listeners registered
        // once would be lost the first time the view is moved (e.g. to the main area), leaving `chatResponseFocus`
        // stuck and every keybinding scoped to it dead until the page is reloaded.
        this.addEventListener(this.node, 'focusin', () => this.chatResponseFocusKey.set(true));
        this.addEventListener(this.node, 'focusout', () => this.chatResponseFocusKey.set(false));

        this.addEventListener(this.node, 'scroll', this.scheduleRailUpdate, true);
        // The tree node is a React root, so the find bar is attached as a sibling right before it,
        // the same way the core TreeWidget hosts its SearchBox.
        if (this.findWidget.isAttached) {
            Widget.detach(this.findWidget);
        }
        if (this.node.parentElement) {
            UnsafeWidgetUtilities.attach(this.findWidget, this.node.parentElement, this.node);
        }
    }

    protected override onUpdateRequest(msg: Message): void {
        super.onUpdateRequest(msg);
        this.scheduleRailUpdate();
    }

    protected override onBeforeDetach(msg: Message): void {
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
                // Left the bottom — lock auto-scroll and show the button
                this._showScrollButton = true;
                this.setTemporaryScrollLock(true);
            }
            this.update();
        }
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

        const markers = this.chatConversationRailService.fitMarkers(this.railMarkers, this.getRailCapacity());
        const dimmedMarkerIds = new Set(markers.filter(marker => this.isMessageCollapsed(marker.nodeId)).map(marker => marker.id));

        const hasMessages = CompositeTreeNode.is(model.root) && model.root.children?.length > 0;
        const showRail = hasMessages && this.conversationCanScroll
            && this.chatViewPreferences[CHAT_VIEW_CONVERSATION_OVERVIEW_ENABLED];

        return <React.Fragment>
            {hasMessages ? super.renderTree(model) : this.renderWelcomeMessage()}
            {showRail
                && <ChatConversationRail
                    markers={markers}
                    dimmedMarkerIds={dimmedMarkerIds}
                    onReveal={this.revealRailMarker}
                    getPreview={this.getRailMarkerPreview}
                    hoverService={this.hoverService}
                    getActiveRequestIds={this.getActiveRailRequestIds}
                    onDidChangeActiveRequestIds={this.onDidChangeActiveRailRequestIdsEmitter.event}
                />}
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
            chatModel.getBranches().forEach(branch => {
                const request = branch.get();
                nodes.push(this.mapRequestToNode(branch));
                nodes.push(this.mapResponseToNode(request.response));
            });
            this.model.root.children = nodes;
            this.railChatModel = chatModel;
            this.railMarkers = this.chatConversationRailService.getMarkers(chatModel);
            this.model.refresh();
        }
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
        const ariaLabel = isRequestNode(node)
            ? nls.localize('theia/ai/chat-ui/yourMessage', 'Your message')
            : nls.localize('theia/ai/chat-ui/responseFrom', 'Response from {0}', this.getAgentLabel(node));
        return <React.Fragment key={node.id}>
            <div
                className='theia-ChatNode'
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
                    // The same icon and color as the marker of the conversation rail and the session view use for a session that waits for the user.
                    <span className='theia-ChatContentInProgress waiting' role='status' aria-live='polite'>
                        <span className={codicon('bell')} aria-hidden={true}></span>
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

    /** Whether the message of the node with the given id is collapsed. */
    protected isMessageCollapsed(nodeId: string): boolean {
        const node = this.rows.get(nodeId)?.node;
        return !!node && (isRequestNode(node) || isResponseNode(node)) && this.isCollapsed(node);
    }

    protected toggleCollapsed(node: RequestNode | ResponseNode): void {
        if (!this.canCollapse(node)) {
            return;
        }
        if (this.collapsedNodeIds.delete(node.id)) {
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

    protected revealRailMarker = (marker: ChatConversationRailMarker): void => {
        const row = this.rows.get(marker.nodeId);
        if (!row) {
            return;
        }
        if (marker.contentIndex === undefined) {
            this.view?.list?.scrollToIndex({ index: row.index, align: 'start' });
            return;
        }
        this.revealResponsePart(row, marker.contentIndex);
    };

    /**
     * Reveals a part of a response: expands the response when it is collapsed, mounts its row via virtuoso when
     * it is not rendered yet, then scrolls the part itself into view (a response can be taller than the viewport).
     */
    protected revealResponsePart(row: TreeWidget.NodeRow, contentIndex: number): void {
        const nodeId = row.node.id;
        this.expandMessage(row.node);
        this.whenRowRendered(row, 'start', ChatViewTreeWidget.REVEAL_MAX_FRAMES, () => !!this.findResponsePartElement(nodeId, contentIndex), () => {
            const part = this.findResponsePartElement(nodeId, contentIndex);
            if (part) {
                this.scrollResponsePartToTop(part);
            } else {
                this.view?.list?.scrollToIndex({ index: row.index, align: 'start' });
            }
        });
    }

    /** The element rendering the part of the response at the given index, or `undefined` when it is not mounted. */
    protected findResponsePartElement(nodeId: string, contentIndex: number): HTMLElement | undefined {
        // Only the row's own parts: a delegated sub-chat renders another response node inside a content element.
        return this.findHighlighter.findRow(this.node, nodeId)
            ?.querySelectorAll<HTMLElement>(':scope > .theia-ResponseNode > .theia-ResponseNode-Content')[contentIndex];
    }

    /** Scrolls the conversation so that the given part of a response starts right below the pinned header of its message. */
    protected scrollResponsePartToTop(part: HTMLElement): void {
        const scroller = this.getConversationScroller();
        if (!scroller) {
            return;
        }
        const header = part.closest('.theia-ChatNode')?.querySelector<HTMLElement>(':scope > .theia-ChatNodeHeader');
        const offset = part.getBoundingClientRect().top - scroller.getBoundingClientRect().top - (header?.offsetHeight ?? 0);
        scroller.scrollTop = Math.max(0, Math.min(scroller.scrollTop + offset, scroller.scrollHeight - scroller.clientHeight));
    }

    protected getAgentLabel(node: RequestNode | ResponseNode): string {
        if (isRequestNode(node)) {
            // TODO find user name
            return nls.localize('theia/ai/chat-ui/chat-view-tree-widget/you', 'You');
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

    // The rail handles its own keys: without these overrides the tree would take the focus on the arrow keys
    // and keep the Enter key from activating the focused marker.
    protected override handleUp(event: KeyboardEvent): boolean {
        if (this.isRailEvent(event)) {
            return false;
        }
        super.handleUp(event);
        return true;
    }

    protected override handleDown(event: KeyboardEvent): boolean {
        if (this.isRailEvent(event)) {
            return false;
        }
        super.handleDown(event);
        return true;
    }

    protected override handleEnter(event: KeyboardEvent): boolean {
        if (this.isRailEvent(event)) {
            return false;
        }
        super.handleEnter(event);
        return true;
    }

    protected isRailEvent(event: KeyboardEvent): boolean {
        return !!(event.target as Partial<Element> | undefined)?.closest?.('.theia-ChatConversationRail');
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
