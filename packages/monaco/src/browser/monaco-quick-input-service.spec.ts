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

// @lumino/dragdrop (pulled in transitively) extends the DragEvent DOM global at
// module load, which JSDOM does not provide; stub it so the import succeeds.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
if (!(global as any).DragEvent) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (global as any).DragEvent = class DragEvent extends (global as any).Event { };
}

import { expect } from 'chai';
import * as sinon from 'sinon';
import { getColorRegistry } from '@theia/monaco-editor-core/esm/vs/platform/theme/common/colorRegistry.js';
import { ItemActivation } from '@theia/monaco-editor-core/esm/vs/platform/quickinput/common/quickInput.js';
import { QuickPick as MonacoQuickPickController } from '@theia/monaco-editor-core/esm/vs/platform/quickinput/browser/quickInput.js';
import { KeySequence } from '@theia/core/lib/common/keys';
import { MonacoQuickInputImplementation, MonacoQuickInputService } from './monaco-quick-input-service.js';
import { MonacoResolvedKeybinding } from './monaco-resolved-keybinding.js';

disableJSDOM();

/**
 * The quick input styles mirror VS Code's, referencing theme colors by id. Each
 * id is turned into a `var(--theia-<id>)` CSS custom property; a mis-cased or
 * misspelled id yields an undefined variable, silently breaking the styling
 * (e.g. the Command Palette hover highlight). This test guards against such
 * typos by checking every referenced color id against the registered colors.
 */
describe('MonacoQuickInputImplementation styles', () => {

    before(() => disableJSDOM = enableJSDOM());
    after(() => disableJSDOM());

    it('should only reference registered color ids', () => {
        const registeredIds = new Set(getColorRegistry().getColors().map(color => color.id));

        // Mirror ColorRegistry.toCssVariableName without the full DI graph.
        const colorRegistry = { toCssVariableName: (id: string) => `--theia-${id.replace(/\./g, '-')}` };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const instance: any = Object.create(MonacoQuickInputImplementation.prototype);
        instance.colorRegistry = colorRegistry;
        const styles = instance.computeStyles();

        const referencedIds = new Set<string>();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const collect = (value: any): void => {
            if (typeof value === 'string') {
                const match = /^var\(--theia-(.+)\)$/.exec(value);
                if (match) {
                    // No registered color id contains a dash, so dashes were dots.
                    referencedIds.add(match[1].replace(/-/g, '.'));
                }
            } else if (value && typeof value === 'object') {
                Object.values(value).forEach(collect);
            }
        };
        collect(styles);

        const unregistered = [...referencedIds].filter(id => !registeredIds.has(id)).sort();
        expect(unregistered, `Unregistered color ids referenced by computeStyles: ${unregistered.join(', ')}`).to.be.empty;
    });
});

describe('MonacoQuickInputImplementation quick navigation', () => {
    interface QuickNavigationTestContext {
        instance: MonacoQuickInputImplementation;
        navigate: sinon.SinonStub;
        show: sinon.SinonStub;
    }

    function createImplementation(visible: boolean, value: string): QuickNavigationTestContext {
        const instance = Object.create(MonacoQuickInputImplementation.prototype) as MonacoQuickInputImplementation;
        const currentQuickInput = Object.create(MonacoQuickPickController.prototype) as { value: string };
        Object.defineProperty(currentQuickInput, 'value', { value });
        const navigate = sinon.stub();
        const show = sinon.stub();
        Object.assign(instance, {
            controller: { currentQuickInput, isVisible: () => visible, navigate },
            quickAccess: { show }
        });
        return { instance, navigate, show };
    }

    it('navigates a visible picker with the same prefix', () => {
        const { instance, navigate, show } = createImplementation(true, 'edt active ');
        const quickNavigateConfiguration = { keybindings: [] };

        instance.open('edt active ', { quickNavigateConfiguration, navigateNext: false });

        expect(navigate.calledOnceWithExactly(false, quickNavigateConfiguration)).to.be.true;
        expect(show.called).to.be.false;
    });

    it('shows the provider when the visible picker has another prefix', () => {
        const { instance, navigate, show } = createImplementation(true, 'edt other ');

        instance.open('edt active ', { quickNavigateConfiguration: { keybindings: [] } });

        expect(show.calledOnce).to.be.true;
        expect(navigate.called).to.be.false;
    });

    it('shows the provider when no picker is visible', () => {
        const { instance, navigate, show } = createImplementation(false, 'edt active ');

        instance.open('edt active ', { quickNavigateConfiguration: { keybindings: [] } });

        expect(show.calledOnce).to.be.true;
        expect(navigate.called).to.be.false;
    });
});

describe('MonacoQuickInputService quick navigation options', () => {
    it('converts key sequences and item activation options', () => {
        const instance = Object.create(MonacoQuickInputService.prototype) as MonacoQuickInputService;
        const open = sinon.stub();
        Object.assign(instance, {
            monacoService: { open },
            keybindingRegistry: {
                componentsForKeyCode: () => ['Tab'],
                displaysShift: () => false
            }
        });

        instance.open('edt active ', {
            quickNavigate: { keybindings: [KeySequence.parse('ctrl+tab')] },
            itemActivation: 'last',
            navigateNext: false
        });

        const options = open.firstCall.args[1];
        expect(options.navigateNext).to.be.false;
        expect(options.itemActivation).to.equal(ItemActivation.LAST);
        expect(options.quickNavigateConfiguration.keybindings[0]).to.be.instanceOf(MonacoResolvedKeybinding);
        expect(options.quickNavigateConfiguration.keybindings[0].getChords()[0].ctrlKey).to.be.true;
    });
});
