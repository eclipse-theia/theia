// *****************************************************************************
// Copyright (C) 2026 EclipseSource and others.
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

import { HoverService } from '@theia/core/lib/browser';
import * as React from '@theia/core/shared/react';

import '../../../src/browser/view/sample-pointer-hover.css';

const HOVER_ID = 'sample-pointer-hover';

export interface SamplePointerHoverProps {
    hoverService: HoverService;
}

/**
 * Demonstrates a hover at the mouse pointer: requested again on every mouse move with the same `id`, it follows the
 * pointer, waiting to be shown and once shown, and is updated in place rather than rendered again.
 */
export const SamplePointerHover = ({ hoverService }: SamplePointerHoverProps): React.ReactElement => {
    const handleMouseMove = React.useCallback((event: React.MouseEvent<HTMLDivElement>) => {
        const area = event.currentTarget;
        const bounds = area.getBoundingClientRect();
        hoverService.requestHover({
            id: HOVER_ID,
            target: area,
            position: 'cursor',
            pointer: event,
            content: `x: ${Math.round(event.clientX - bounds.left)}, y: ${Math.round(event.clientY - bounds.top)}`
        });
    }, [hoverService]);
    return (
        <div className='sample-pointer-hover'>
            <h3>Hover at the Pointer</h3>
            <p>
                Move the mouse over the area below: after the hover delay, a hover shows the pointer&apos;s position in the
                area and follows the pointer without flickering. Near the edges of the window it moves to the other side of
                the pointer. It goes away when the pointer leaves the area, here as in a secondary window.
            </p>
            <div className='sample-pointer-hover-area' onMouseMove={handleMouseMove} />
        </div>
    );
};
