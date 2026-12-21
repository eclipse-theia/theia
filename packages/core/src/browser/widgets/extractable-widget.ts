// *****************************************************************************
// Copyright (C) 2022 STMicroelectronics, Ericsson, ARM, EclipseSource and others.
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

import { ApplicationShell } from '../shell/index.js';
import { Widget } from './widget.js';

/**
 * A contract for widgets that are extractable to a secondary window.
 *
 * Extractable widgets should implement `onActivateRequest` and ensure that a DOM element
 * within the widget accepts focus. Failing to do so may cause keybinding issues when
 * switching between windows. See `SampleExtractableView` in `examples/api-samples`
 * for a reference implementation.
 */
export interface ExtractableWidget extends Widget {
    /** Set to `true` to mark the widget to be extractable. */
    isExtractable: boolean;
    /**
     * The secondary window that the window was extracted to or `undefined` if it is not yet extracted.
     * The widget is updated after it has been moved to another window, so that it can render for the new value.
     */
    secondaryWindow: Window | undefined;
    /** Stores the area which contained the widget before being extracted. This is undefined if the widget wasn't extracted or if the area could not be determined */
    previousArea?: ApplicationShell.Area;
}

export namespace ExtractableWidget {
    export function is(widget: unknown): widget is ExtractableWidget {
        return widget instanceof Widget && 'isExtractable' in widget && (widget as ExtractableWidget).isExtractable === true;
    }
}
