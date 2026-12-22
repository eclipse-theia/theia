// *****************************************************************************
// Copyright (C) 2017 TypeFox and others.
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

import { injectable, inject, named } from 'inversify';
import { isOSX, isWindows } from '../common/os.js';
import { Emitter, Event } from '../common/event.js';
import { CommandRegistry, Command } from '../common/command.js';
import { Disposable, DisposableCollection } from '../common/disposable.js';
import {
    KeyCode, KeySequence, Key, NormalizedKeyboardInput, normalizeKeyboardInput,
    layoutModifiersIncludeAltGraph, layoutModifiersIncludeShift
} from './keyboard/keys.js';
import { KeyboardLayoutService } from './keyboard/keyboard-layout-service.js';
import { ContributionProvider } from '../common/contribution-provider.js';
import { ILogger } from '../common/logger.js';
import { StatusBarAlignment, StatusBar } from './status-bar/status-bar.js';
import { ContextKeyService } from './context-key-service.js';
import { CorePreferences } from '../common/core-preferences.js';
import * as common from '../common/keybinding.js';
import { nls } from '../common/nls.js';
import { TernarySearchTree } from '../common/ternary-search-tree.js';

export enum KeybindingScope {
    DEFAULT,
    USER,
    WORKSPACE,
    END
}
export namespace KeybindingScope {
    export const length = KeybindingScope.END - KeybindingScope.DEFAULT;
}

/**
 * @deprecated import from `@theia/core/lib/common/keybinding` instead
 */
export type Keybinding = common.Keybinding;
export const Keybinding = common.Keybinding;

/** Selects whether an accelerator describes the authored character or its physical realization. */
export type AcceleratorForm = 'logical' | 'physical';

export interface ResolvedKeybinding extends common.Keybinding {
    /**
     * The KeyboardLayoutService may transform the `keybinding` depending on the
     * user's keyboard layout. This property holds the transformed keybinding that
     * should be used in the UI. The value is undefined if the KeyboardLayoutService
     * has not been called yet to resolve the keybinding.
     */
    resolved?: KeyCode[];
    inactive?: boolean;
    inactiveReason?: string;
}

export interface ScopedKeybinding extends common.Keybinding {
    /** Current keybinding scope */
    scope: KeybindingScope;
}

export const KeybindingContribution = Symbol('KeybindingContribution');
/**
 * Allows extensions to contribute {@link common.Keybinding}s
 */
export interface KeybindingContribution {
    /**
     * Registers keybindings.
     * @param keybindings the keybinding registry.
     */
    registerKeybindings(keybindings: KeybindingRegistry): void;
}

export const KeybindingContext = Symbol('KeybindingContext');
export interface KeybindingContext {
    /**
     * The unique ID of the current context.
     */
    readonly id: string;

    isEnabled(arg: common.Keybinding): boolean;
}
export namespace KeybindingContexts {

    export const NOOP_CONTEXT: KeybindingContext = {
        id: 'noop.keybinding.context',
        isEnabled: () => true
    };

    export const DEFAULT_CONTEXT: KeybindingContext = {
        id: 'default.keybinding.context',
        isEnabled: () => false
    };
}

@injectable()
export class KeybindingRegistry {

    static readonly PASSTHROUGH_PSEUDO_COMMAND = 'passthrough';
    protected keySequenceCandidates: KeySequence[] = [[]];
    /** Whether keyboard shortcut troubleshooting logs are enabled. */
    protected keyboardShortcutsTroubleshooting = false;

    protected readonly contexts: { [id: string]: KeybindingContext } = {};
    protected readonly keymaps: ScopedKeybinding[][] = [...Array(KeybindingScope.length)].map(() => []);

    /**
     * Ternary search tree for efficient keybinding lookup.
     * Maps resolved key sequences to arrays of bindings sorted by scope (highest first).
     */
    protected keybindingTree: TernarySearchTree<KeySequence, KeybindingRegistry.RuntimeKeybinding[]> | undefined;
    protected readonly handledKeyboardEvents = new WeakSet<KeyboardEvent>();
    protected readonly warnedAmbiguousSequences = new Set<string>();

    @inject(CorePreferences)
    protected readonly corePreferences: CorePreferences;

    @inject(KeyboardLayoutService)
    protected readonly keyboardLayoutService: KeyboardLayoutService;

    @inject(ContributionProvider) @named(KeybindingContext)
    protected readonly contextProvider: ContributionProvider<KeybindingContext>;

    @inject(CommandRegistry)
    protected readonly commandRegistry: CommandRegistry;

    @inject(ContributionProvider) @named(KeybindingContribution)
    protected readonly contributions: ContributionProvider<KeybindingContribution>;

    @inject(StatusBar)
    protected readonly statusBar: StatusBar;

    @inject(ILogger) @named('core:KeybindingRegistry')
    protected readonly logger: ILogger;

    @inject(ContextKeyService)
    protected readonly whenContextService: ContextKeyService;

    async onStart(): Promise<void> {
        await this.keyboardLayoutService.initialize();
        this.keyboardLayoutService.onKeyboardLayoutChanged(() => this.invalidateResolvedKeybindings());
        this.corePreferences.onPreferenceChanged(change => {
            if (change.preferenceName === 'keyboard.dispatch') {
                this.invalidateResolvedKeybindings();
            }
        });
        this.registerContext(KeybindingContexts.NOOP_CONTEXT);
        this.registerContext(KeybindingContexts.DEFAULT_CONTEXT);
        this.registerContext(...this.contextProvider.getContributions());
        for (const contribution of this.contributions.getContributions()) {
            contribution.registerKeybindings(this);
        }
    }

    protected keybindingsChanged = new Emitter<void>();

    /**
     * Event that is fired when the resolved keybindings change due to a different keyboard layout
     * or when a new keymap is being set
     */
    get onKeybindingsChanged(): Event<void> {
        return this.keybindingsChanged.event;
    }

    /**
     * Registers the keybinding context arguments into the application. Fails when an already registered
     * context is being registered.
     *
     * @param contexts the keybinding contexts to register into the application.
     */
    protected registerContext(...contexts: KeybindingContext[]): void {
        for (const context of contexts) {
            const { id } = context;
            if (this.contexts[id]) {
                this.logger.error(`A keybinding context with ID ${id} is already registered.`);
            } else {
                this.contexts[id] = context;
            }
        }
    }

    /**
     * Register a default keybinding to the registry.
     *
     * Keybindings registered later have higher priority during evaluation.
     *
     * @param binding the keybinding to be registered
     */
    registerKeybinding(binding: common.Keybinding): Disposable {
        return this.doRegisterKeybinding(binding);
    }

