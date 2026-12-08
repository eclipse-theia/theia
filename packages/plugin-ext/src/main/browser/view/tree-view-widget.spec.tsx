// *****************************************************************************
// Copyright (C) 2026 Shubham Ranjan and others.
//
// This program and the accompanying materials are made available under the
// terms of the Eclipse Public License v. 2.0 which is available at
// http://www.eclipse.org/legal/epl-2.0.
//
// SPDX-License-Identifier: EPL-2.0 OR GPL-2.0-only WITH Classpath-exception-2.0
// *****************************************************************************

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
const disableJSDOM = enableJSDOM();

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import { expect } from 'chai';
import * as React from '@theia/core/shared/react';
import { CommandMenu } from '@theia/core/lib/common/menu';
import { TreeViewWidget } from './tree-view-widget.js';

disableJSDOM();

describe('TreeViewWidget inline commands', () => {
    function render(icon?: string, visible = true, onRun: (...args: unknown[]) => void = () => undefined): React.ReactNode {
        const widget = Object.create(TreeViewWidget.prototype) as TreeViewWidget;
        const action = {
            id: 'refresh', label: 'Refresh', icon,
            isVisible: () => visible,
            run: onRun
        } as unknown as CommandMenu;
        const renderCommand = widget as unknown as {
            renderInlineCommand(action: CommandMenu, index: number, tabbable: boolean, args: unknown[]): React.ReactNode;
        };
        const element = renderCommand.renderInlineCommand(action, 0, true, []);
        return element;
    }

    it('shows the command label as a native button when no icon is provided', () => {
        const element = render();
        expect(React.isValidElement(element)).to.equal(true);
        if (!React.isValidElement(element)) {
            return;
        }
        expect(element.type).to.equal('button');
        const props = element.props as { children: React.ReactNode; title: string; tabIndex: number; type: string };
        expect(props.children).to.equal('Refresh');
        expect(props.title).to.equal('Refresh');
        expect(props.tabIndex).to.equal(0);
        expect(props.type).to.equal('button');
    });

    it('keeps icon commands as icon-only actions', () => {
        const element = render('codicon codicon-refresh');
        expect(React.isValidElement(element)).to.equal(true);
        if (!React.isValidElement(element)) {
            return;
        }
        expect(element.type).to.equal('div');
        const props = element.props as { children?: React.ReactNode; className: string };
        expect(props.children).to.equal(undefined);
        expect(props.className).to.contain('codicon-refresh');
    });

    it('does not show an invisible command even if it has no icon', () => {
        expect(render(undefined, false)).to.equal(false);
    });

    it('runs an iconless command and stops the click from selecting its tree node', () => {
        let invokedWith: unknown[] = [];
        let propagationStopped = false;
        const element = render(undefined, true, (...args) => { invokedWith = args; });
        if (!React.isValidElement(element)) {
            throw new Error('Expected an inline command');
        }
        const props = element.props as { onClick: (event: { stopPropagation: () => void }) => void };
        props.onClick({ stopPropagation: () => { propagationStopped = true; } });
        expect(propagationStopped).to.equal(true);
        expect(invokedWith).to.deep.equal([['view-item-context-menu', 'inline', 'refresh']]);
    });
});
