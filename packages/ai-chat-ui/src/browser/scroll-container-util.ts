// *****************************************************************************
// Copyright (C) 2026 Safi Seid-Ahmad, K2view and others.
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

/**
 * The closest scroll container of `from`, starting at `from` itself: an element that scrolls vertically and has
 * something to scroll. With a `root`, the search never leaves it.
 */
export function findScrollContainer(from: Element, root?: HTMLElement): HTMLElement | undefined {
    let element: HTMLElement | undefined = from instanceof HTMLElement ? from : from.parentElement ?? undefined;
    while (element && (!root || root === element || root.contains(element))) {
        const overflowY = element.ownerDocument.defaultView?.getComputedStyle(element).overflowY;
        if ((overflowY === 'auto' || overflowY === 'scroll') && element.scrollHeight > element.clientHeight) {
            return element;
        }
        element = element.parentElement ?? undefined;
    }
    return undefined;
}