    /**
     * Register multiple default keybindings to the registry
     *
     * @param bindings An array of keybinding to be registered
     */
    registerKeybindings(...bindings: common.Keybinding[]): Disposable {
        return this.doRegisterKeybindings(bindings, KeybindingScope.DEFAULT);
    }

    /**
     * Unregister all keybindings from the registry that are bound to the key of the given keybinding
     *
     * @param binding a keybinding specifying the key to be unregistered
     */
    unregisterKeybinding(binding: common.Keybinding): void;
    /**
     * Unregister all keybindings with the given key from the registry
     *
     * @param key a key to be unregistered
     */
    unregisterKeybinding(key: string): void;
    /**
     * Unregister all existing keybindings for the given command
     * @param command the command to unregister all keybindings for
     */
    unregisterKeybinding(command: Command): void;

    unregisterKeybinding(arg: common.Keybinding | string | Command): void {
        const keymap = this.keymaps[KeybindingScope.DEFAULT];
        const filter = Command.is(arg)
            ? ({ command }: common.Keybinding) => command === arg.id
            : ({ keybinding }: common.Keybinding) => Keybinding.is(arg)
                ? keybinding === arg.keybinding
                : keybinding === arg;
        let removed = false;
        for (const binding of keymap.filter(filter)) {
            const idx = keymap.indexOf(binding);
            if (idx !== -1) {
                keymap.splice(idx, 1);
                removed = true;
            }
        }
        if (removed) {
            this.invalidateKeybindingTree();
        }
    }

    protected doRegisterKeybindings(bindings: common.Keybinding[], scope: KeybindingScope = KeybindingScope.DEFAULT): Disposable {
        const toDispose = new DisposableCollection();
        for (const binding of bindings) {
            toDispose.push(this.doRegisterKeybinding(binding, scope));
        }
        return toDispose;
    }

    protected doRegisterKeybinding(binding: common.Keybinding, scope: KeybindingScope = KeybindingScope.DEFAULT): Disposable {
        try {
            this.resolveKeybinding(binding);
            const scoped = Object.assign(binding, { scope });
            this.insertBindingIntoScope(scoped, scope);
            this.invalidateKeybindingTree();
            return Disposable.create(() => {
                const index = this.keymaps[scope].indexOf(scoped);
                if (index !== -1) {
                    this.keymaps[scope].splice(index, 1);
                    this.invalidateKeybindingTree();
                }
            });
        } catch (error) {
            this.logger.warn(`Could not register keybinding:\n  ${common.Keybinding.stringify(binding)}\n${error}`);
            return Disposable.NULL;
        }
    }

    /**
     * Ensures that keybindings are inserted in order of increasing length of binding to ensure that if a
     * user triggers a short keybinding (e.g. ctrl+k), the UI won't wait for a longer one (e.g. ctrl+k enter)
     */
    protected insertBindingIntoScope(item: common.Keybinding & { scope: KeybindingScope; }, scope: KeybindingScope): void {
        const scopedKeymap = this.keymaps[scope];
        const getNumberOfKeystrokes = (binding: common.Keybinding): number => (binding.keybinding.trim().match(/\s/g)?.length ?? 0) + 1;
        const numberOfKeystrokesInBinding = getNumberOfKeystrokes(item);
        const indexOfFirstItemWithAtLeastAsManyStrokes = scopedKeymap.findIndex(existingBinding => getNumberOfKeystrokes(existingBinding) >= numberOfKeystrokesInBinding);
        if (indexOfFirstItemWithAtLeastAsManyStrokes > -1) {
            scopedKeymap.splice(indexOfFirstItemWithAtLeastAsManyStrokes, 0, item);
        } else {
            scopedKeymap.push(item);
        }
    }

    /**
     * Ensure that the `resolved` property of the given binding is set by calling the KeyboardLayoutService.
     */
    resolveKeybinding(binding: ResolvedKeybinding): KeyCode[] {
        if (!binding.resolved) {
            const sequence = KeySequence.parse(binding.keybinding);
            const resolved = this.corePreferences['keyboard.dispatch'] === 'keyCode'
                ? sequence
                : sequence.map(code => this.keyboardLayoutService.resolveKeyCode(code));
            binding.inactiveReason = this.getInactiveReason(resolved, this.corePreferences['keyboard.dispatch']);
            binding.inactive = binding.inactiveReason !== undefined;
            binding.resolved = resolved;
        }
        return binding.resolved;
    }

    protected getInactiveReason(sequence: KeyCode[], dispatch: 'code' | 'keyCode'): string | undefined {
        if (dispatch === 'keyCode' && sequence.some(code => code.character !== undefined && !code.key)) {
            return nls.localize('theia/core/keybinding/characterRequiresCodeDispatch',
                'Character keybindings require the "keyboard.dispatch" preference to be set to "code".');
        }
        if (sequence.some(code => code.shift && layoutModifiersIncludeAltGraph(code.layoutModifiers)
            && !layoutModifiersIncludeShift(code.layoutModifiers))) {
            return nls.localize('theia/core/keybinding/shiftedAltGraphCharacterUnavailable',
                'The logical character and Shift command modifier cannot be produced together on the current keyboard layout.');
        }
        // On macOS, Option selects the AltGraph layer. On Windows, AltGr is reported as Ctrl+Alt, so both Ctrl and Alt are
        // consumed by the layout layer. Linux keeps Alt and AltGraph distinct.
        const altGraphCodes = isOSX || isWindows ? sequence.filter(code => layoutModifiersIncludeAltGraph(code.layoutModifiers)) : [];
        const consumedModifier = altGraphCodes.some(code => code.alt) ? (isOSX ? 'Option' : 'Alt')
            : isWindows && altGraphCodes.some(code => code.ctrl) ? 'Ctrl' : undefined;
        if (consumedModifier) {
            return nls.localize('theia/core/keybinding/commandModifierAltGraphCharacterUnavailable',
                'The logical character and the {0} command modifier cannot be produced together on the current keyboard layout.',
                consumedModifier);
        }
        if (sequence.some(code => !code.supportedByLayout)) {
            return nls.localize('theia/core/keybinding/unavailableCharacter', 'The key is not available on the current keyboard layout.');
        }
        return undefined;
    }

    /** Return the localized explanation when a binding is inactive on the current layout. */
    getKeybindingInactiveReason(binding: ResolvedKeybinding): string | undefined {
        this.resolveKeybinding(binding);
        return binding.inactiveReason;
    }

    /** Return whether a binding is inactive on the current keyboard layout. */
    isKeybindingInactive(binding: ResolvedKeybinding): boolean {
        this.resolveKeybinding(binding);
        return !!binding.inactive;
    }

