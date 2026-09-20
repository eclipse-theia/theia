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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }

import { expect } from 'chai';
import * as sinon from 'sinon';
import { RecursivePartial } from '@theia/core/lib/common';
import { TabBar, Widget } from '@theia/core/lib/browser';
import { EditorManager } from './editor-manager.js';
import { EditorWidget } from './editor-widget.js';
import { Position, Range } from './editor.js';

disableJSDOM();

class TestEditorManager extends EditorManager {
    override getSelection(widget: EditorWidget, selection: RecursivePartial<Range>): Range | Position | undefined {
        return super.getSelection(widget, selection);
    }

    setRecentlyVisibleEditors(editors: EditorWidget[]): void {
        this.recentlyVisibleEditors.splice(0, this.recentlyVisibleEditors.length, ...editors);
    }

    removeEditor(widget: EditorWidget): void {
        this.removeRecentlyVisible(widget, true);
    }
}

describe('EditorManager', () => {

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    describe('#getSelection', () => {

        const lines = ['first', 'second line', ''];
        const widget = {
            editor: {
                document: {
                    // like a Monaco text model: 1-based line number and column
                    getLineMaxColumn: (lineNumber: number) => {
                        if (lineNumber < 1 || lineNumber > lines.length) {
                            throw new Error('Illegal value for lineNumber');
                        }
                        return lines[lineNumber - 1].length + 1;
                    }
                }
            }
        } as unknown as EditorWidget;
        const manager = new TestEditorManager();

        it('should select the beginning of the first line if the selection has no character', () => {
            expect(manager.getSelection(widget, { start: { line: 0 } })).to.deep.equal({ line: 0, character: 0 });
        });

        it('should select the beginning of another line if the selection has no character', () => {
            expect(manager.getSelection(widget, { start: { line: 1 } })).to.deep.equal({ line: 1, character: 0 });
        });

        it('should end a range at the beginning of its last line if the end has no character', () => {
            expect(manager.getSelection(widget, { start: { line: 0 }, end: { line: 1 } })).to.deep.equal({
                start: { line: 0, character: 0 },
                end: { line: 1, character: 0 }
            });
        });

        it('should keep the character of the end of a range', () => {
            expect(manager.getSelection(widget, { start: { line: 0 }, end: { line: 1, character: 4 } })).to.deep.equal({
                start: { line: 0, character: 0 },
                end: { line: 1, character: 4 }
            });
        });
    });

    describe('recently used editor navigation', () => {
        function createEditor(id: string, disposed = false): EditorWidget {
            const widget = Object.create(EditorWidget.prototype) as EditorWidget;
            Object.defineProperties(widget, {
                id: { value: id },
                title: { value: { owner: widget } },
                isDisposed: { value: disposed, writable: true },
                contains: { value: (other: Widget) => other === widget }
            });
            return widget;
        }

        function createWrapper(editor: EditorWidget): Widget {
            return {
                contains: (other: Widget) => other === editor
            } as unknown as Widget;
        }

        interface NavigationTestContext {
            manager: TestEditorManager;
            activate: (id: string) => Promise<EditorWidget | undefined>;
            activateWidget: sinon.SinonStub;
        }

        function setup(groups: EditorWidget[][], recent: EditorWidget[], initialOwner: Widget | undefined, initialGroup = 0): NavigationTestContext {
            const manager = new TestEditorManager();
            let activeGroup = initialGroup;
            let currentOwner = initialOwner;
            const tabBars = groups.map(() => ({} as TabBar<Widget>));
            tabBars.forEach((tabBar, index) => Object.defineProperty(tabBar, 'currentTitle', {
                get: () => index === activeGroup && currentOwner ? { owner: currentOwner } : undefined
            }));

            const activate = async (id: string): Promise<EditorWidget | undefined> => {
                const groupIndex = groups.findIndex(group => group.some(widget => widget.id === id));
                const target = groupIndex < 0 ? undefined : groups[groupIndex].find(widget => widget.id === id);
                if (!target || target.isDisposed) {
                    return undefined;
                }
                activeGroup = groupIndex;
                currentOwner = target;
                manager.setRecentlyVisibleEditors([
                    target,
                    ...manager.getRecentlyVisibleEditors().filter(widget => widget !== target)
                ]);
                return target;
            };
            const activateWidget = sinon.stub().callsFake(activate);
            const shell = {
                get currentTabBar(): TabBar<Widget> | undefined {
                    return tabBars[activeGroup];
                },
                get currentWidget(): Widget | undefined {
                    return currentOwner;
                },
                getTabBarFor: (widget: Widget): TabBar<Widget> | undefined => {
                    const groupIndex = groups.findIndex(group => group.includes(widget as EditorWidget));
                    return groupIndex < 0 ? undefined : tabBars[groupIndex];
                },
                activateWidget
            };
            Object.assign(manager, {
                shell,
                widgetManager: { getWidgets: () => groups.flat() }
            });
            manager.setRecentlyVisibleEditors(recent);
            return { manager, activate, activateWidget };
        }

        it('returns a copy of the recently visible editor history', () => {
            const manager = new TestEditorManager();
            const first = createEditor('a');
            const second = createEditor('b');
            manager.setRecentlyVisibleEditors([first, second]);

            const snapshot = manager.getRecentlyVisibleEditors();
            expect(snapshot).to.deep.equal([first, second]);
            (snapshot as EditorWidget[]).length = 0;
            expect(manager.getRecentlyVisibleEditors()).to.deep.equal([first, second]);
        });

        it('cycles in both directions while activations update the history', async () => {
            const a = createEditor('a');
            const b = createEditor('b');
            const c = createEditor('c');
            const { manager, activateWidget } = setup([[a, b, c]], [a, b, c], a);

            expect(await manager.openNextRecentlyUsedEditorInGroup()).to.be.true;
            expect(await manager.openNextRecentlyUsedEditorInGroup()).to.be.true;
            expect(await manager.openNextRecentlyUsedEditorInGroup()).to.be.true;
            expect(await manager.openPreviousRecentlyUsedEditorInGroup()).to.be.true;

            expect(activateWidget.args.map(call => call[0])).to.deep.equal(['b', 'c', 'a', 'c']);
        });

        it('uses only the current group and finds editors contained by wrapper titles', async () => {
            const a = createEditor('a');
            const b = createEditor('b');
            const other = createEditor('other');
            const { manager, activateWidget } = setup([[a, b], [other]], [a, other, b], createWrapper(a));

            expect(await manager.openNextRecentlyUsedEditorInGroup()).to.be.true;
            expect(activateWidget.calledOnceWithExactly('b')).to.be.true;
        });

        it('starts a fresh navigation path after an ordinary activation', async () => {
            const a = createEditor('a');
            const b = createEditor('b');
            const c = createEditor('c');
            const { manager, activate, activateWidget } = setup([[a, b, c]], [a, b, c], a);

            await manager.openNextRecentlyUsedEditorInGroup();
            await activate('c');
            await manager.openNextRecentlyUsedEditorInGroup();

            expect(activateWidget.args.map(call => call[0])).to.deep.equal(['b', 'b']);
        });

        it('drops the navigation snapshot when an editor is disposed', async () => {
            const a = createEditor('a');
            const b = createEditor('b');
            const c = createEditor('c');
            const { manager, activateWidget } = setup([[a, b, c]], [a, b, c], a);

            await manager.openNextRecentlyUsedEditorInGroup();
            Object.assign(c, { isDisposed: true });
            manager.removeEditor(c);
            expect(await manager.openNextRecentlyUsedEditorInGroup()).to.be.true;

            expect(activateWidget.args.map(call => call[0])).to.deep.equal(['b', 'a']);
        });

        it('does not navigate with fewer than two eligible editors', async () => {
            const a = createEditor('a');
            const disposed = createEditor('disposed', true);
            const { manager, activateWidget } = setup([[a, disposed]], [a, disposed], a);

            expect(manager.canOpenRecentlyUsedEditorInGroup()).to.be.false;
            expect(await manager.openNextRecentlyUsedEditorInGroup()).to.be.false;
            expect(activateWidget.called).to.be.false;
        });
    });
});
