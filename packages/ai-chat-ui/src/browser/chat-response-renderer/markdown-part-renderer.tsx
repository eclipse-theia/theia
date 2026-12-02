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

import { ChatResponsePartRenderer } from '../chat-response-part-renderer.js';
import { inject, injectable } from '@theia/core/shared/inversify';
import {
    ChatResponseContent,
    InformationalChatResponseContent,
    MarkdownChatResponseContent,
} from '@theia/ai-chat/lib/common';
import { ReactNode, useEffect, useRef } from '@theia/core/shared/react';
import * as React from '@theia/core/shared/react';
import markdownit from '@theia/core/shared/markdown-it';
import * as markdownitemoji from '@theia/core/shared/markdown-it-emoji';
import * as DOMPurify from '@theia/core/shared/dompurify';
import { MarkdownString } from '@theia/core/lib/common/markdown-rendering';
import { OpenerService, open } from '@theia/core/lib/browser';
import { nls, URI } from '@theia/core';
import {
    blockExternalResources,
    BLOCKED_RESOURCE_ALLOW_CLASS,
    BLOCKED_RESOURCE_CLASS,
    BLOCKED_RESOURCE_WRAPPER_CLASS,
    restoreBlockedResource
} from './block-external-resources.js';

/**
 * Marks an element that shows the content of an imported chat. Links inside it that would run a command are not opened.
 */
export const IMPORTED_CHAT_CONTENT_CLASS = 'theia-imported-chat-content';

const COMMAND_SCHEME = 'command';

/** Whether the link runs a command. A link that cannot be parsed is not opened as a command either. */
function isCommandLink(href: string): boolean {
    try {
        return new URI(href).scheme.toLowerCase() === COMMAND_SCHEME;
    } catch {
        return false;
    }
}

export interface MarkdownRenderProps {
    text: string | MarkdownString;
    openerService: OpenerService;
    className?: string;
}

/**
 * Renders the given markdown via {@link useMarkdownRendering} into a `<div>`.
 * Shared component for use across chat response renderers.
 */
export const MarkdownRender: React.FC<MarkdownRenderProps> = ({ text, openerService, className }) => {
    const ref = useMarkdownRendering(text, openerService);
    return <div className={className} ref={ref}></div>;
};

@injectable()
export class MarkdownPartRenderer implements ChatResponsePartRenderer<MarkdownChatResponseContent | InformationalChatResponseContent> {
    @inject(OpenerService) protected readonly openerService: OpenerService;
    protected readonly markdownIt = markdownit().use(markdownitemoji.full);
    canHandle(response: ChatResponseContent): number {
        if (MarkdownChatResponseContent.is(response)) {
            return 10;
        }
        if (InformationalChatResponseContent.is(response)) {
            return 10;
        }
        return -1;
    }
    render(response: MarkdownChatResponseContent | InformationalChatResponseContent): ReactNode {
        // TODO let the user configure whether they want to see informational content
        if (InformationalChatResponseContent.is(response)) {
            // null is valid in React
            // eslint-disable-next-line no-null/no-null
            return null;
        }

        return <MarkdownRender text={response.content} openerService={this.openerService} />;
    }
}

export namespace MarkdownRendering {
    /**
     * Renders markdown into a detached fragment, exactly as {@link useMarkdownRendering} does before mounting it.
     * Also used to read the rendered text of markdown that is not mounted, e.g. to search a chat session.
     */
    export function renderToFragment(markdown: string, skipSurroundingParagraph: boolean = false, blockExternalResourceLoading: boolean = true): DocumentFragment {
        const markdownIt = markdownit({ html: true }).use(markdownitemoji.full);
        const template = document.createElement('template');

        // markdownIt always puts the content in a paragraph element, so we remove it if we don't want that
        const html = skipSurroundingParagraph ? markdownIt.render(markdown).replace(/^<p>|<\/p>|<p><\/p>$/g, '') : markdownIt.render(markdown);

        template.innerHTML = DOMPurify.sanitize(html, {
            // DOMPurify usually strips non http(s) links from hrefs
            // but we want to allow them (see handleClick via OpenerService in useMarkdownRendering)
            ALLOW_UNKNOWN_PROTOCOLS: true,
            ADD_TAGS: ['iframe', 'frame'],
            ADD_ATTR: ['src', 'srcset', 'srcdoc', 'poster', 'href', 'xlink:href', 'data']
        });
        // Active embedded content is always blocked; trusted content (blockExternalResourceLoading=false)
        // still renders its external URL resources directly.
        blockExternalResources(template.content, blockExternalResourceLoading);
        return template.content;
    }

    /** Prepares the text of a chat request text part for inline rendering. */
    export function prepareRequestText(text: string): string {
        return text
            .replace(/^[\r\n]+|[\r\n]+$/g, '') // remove excessive new lines
            .replace(/(^ )/g, '&nbsp;'); // enforce keeping space before
    }
}