    /** Clear cached resolutions, invalidate the lookup tree, and notify listeners. */
    protected invalidateResolvedKeybindings(): void {
        this.clearResolvedKeybindings();
        this.invalidateKeybindingTree();
        this.keybindingsChanged.fire(undefined);
    }

    /**
     * Clear all `resolved` properties of registered keybindings so the keyboard layout service resolves them again.
     */
    protected clearResolvedKeybindings(): void {
        for (let i = KeybindingScope.DEFAULT; i < KeybindingScope.END; i++) {
            const bindings = this.keymaps[i];
            for (let j = 0; j < bindings.length; j++) {
                const binding = bindings[j] as ResolvedKeybinding;
                binding.resolved = undefined;
                binding.inactive = undefined;
                binding.inactiveReason = undefined;
            }
        }
    }

    /**
     * Invalidates the keybinding tree, causing it to be rebuilt on next access.
     */
    protected invalidateKeybindingTree(): void {
        this.keybindingTree = undefined;
        this.warnedAmbiguousSequences.clear();
    }

    /**
     * Gets or builds the keybinding tree for efficient lookup.
     * The tree maps resolved key sequences to arrays of bindings sorted by scope (highest first).
     */
    protected getKeybindingTree(): TernarySearchTree<KeySequence, KeybindingRegistry.RuntimeKeybinding[]> {
        if (!this.keybindingTree) {
            this.keybindingTree = this.buildKeybindingTree();
        }
        return this.keybindingTree;
    }

    /**
     * Builds a ternary search tree from all registered keybindings for efficient lookup.
     * Bindings are indexed by their resolved key sequence.
     * Bindings are stored in the order they should be checked: highest scope first,
     * and within the same scope, in the order they appear in keymaps (later-registered first).
     */
    protected buildKeybindingTree(): TernarySearchTree<KeySequence, KeybindingRegistry.RuntimeKeybinding[]> {
        const tree = TernarySearchTree.forKeySequences<KeybindingRegistry.RuntimeKeybinding[]>();

        // Process scopes from highest to lowest priority (WORKSPACE > USER > DEFAULT)
        // Within each scope, maintain the keymaps order (later-registered bindings are at the front)
        for (let scope = KeybindingScope.END - 1; scope >= KeybindingScope.DEFAULT; scope--) {
            for (const binding of this.keymaps[scope]) {
                try {
                    const resolved = this.resolveKeybinding(binding);
                    if (this.isKeybindingInactive(binding)) {
                        continue;
                    }
                    const runtime: KeybindingRegistry.RuntimeKeybinding = { binding, sequence: resolved };
                    const existing = tree.get(resolved);
                    if (existing) {
                        existing.push(runtime);
                    } else {
                        tree.set(resolved, [runtime]);
                    }
                } catch (error) {
                    // Skip bindings that can't be resolved
                    this.logger.warn(`Could not resolve keybinding for tree: ${common.Keybinding.stringify(binding)}`);
                }
            }
        }

        return tree;
    }

    /**
     * Checks whether a colliding {@link common.Keybinding} exists in a specific scope.
     * @param binding the keybinding to check
     * @param scope the keybinding scope to check
     * @returns true if there is a colliding keybinding
     */
    containsKeybindingInScope(binding: common.Keybinding, scope = KeybindingScope.USER): boolean {
        const diagnostics = this.getKeybindingCollisionDiagnostics(binding, scope);
        return [diagnostics.authored, diagnostics.layoutDerived].some(result =>
            result.full.length > 0 || result.partial.length > 0 || result.shadow.length > 0);
    }

    /** Return authored, layout-resolved, and shadowing collision diagnostics for a binding. */
    getKeybindingCollisionDiagnostics(binding: common.Keybinding, scope = KeybindingScope.USER): KeybindingRegistry.CollisionDiagnostics {
        const diagnostics: KeybindingRegistry.CollisionDiagnostics = {
            authored: new KeybindingRegistry.KeybindingsResult(),
            layoutDerived: new KeybindingRegistry.KeybindingsResult(),
            shadowedBy: []
        };
        const sequence = this.resolveKeybinding(binding);
        if (this.isKeybindingInactive(binding)) {
            return diagnostics;
        }
        const candidates = this.getUsableBindings(this.keymaps[scope]).filter(candidate => candidate !== binding
            && candidate.context === binding.context && !candidate.when && !binding.when);
        for (const candidate of candidates) {
            const resolved = this.resolveKeybinding(candidate);
            const target = resolved.some(code => code.layoutModifiers !== 'none')
                ? diagnostics.layoutDerived
                : diagnostics.authored;
            target.merge(this.getKeySequenceCollisions([candidate], sequence));
        }
        diagnostics.shadowedBy.push(...this.getShadowingKeybindings(binding, scope));
        return diagnostics;
    }

    /** Return bindings whose command-modifier interpretation takes the keystroke instead of the supplied binding. */
    getShadowingKeybindings(binding: common.Keybinding, scope?: KeybindingScope): ScopedKeybinding[] {
        const sequence = this.resolveKeybinding(binding);
        if (!sequence.some(code => code.layoutModifiers !== 'none')) {
            return [];
        }
        const commandSequence = sequence.map(code => code.layoutModifiers !== 'none' ? new KeyCode({
            key: code.key,
            ctrl: code.ctrl,
            shift: code.shift || layoutModifiersIncludeShift(code.layoutModifiers),
            alt: code.alt || layoutModifiersIncludeAltGraph(code.layoutModifiers),
            meta: code.meta,
            character: code.key?.easyString,
            interpretation: 'commandModifiers'
        }) : code);
        const result: ScopedKeybinding[] = [];
        const matchesContext = (candidate: ScopedKeybinding) => candidate !== binding
            && candidate.context === binding.context && candidate.when === binding.when;
        const firstScope = scope ?? KeybindingScope.END - 1;
        const lastScope = scope ?? KeybindingScope.DEFAULT;
        for (let currentScope = firstScope; currentScope >= lastScope; currentScope--) {
            const collisions = this.getKeySequenceCollisions(this.getUsableBindings(this.keymaps[currentScope]), commandSequence);
            result.push(...collisions.full.filter(matchesContext));
        }
        return result;
    }

    /**
     * Get a user visible representation of a {@link common.Keybinding}.
     * @returns an array of strings representing all elements of the {@link KeySequence} defined by the {@link common.Keybinding}
     * @param keybinding the keybinding
     * @param separator the separator to be used to stringify {@link KeyCode}s that are part of the {@link KeySequence}
     * @param form whether to render logical characters or their physical realization
     */
    acceleratorFor(keybinding: common.Keybinding, separator: string = ' ', asciiOnly = false,
        form: AcceleratorForm = 'logical'): string[] {
        const bindingKeySequence = this.resolveKeybinding(keybinding);
        return this.acceleratorForSequence(bindingKeySequence, separator, asciiOnly, form);
    }

    /**
     * Get a user visible representation of a {@link KeySequence}.
     * @returns an array of strings representing all elements of the {@link KeySequence}
     * @param keySequence the keysequence
     * @param separator the separator to be used to stringify {@link KeyCode}s that are part of the {@link KeySequence}
     * @param form whether to render logical characters or their physical realization
     */
    acceleratorForSequence(keySequence: KeySequence, separator: string = ' ', asciiOnly = false,
        form: AcceleratorForm = 'logical'): string[] {
        return keySequence.map(keyCode => this.acceleratorForKeyCode(keyCode, separator, asciiOnly, form));
    }

    /**
     * Get a user visible representation of a key code (a key with modifiers).
     * @returns a string representing the {@link KeyCode}
     * @param keyCode the keycode
     * @param separator the separator used to separate keys (key and modifiers) in the returning string.
     * Ignored when rendering macOS symbols (i.e. on macOS with `asciiOnly=false`), as the convention is
     * to juxtapose modifier symbols without a separator (e.g. `⌃⌘V`).
     * @param asciiOnly if `true`, no special characters will be substituted into the string returned. Ensures correct keyboard shortcuts in Electron menus.
     * @param form whether to render the logical character or its physical realization
     */
    acceleratorForKeyCode(keyCode: KeyCode, separator: string = ' ', asciiOnly = false,
        form: AcceleratorForm = 'logical'): string {
        const useSymbols = isOSX && !asciiOnly;
        return this.componentsForKeyCode(keyCode, asciiOnly, form).join(useSymbols ? '' : separator);
    }

    componentsForKeyCode(keyCode: KeyCode, asciiOnly = false, form: AcceleratorForm = 'logical'): string[] {
        if (form === 'physical') {
            const physical = new KeyCode({
                key: keyCode.key,
                meta: keyCode.meta,
                ctrl: keyCode.ctrl,
                alt: keyCode.alt,
                shift: keyCode.shift || layoutModifiersIncludeShift(keyCode.layoutModifiers)
            });
            const result = this.componentsForKeyCode(physical, asciiOnly);
            if (layoutModifiersIncludeAltGraph(keyCode.layoutModifiers)) {
                const layoutModifier = isOSX ? (asciiOnly ? 'Option' : '⌥') : 'AltGr';
                const keyIndex = result.length - (physical.key ? 1 : 0);
                if (!(isOSX && keyCode.alt)) {
                    result.splice(keyIndex, 0, layoutModifier);
                }
            }
            return result;
        }
        const keyCodeResult = [];
        const useSymbols = isOSX && !asciiOnly;
        if (keyCode.meta && isOSX) {
            keyCodeResult.push(useSymbols ? '⌘' : 'Cmd');
        }
        if (keyCode.ctrl) {
            keyCodeResult.push(useSymbols ? '⌃' : 'Ctrl');
        }
        if (keyCode.alt) {
            keyCodeResult.push(useSymbols ? '⌥' : 'Alt');
        }
        if (this.displaysShift(keyCode)) {
            keyCodeResult.push(useSymbols ? '⇧' : 'Shift');
        }
        if (keyCode.character) {
            keyCodeResult.push(this.acceleratorForCharacter(keyCode.character));
        } else if (keyCode.key) {
            keyCodeResult.push(this.acceleratorForKey(keyCode.key, asciiOnly));
        }
        return keyCodeResult;
    }

    /**
     * Whether the logical label of a key code shows Shift: when Shift is a command modifier or produces an uppercase letter.
     * Shift that only selects a layout layer for other characters (e.g. `/` on German layouts) is not shown.
     */
    displaysShift(keyCode: KeyCode): boolean {
        return keyCode.shift || layoutModifiersIncludeShift(keyCode.layoutModifiers) && !!keyCode.character && /^[A-Z]$/.test(keyCode.character);
    }

    protected acceleratorForCharacter(character: string): string {
        return /^[a-z]$/i.test(character) ? character.toUpperCase() : character;
    }

    /**
     * @param asciiOnly if `true`, no special characters will be substituted into the string returned. Ensures correct keyboard shortcuts in Electron menus.
     *
     * Return a user visible representation of a single key.
     */
    acceleratorForKey(key: Key, asciiOnly = false): string {
        if (isOSX && !asciiOnly) {
            if (key === Key.ARROW_LEFT) {
                return '←';
            }
            if (key === Key.ARROW_RIGHT) {
                return '→';
            }
            if (key === Key.ARROW_UP) {
                return '↑';
            }
            if (key === Key.ARROW_DOWN) {
                return '↓';
            }
        }
        const keyString = this.keyboardLayoutService.getKeyboardCharacter(key);
        if (key.keyCode >= Key.KEY_A.keyCode && key.keyCode <= Key.KEY_Z.keyCode ||
            key.keyCode >= Key.F1.keyCode && key.keyCode <= Key.F24.keyCode) {
            return keyString.toUpperCase();
        } else if (keyString.length > 1) {
            return keyString.charAt(0).toUpperCase() + keyString.slice(1);
        } else {
            return keyString;
        }
    }

    /**
     * Finds collisions for a key sequence inside a list of bindings (error-free)
     *
     * @param bindings the reference bindings
     * @param candidate the sequence to match
     */
    protected getKeySequenceCollisions(bindings: ScopedKeybinding[], candidate: KeySequence): KeybindingRegistry.KeybindingsResult {
        const result = new KeybindingRegistry.KeybindingsResult();
        for (const binding of bindings) {
            try {
                const bindingKeySequence = this.resolveKeybinding(binding);
                if (this.isKeybindingInactive(binding)) {
                    continue;
                }
                const compareResult = KeySequence.compare(candidate, bindingKeySequence);
                switch (compareResult) {
                    case KeySequence.CompareResult.FULL: {
                        result.full.push(binding);
                        break;
                    }
                    case KeySequence.CompareResult.PARTIAL: {
                        result.partial.push(binding);
                        break;
                    }
                    case KeySequence.CompareResult.SHADOW: {
                        result.shadow.push(binding);
                        break;
                    }
                }
            } catch (error) {
                this.logger.warn(error);
            }
        }
        return result;
    }

    /**
     * Get all keybindings associated to a commandId.
     *
     * @param commandId The ID of the command for which we are looking for keybindings.
     * @returns an array of {@link ScopedKeybinding}
     */
    getKeybindingsForCommand(commandId: string): ScopedKeybinding[] {
        return this.collectKeybindings(binding => this.commandRegistry.getCommand(binding.command)?.id === commandId);
    }