export interface DeclaredEventsEventListenerObject extends EventListenerObject {
    handledEvents?: (keyof HTMLElementEventMap)[];
}

/**
 * This hook uses markdown-it directly to render markdown.
 * The reason to use markdown-it directly is that the MarkdownRenderer is
 * overridden by theia with a monaco version. This monaco version strips all html
 * tags from the markdown with empty content. This leads to unexpected behavior when
 * rendering markdown with html tags.
 *
 * Moreover, we want to intercept link clicks to use the Theia OpenerService instead of the default browser behavior.
 *
 * @param markdown the string to render as markdown
 * @param skipSurroundingParagraph whether to remove a surrounding paragraph element (default: false)
 * @param openerService the service to handle link opening
 * @param eventHandler `handleEvent` will be called by default for `click` events and additionally
 * for all events enumerated in {@link DeclaredEventsEventListenerObject.handledEvents}. If `handleEvent` returns `true`,
 * no additional handlers will be run for the event.
 * @param blockExternalResourceLoading whether external URL resources should be blocked until explicitly allowed (default: true).
 * Trusted content authored by the user (e.g. their own chat requests) can pass `false` to render such resources directly.
 * Active embedded content (iframes, frames, objects, embeds) is always blocked regardless of this flag.
 * @returns the ref to use in an element to render the markdown
 */
export const useMarkdownRendering = (
    markdown: string | MarkdownString,
    openerService: OpenerService,
    skipSurroundingParagraph: boolean = false,
    eventHandler?: DeclaredEventsEventListenerObject,
    blockExternalResourceLoading: boolean = true
) => {
    // null is valid in React
    // eslint-disable-next-line no-null/no-null
    const ref = useRef<HTMLDivElement | null>(null);
    const markdownString = typeof markdown === 'string' ? markdown : markdown.value;
    useEffect(() => {
        const host = document.createElement('div');
        host.appendChild(MarkdownRendering.renderToFragment(markdownString, skipSurroundingParagraph, blockExternalResourceLoading));
        while (ref?.current?.firstChild) {
            ref.current.removeChild(ref.current.firstChild);
        }
        ref?.current?.appendChild(host);
        const inImportedChat = !!ref.current?.closest(`.${IMPORTED_CHAT_CONTENT_CLASS}`);
        if (inImportedChat) {
            host.querySelectorAll('a[href]').forEach(anchor => {
                if (isCommandLink(anchor.getAttribute('href')!)) {
                    anchor.setAttribute('title', nls.localize('theia/ai/chat-ui/command-part-renderer/importedCommandDisabled', 'Commands of imported chats cannot be run.'));
                }
            });
        }

        // intercept link clicks to use the Theia OpenerService instead of the default browser behavior
        const handleClick = (event: MouseEvent) => {
            let target = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : undefined;
            const allowButton = target?.closest(`.${BLOCKED_RESOURCE_ALLOW_CLASS}`);
            if (allowButton) {
                const placeholder = allowButton.closest(`.${BLOCKED_RESOURCE_CLASS}`);
                const restored = placeholder ? restoreBlockedResource(placeholder) : undefined;
                if (placeholder && restored) {
                    const wrapper = placeholder.parentElement?.classList.contains(BLOCKED_RESOURCE_WRAPPER_CLASS)
                        ? placeholder.parentElement
                        : undefined;
                    if (wrapper) {
                        wrapper.replaceWith(restored);
                    } else {
                        placeholder.replaceWith(restored);
                    }
                }
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            if ((eventHandler?.handleEvent(event) as unknown) === true) { return; }
            // SVG anchors keep their lower-case tag name, so normalize before comparing
            while (target && target.tagName.toUpperCase() !== 'A') {
                target = target.parentElement ?? undefined;
            }
            if (target && target.tagName.toUpperCase() === 'A') {
                const href = target.getAttribute('href') ?? target.getAttribute('xlink:href');
                if (href) {
                    // The content of an imported chat comes from a file, so its command links are not run.
                    if (isCommandLink(href) && ref.current?.closest(`.${IMPORTED_CHAT_CONTENT_CLASS}`)) {
                        event.preventDefault();
                        return;
                    }
                    open(openerService, new URI(href));
                    event.preventDefault();
                }
            }
        };

        ref?.current?.addEventListener('click', handleClick);
        eventHandler?.handledEvents?.forEach(eventType => eventType !== 'click' && ref?.current?.addEventListener(eventType, eventHandler));
        return () => {
            ref.current?.removeEventListener('click', handleClick);
            eventHandler?.handledEvents?.forEach(eventType => eventType !== 'click' && ref?.current?.removeEventListener(eventType, eventHandler));
        };
    }, [markdownString, skipSurroundingParagraph, openerService, blockExternalResourceLoading]);

    return ref;
};