    /**
     * Get the keybindings that don't execute a command but are shown as its accelerator.
     * See {@link common.Keybinding#displayFor}.
     *
     * @param commandId The ID of the command for which we are looking for keybindings.
     * @returns an array of {@link ScopedKeybinding}
     */
    protected getDisplayKeybindingsForCommand(commandId: string): ScopedKeybinding[] {
        return this.collectKeybindings(binding => binding.displayFor === commandId);
    }

    /**
     * Collect the keybindings of all scopes, highest scope first, that match the given predicate
     * and have not been disabled by a `-command` keybinding of the same or a higher scope.
     */
    protected collectKeybindings(matches: (binding: common.Keybinding) => boolean): ScopedKeybinding[] {
        const result: ScopedKeybinding[] = [];
        const disabledBindings = new Set<string>();
        for (let scope = KeybindingScope.END - 1; scope >= KeybindingScope.DEFAULT; scope--) {
            this.keymaps[scope].forEach(binding => {
                if (binding.command?.startsWith('-')) {
                    disabledBindings.add(JSON.stringify({ command: binding.command.substring(1), binding: binding.keybinding, context: binding.context, when: binding.when }));
                } else if (matches(binding)
                    && !disabledBindings.has(JSON.stringify({ command: binding.command, binding: binding.keybinding, context: binding.context, when: binding.when }))) {
                    result.push({ ...binding, scope });
                }
            });
        }
        return result;
    }

    /**
     * Get the accelerator of the first keybinding of a command that is enabled in the given context.
     * If no such keybinding exists and the command is enabled, the first enabled keybinding that is only displayed
     * for the command is used, see {@link common.Keybinding#displayFor}.
     * Physical accelerators (for native menus) are omitted for inactive keybindings.
     */
    acceleratorForCommand(commandId: string, context: HTMLElement | undefined, form: AcceleratorForm = 'logical'): string[] {
        const isEnabled = (candidate: ScopedKeybinding) => this.isEnabledInScope(candidate, context);
        const binding = this.getKeybindingsForCommand(commandId).find(isEnabled)
            ?? (this.commandRegistry.isEnabled(commandId) ? this.getDisplayKeybindingsForCommand(commandId).find(isEnabled) : undefined);
        if (!binding) {
            return [];
        }
        if (form === 'physical') {
            return this.isKeybindingInactive(binding) ? [] : this.acceleratorFor(binding, '+', true, 'physical');
        }
        return this.acceleratorFor(binding, '+');
    }

    protected isActive(binding: common.Keybinding): boolean {
        /* Pseudo commands like "passthrough" are always active (and not found
           in the command registry).  */
        if (this.isPseudoCommand(binding.command)) {
            return true;
        }

        const command = this.commandRegistry.getCommand(binding.command);
        return !!command && !!this.commandRegistry.getActiveHandler(command.id);
    }

    /**
     * Tries to execute a keybinding.
     *
     * @param binding to execute
     * @param event keyboard event.
     */
    protected executeKeyBinding(binding: common.Keybinding, event: KeyboardEvent): void {
        if (this.isPseudoCommand(binding.command)) {
            /* Don't do anything, let the event propagate.  */
        } else {
            const command = this.commandRegistry.getCommand(binding.command);
            if (command) {
                if (this.commandRegistry.isEnabled(binding.command, binding.args)) {
                    this.commandRegistry.executeCommand(binding.command, binding.args)
                        .catch(e => this.logger.error('Failed to execute command:', e));
                }

                /* Note that if a keybinding is in context but the command is
                   not active we still stop the processing here.  */
                event.preventDefault();
                event.stopPropagation();
            }
        }
    }

    /**
     * Only execute if it has no context (global context) or if we're in that context.
     */
    protected isEnabled(binding: common.Keybinding, event: KeyboardEvent): boolean {
        return this.isEnabledInScope(binding, <HTMLElement>event.target);
    }

    isEnabledInScope(binding: common.Keybinding, target: HTMLElement | undefined): boolean {
        const context = binding.context && this.contexts[binding.context];
        if (binding.command && (!this.isPseudoCommand(binding.command) && !this.commandRegistry.isEnabled(binding.command, binding.args))) {
            return false;
        }
        if (context && !context.isEnabled(binding)) {
            return false;
        }
        if (binding.when && !this.whenContextService.match(binding.when, target)) {
            return false;
        }
        return true;
    }

    /**
     * Executes the command by dispatching its first keybinding: the resolved key codes are matched directly,
     * and a DOM keydown marked as already handled is dispatched to the target for other listeners to observe.
     */
    dispatchCommand(id: string, target?: EventTarget): void {
        const keybindings = this.getKeybindingsForCommand(id);
        if (keybindings.length && !this.isKeybindingInactive(keybindings[0])) {
            for (const keyCode of this.resolveKeybinding(keybindings[0])) {
                const input: NormalizedKeyboardInput = {
                    key: keyCode.character ?? keyCode.key?.code,
                    code: keyCode.key?.code,
                    keyCode: keyCode.key?.keyCode,
                    ctrlKey: keyCode.ctrl,
                    shiftKey: keyCode.shift || layoutModifiersIncludeShift(keyCode.layoutModifiers),
                    altKey: keyCode.alt,
                    metaKey: keyCode.meta,
                    altGraph: layoutModifiersIncludeAltGraph(keyCode.layoutModifiers)
                };
                this.dispatchNormalizedKeyDown(input, target, [keyCode]);
                this.dispatchKeyDown({ ...input, modifierAltGraph: input.altGraph }, target, true);
            }
        }
    }

    /** Dispatch a DOM keydown, optionally marking it as already handled by direct normalized dispatch. */
    dispatchKeyDown(input: KeyboardEventInit | KeyCode | string, target: EventTarget = document.activeElement || window, alreadyHandled = false): void {
        const eventInit = this.asKeyboardEventInit(input);
        const emulatedKeyboardEvent = new KeyboardEvent('keydown', { ...eventInit, cancelable: true });
        if (alreadyHandled) {
            this.handledKeyboardEvents.add(emulatedKeyboardEvent);
        }
        target.dispatchEvent(emulatedKeyboardEvent);
    }

    /**
     * Runs normalized keyboard data directly through keybinding matching without dispatching a DOM event.
     */
    dispatchNormalizedKeyDown(input: NormalizedKeyboardInput, target?: EventTarget, keyCodes?: KeyCode[]): void {
        const normalizedInput = normalizeKeyboardInput(input);
        const eventTarget = target ?? (typeof document === 'undefined' ? new EventTarget() : document.activeElement || window);
        const event = new KeyboardEvent('keydown', this.asKeyboardEventInit(normalizedInput));
        Object.defineProperty(event, 'target', { value: eventTarget });
        this.runNormalizedKeyboardInput(normalizedInput, event, keyCodes);
    }

    isKeyboardShortcutsTroubleshooting(): boolean {
        return this.keyboardShortcutsTroubleshooting;
    }

    /**
     * Mirrors VS Code's `workbench.action.toggleKeybindingsLog` command.
     * It logs how each key press was interpreted so keyboard-layout problems can be diagnosed on other machines.
     */
    toggleKeyboardShortcutsTroubleshooting(): boolean {
        this.keyboardShortcutsTroubleshooting = !this.keyboardShortcutsTroubleshooting;
        this.logger.info(`Keyboard shortcuts troubleshooting is now ${this.keyboardShortcutsTroubleshooting ? 'active' : 'inactive'}.`);
        return this.keyboardShortcutsTroubleshooting;
    }

    protected asKeyboardEventInit(input: KeyboardEventInit | KeyCode | string): KeyboardEventInit & Partial<{ keyCode: number }> {
        if (typeof input === 'string') {
            return this.asKeyboardEventInit(KeyCode.createKeyCode(input));
        }
        if (input instanceof KeyCode) {
            return {
                metaKey: input.meta,
                shiftKey: input.shift,
                altKey: input.alt,
                ctrlKey: input.ctrl,
                code: input.key && input.key.code,
                key: (input && input.character) || (input.key && input.key.code),
                keyCode: input.key && input.key.keyCode
            };
        }
        return input;
    }

    registerEventListeners(win: Window): Disposable {
        // IME composition tracking for the textarea-based editor input path,
        // where compositionstart/compositionend bubble through the DOM.
        // (For the native EditContext path, these events never reach the DOM;
        // the keydown handler below uses additional checks for that case.)
        let inComposition = false;
        const compositionStart = () => {
            inComposition = true;
        };
        win.document.addEventListener('compositionstart', compositionStart);

        const compositionEnd = () => {
            inComposition = false;
        };
        win.document.addEventListener('compositionend', compositionEnd);

        const keydown = (event: KeyboardEvent) => this.run(event, inComposition);
        win.document.addEventListener('keydown', keydown, true);

        return Disposable.create(() => {
            win.document.removeEventListener('compositionstart', compositionStart);
            win.document.removeEventListener('compositionend', compositionEnd);
            win.document.removeEventListener('keydown', keydown);
        });
    }
    /**
     * Run the command matching to the given keyboard event.
     */
    run(event: KeyboardEvent, inComposition = false): void {
        const input = normalizeKeyboardInput(event);
        // The textarea input path reports composition through separate DOM events.
        if (inComposition) {
            this.logKeyboardTroubleshooting(input, undefined, undefined, 'composition');
            return;
        }
        this.runNormalizedKeyboardInput(input, event);
    }

    /** Return all runtime interpretations of normalized keyboard input. */
    getKeyCodeInterpretations(input: NormalizedKeyboardInput): KeyCode[] {
        return this.keyboardLayoutService.getKeyCodeInterpretations(normalizeKeyboardInput(input), this.corePreferences['keyboard.dispatch']);
    }

    /** Return the authored representation that should be persisted for normalized keyboard input. */
    authoredKeyCodeForKeyboardInput(input: NormalizedKeyboardInput): KeyCode | undefined {
        const interpretations = this.getKeyCodeInterpretations(input);
        // macOS Option is recorded as the `alt` command modifier rather than as the character it produces.
        const optionAsCommandModifier = isOSX && !!input.altKey;
        const keyCode = interpretations.find(candidate => candidate.interpretation === 'layoutModifiers' && (!optionAsCommandModifier || candidate.alt))
            ?? interpretations[0];
        if (!keyCode || keyCode.isModifierOnly()) {
            return keyCode;
        }
        const fallbackLetter = keyCode.key && this.keyboardLayoutService.getLatinLetterFallback(keyCode.key);
        if (fallbackLetter && keyCode.character && !layoutModifiersIncludeAltGraph(keyCode.layoutModifiers)
            && keyCode.character.toLocaleLowerCase() !== fallbackLetter) {
            const shift = keyCode.shift || layoutModifiersIncludeShift(keyCode.layoutModifiers);
            return new KeyCode({
                key: keyCode.key,
                ctrl: keyCode.ctrl,
                alt: keyCode.alt,
                meta: keyCode.meta,
                shift,
                character: shift ? fallbackLetter.toLocaleUpperCase() : fallbackLetter
            });
        }
        if (keyCode.interpretation !== 'layoutModifiers' || !keyCode.character) {
            return keyCode;
        }
        try {
            const parsedCharacter = KeyCode.parse(keyCode.character);
            const logical = new KeyCode({
                key: parsedCharacter.key,
                ctrl: keyCode.ctrl,
                shift: keyCode.shift,
                alt: keyCode.alt,
                meta: keyCode.meta,
                character: keyCode.character,
                authoredToken: parsedCharacter.authoredToken
            });
            const persisted = KeyCode.parse(logical.toString());
            if (this.keyboardLayoutService.resolveKeyCode(persisted).dispatchString() === keyCode.dispatchString()) {
                return logical;
            }
            return new KeyCode({
                key: logical.key,
                ctrl: logical.ctrl,
                shift: logical.shift || layoutModifiersIncludeShift(keyCode.layoutModifiers),
                alt: logical.alt,
                meta: logical.meta,
                character: logical.character
            });
        } catch {
            return new KeyCode({
                key: keyCode.key,
                ctrl: keyCode.ctrl,
                shift: keyCode.shift || layoutModifiersIncludeShift(keyCode.layoutModifiers),
                alt: keyCode.alt,
                meta: keyCode.meta,
                character: keyCode.key?.easyString
            });
        }
    }

    /** Return the keybinding stroke the keybinding recorder persists for normalized keyboard input, or `undefined` for modifier-only input. */
    authoredKeybindingStringForKeyboardInput(input: NormalizedKeyboardInput): string | undefined {
        const keyCode = this.authoredKeyCodeForKeyboardInput(input);
        return keyCode && !keyCode.isModifierOnly() ? keyCode.toAuthoredKeybindingString() : undefined;
    }

    protected runNormalizedKeyboardInput(input: NormalizedKeyboardInput, event: KeyboardEvent, keyCodesOverride?: KeyCode[]): void {
        // Skip IME-related keydowns. `isComposing` and `keyCode === 229` cover the native EditContext path where
        // composition events do not reach the DOM. The keyCode check catches keys that finalize a composition,
        // such as arrow keys, when isComposing is already false.
        if (input.isComposing || input.keyCode === 229) {
            this.logKeyboardTroubleshooting(input, undefined, undefined, 'composition');
            return;
        }
        if (this.handledKeyboardEvents.has(event) || event.defaultPrevented) {
            this.logKeyboardTroubleshooting(input, undefined, undefined, this.handledKeyboardEvents.has(event) ? 'alreadyHandled' : 'defaultPrevented');
            return;
        }

        const keyCodes = keyCodesOverride ?? this.getKeyCodeInterpretations(input);
        const keyCode = keyCodes[0];
        /* Keycode is only a modifier, next keycode will be modifier + key.
           Ignore this one.  */
        if (keyCode.isModifierOnly()) {
            this.logKeyboardTroubleshooting(input, keyCode, undefined, 'modifierOnly');
            return;
        }

        this.keyboardLayoutService.validateKeyCode(keyCode, input);
        const candidates = this.keySequenceCandidates.flatMap(sequence => keyCodes.flatMap(keyCodeCandidate => {
            const candidateSequence = [...sequence, keyCodeCandidate];
            const candidateMatch = this.matchKeybinding(candidateSequence, event);
            return candidateMatch ? [{ sequence: candidateSequence, keyCode: keyCodeCandidate, match: candidateMatch }] : [];
        }));
        const prioritized = candidates.map(candidate => ({ candidate, priority: this.matchPriority(candidate) }))
            .sort((left, right) => right.priority - left.priority);
        const selectedEntry = prioritized[0];
        const selected = selectedEntry?.candidate;
        const equallyPreferred = prioritized.filter(entry => entry.priority === selectedEntry?.priority).map(entry => entry.candidate);
        const ambiguous = selected?.match.kind === 'full'
            && equallyPreferred.some(candidate => candidate.match.kind === 'full'
                && candidate.match.runtime.binding !== selected.match.runtime.binding);
        const match = ambiguous ? undefined : selected?.match;
        if (ambiguous) {
            const sequence = selected.sequence.map(code => code.dispatchString()).join(' ');
            if (!this.warnedAmbiguousSequences.has(sequence)) {
                this.warnedAmbiguousSequences.add(sequence);
                this.logger.warn(`Ambiguous keybinding sequence ignored: ${sequence}`);
            }
        }
        this.logKeyboardTroubleshooting(input, selected?.keyCode ?? keyCode, match, ambiguous ? 'ambiguous' : undefined);

        if (match?.kind === 'partial') {
            this.keySequenceCandidates = candidates.filter(candidate => candidate.match.kind === 'partial').map(candidate => candidate.sequence);
            event.preventDefault();
            event.stopPropagation();

            this.statusBar.setElement('keybinding-status', {
                text: nls.localize('theia/core/keybindingStatus', '{0} was pressed, waiting for more keys', `(${this.acceleratorForSequence(selected.sequence, '+')})`),
                alignment: StatusBarAlignment.LEFT,
                priority: 2
            });
        } else {
            if (match?.kind === 'full') {
                this.executeKeyBinding(match.runtime.binding, event);
            }
            this.keySequenceCandidates = [[]];
            this.statusBar.removeElement('keybinding-status');
        }
    }

    /** Higher values win; explicit command modifiers take precedence over layout-modifier interpretations. */
    protected matchPriority(candidate: KeybindingRegistry.MatchedCandidate): number {
        const usesLayoutModifiers = candidate.keyCode.interpretation === 'layoutModifiers';
        return (usesLayoutModifiers ? 0 : 2) + (candidate.match.kind === 'full' ? 1 : 0);
    }

    protected logKeyboardTroubleshooting(
        input: NormalizedKeyboardInput,
        keyCode?: KeyCode,
        match?: KeybindingRegistry.Match,
        skipped?: string
    ): void {
        if (!this.keyboardShortcutsTroubleshooting) {
            return;
        }
        this.logger.info('Keyboard shortcut troubleshooting', {
            input: {
                key: input.key,
                code: input.code,
                keyCode: input.keyCode,
                ctrlKey: input.ctrlKey,
                shiftKey: input.shiftKey,
                altKey: input.altKey,
                metaKey: input.metaKey,
                altGraph: input.altGraph,
                controlModifier: input.getModifierState?.('Control'),
                altModifier: input.getModifierState?.('Alt'),
                repeat: input.repeat,
                isComposing: input.isComposing,
                location: input.location,
                timeStamp: input.timeStamp
            },
            normalized: keyCode && {
                key: keyCode.key?.code,
                character: keyCode.character,
                ctrl: keyCode.ctrl,
                shift: keyCode.shift,
                alt: keyCode.alt,
                meta: keyCode.meta,
                layoutModifiers: keyCode.layoutModifiers,
                interpretation: keyCode.interpretation,
                dispatch: keyCode.dispatchString()
            },
            layout: {
                info: this.keyboardLayoutService.layoutInfo,
                source: this.keyboardLayoutService.layoutSource
            },
            match: match && {
                kind: match.kind,
                command: match.runtime.binding.command,
                keybinding: match.runtime.binding.keybinding,
                interpretations: match.runtime.sequence.map(code => code.interpretation)
            },
            skipped
        });
    }

    /**
     * Match first binding in the current context.
     * Keybindings ordered by a scope and by a registration order within the scope.
     *
     * Uses a ternary search tree for efficient O(log n) lookup instead of O(n) iteration.
     * The tree is lazily built and invalidated when keybindings change.
     *
     * `keySequence` must be a resolved sequence from {@link resolveKeybinding} or a runtime interpretation from
     * {@link getKeyCodeInterpretations}. Lookup uses {@link KeyCode.dispatchString} identity, so raw
     * {@link KeySequence.parse} output only matches when parsing and resolution coincide, such as `keyboard.dispatch: 'keyCode'`.
     *
     * When multiple bindings match, bindings that use context keys local to the focused
     * element are given priority over bindings that only use global context keys.
     */
    matchKeybinding(keySequence: KeySequence, event?: KeyboardEvent): KeybindingRegistry.Match | undefined {
        let disabled: Set<string> | undefined;
        const isEnabled = (binding: ScopedKeybinding) => {
            const { command, context, when, keybinding } = binding;
            if (!this.isUsable(binding)) {
                disabled = disabled || new Set<string>();
                disabled.add(JSON.stringify({ command: command.substring(1), context, when, keybinding }));
                return false;
            }
            if (event && !this.isEnabled(binding, event)) {
                return false;
            }
            return !disabled?.has(JSON.stringify({ command, context, when, keybinding }));
        };

        const tree = this.getKeybindingTree();

        // Check for exact (FULL) matches first
        const fullMatches = tree.get(keySequence);
        if (fullMatches) {
            const enabledForms = fullMatches.filter(runtimeForm => isEnabled(runtimeForm.binding));

            if (enabledForms.length > 0) {
                const selectedBinding = this.selectBindingByLocalContext(enabledForms.map(candidate => candidate.binding), event);
                const runtimeForm = enabledForms.find(candidate => candidate.binding === selectedBinding)!;
                return { kind: 'full', runtime: runtimeForm };
            }
        }

        // Check for PARTIAL matches (bindings that start with keySequence but are longer)
        const partialIterator = tree.findSuperstr(keySequence);
        if (partialIterator) {
            const partialForms: KeybindingRegistry.RuntimeKeybinding[] = [];
            let result = partialIterator.next();
            while (!result.done) {
                partialForms.push(...result.value);
                result = partialIterator.next();
            }
            partialForms.sort((a, b) => b.binding.scope - a.binding.scope);

            const enabledForms = partialForms.filter(runtimeForm => isEnabled(runtimeForm.binding));

            if (enabledForms.length > 0) {
                const selectedBinding = this.selectBindingByLocalContext(enabledForms.map(candidate => candidate.binding), event);
                const runtimeForm = enabledForms.find(candidate => candidate.binding === selectedBinding)!;
                return { kind: 'partial', runtime: runtimeForm };
            }
        }

        return undefined;
    }

    /**
     * Selects the most appropriate binding from a list of enabled bindings.
     * Prioritizes bindings whose `when` clause uses context keys that are locally
     * defined at the focused element, as these are more specific to the user's
     * current focus context.
     *
     * @param enabledBindings Array of enabled bindings to choose from (must not be empty)
     * @param event Optional keyboard event to get the focused element from
     * @returns The selected binding
     */
    protected selectBindingByLocalContext(enabledBindings: ScopedKeybinding[], event?: KeyboardEvent): ScopedKeybinding {
        if (enabledBindings.length === 1 || !event) {
            return enabledBindings[0];
        }

        const target = event.target;
        if (!(target instanceof HTMLElement)) {
            return enabledBindings[0];
        }

        // Get context keys that are locally defined at the focused element
        const localKeys = this.whenContextService.getLocalContextKeys(target);
        if (localKeys.size === 0) {
            return enabledBindings[0];
        }

        // Find bindings whose 'when' clause uses any local context key
        // These are considered more specific to the focused element
        for (const binding of enabledBindings) {
            if (binding.when) {
                const usedKeys = this.whenContextService.parseKeys(binding.when);
                if (usedKeys) {
                    for (const key of usedKeys) {
                        if (localKeys.has(key)) {
                            return binding;
                        }
                    }
                }
            }
        }

        // No binding uses local context keys, fall back to first enabled binding
        return enabledBindings[0];
    }

    /**
     * Returns true if the binding is usable
     * @param binding Binding to be checked
     */
    protected isUsable(binding: common.Keybinding): boolean {
        return binding.command.charAt(0) !== '-';
    }

    /**
     * Return a new filtered array containing only the usable bindings among the input bindings
     * @param bindings Bindings to filter
     */
    protected getUsableBindings<T extends common.Keybinding>(bindings: T[]): T[] {
        return bindings.filter(binding => this.isUsable(binding));
    }

    /**
     * Return true of string a pseudo-command id, in other words a command id
     * that has a special meaning and that we won't find in the command
     * registry.
     *
     * @param commandId commandId to test
     */
    isPseudoCommand(commandId: string): boolean {
        return commandId === KeybindingRegistry.PASSTHROUGH_PSEUDO_COMMAND;
    }

    /**
     * Sets a new keymap replacing all existing {@link common.Keybinding}s in the given scope.
     * @param scope the keybinding scope
     * @param bindings an array containing the new {@link common.Keybinding}s
     */
    setKeymap(scope: KeybindingScope, bindings: common.Keybinding[]): void {
        this.resetKeybindingsForScope(scope);
        this.toResetKeymap.set(scope, this.doRegisterKeybindings(bindings, scope));
        this.invalidateKeybindingTree();
        this.keybindingsChanged.fire(undefined);
    }

    protected readonly toResetKeymap = new Map<KeybindingScope, Disposable>();

    /**
     * Reset keybindings for a specific scope
     * @param scope scope to reset the keybindings for
     */
    resetKeybindingsForScope(scope: KeybindingScope): void {
        const toReset = this.toResetKeymap.get(scope);
        if (toReset) {
            toReset.dispose();
        }
    }

    /**
     * Reset keybindings for all scopes(only leaves the default keybindings mapped)
     */
    resetKeybindings(): void {
        for (let i = KeybindingScope.DEFAULT + 1; i < KeybindingScope.END; i++) {
            this.keymaps[i] = [];
        }
        this.invalidateKeybindingTree();
    }

    /**
     * Get all {@link common.Keybinding}s for a {@link KeybindingScope}.
     * @returns an array of {@link common.ScopedKeybinding}
     * @param scope the keybinding scope to retrieve the {@link common.Keybinding}s for.
     */
    getKeybindingsByScope(scope: KeybindingScope): ScopedKeybinding[] {
        return this.keymaps[scope];
    }
}

export namespace KeybindingRegistry {
    /** A binding paired with the key sequence resolved for runtime matching. */
    export interface RuntimeKeybinding {
        binding: ScopedKeybinding;
        sequence: KeySequence;
    }
    export interface Match {
        kind: 'full' | 'partial'
        runtime: RuntimeKeybinding
    }
    /** A runtime interpretation and its match while selecting a keyboard input candidate. */
    export interface MatchedCandidate {
        sequence: KeySequence;
        keyCode: KeyCode;
        match: Match;
    }
    /** Collisions grouped by authored and layout-resolved identity, plus bindings that shadow the supplied binding. */
    export interface CollisionDiagnostics {
        authored: KeybindingsResult;
        layoutDerived: KeybindingsResult;
        shadowedBy: ScopedKeybinding[];
    }
    export class KeybindingsResult {
        full: ScopedKeybinding[] = [];
        partial: ScopedKeybinding[] = [];
        shadow: ScopedKeybinding[] = [];

        /**
         * Merge two results together inside `this`
         *
         * @param other the other KeybindingsResult to merge with
         * @return this
         */
        merge(other: KeybindingsResult): KeybindingsResult {
            this.full.push(...other.full);
            this.partial.push(...other.partial);
            this.shadow.push(...other.shadow);
            return this;
        }

        /**
         * Returns a new filtered KeybindingsResult
         *
         * @param fn callback filter on the results
         * @return filtered new result
         */
        filter(fn: (binding: common.Keybinding) => boolean): KeybindingsResult {
            const result = new KeybindingsResult();
            result.full = this.full.filter(fn);
            result.partial = this.partial.filter(fn);
            result.shadow = this.shadow.filter(fn);
            return result;
        }
    }
}
