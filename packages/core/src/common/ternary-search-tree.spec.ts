// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH and others.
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

import { expect } from 'chai';
import * as sinon from 'sinon';
import { TernarySearchTree, KeySequenceIterator } from './ternary-search-tree.js';
import { KeyCode, KeySequence, Key, KeyModifier } from './keys.js';
import URI from './uri.js';

describe('KeySequenceIterator', () => {
    let iterator: KeySequenceIterator;

    beforeEach(() => {
        iterator = new KeySequenceIterator();
    });

    it('should reset and iterate over a single key sequence', () => {
        const keySequence: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_A, modifiers: [KeyModifier.CtrlCmd] })
        ];

        iterator.reset(keySequence);

        expect(iterator.value()).to.not.be.empty;
        expect(iterator.hasNext()).to.be.false;
    });

    it('should iterate over a multi-key sequence (chord)', () => {
        const keySequence: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_K, modifiers: [KeyModifier.CtrlCmd] }),
            KeyCode.createKeyCode({ first: Key.KEY_C, modifiers: [KeyModifier.CtrlCmd] })
        ];

        iterator.reset(keySequence);

        expect(iterator.hasNext()).to.be.true;
        const firstValue = iterator.value();
        expect(firstValue).to.not.be.empty;

        iterator.next();
        expect(iterator.hasNext()).to.be.false;
        const secondValue = iterator.value();
        expect(secondValue).to.not.be.empty;
        expect(secondValue).to.not.equal(firstValue);
    });

    it('should compare correctly with cmp()', () => {
        const keySequence: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_A, modifiers: [KeyModifier.CtrlCmd] })
        ];

        iterator.reset(keySequence);
        const currentValue = iterator.value();

        // Same value should return 0
        expect(iterator.cmp(currentValue)).to.equal(0);

        // Different value should return non-zero
        expect(iterator.cmp('different')).to.not.equal(0);
    });

    it('should use dispatch identity for values and comparisons', () => {
        const keyCode = KeyCode.createKeyCode({ first: Key.KEY_A, modifiers: [KeyModifier.CtrlCmd] });
        const dispatchString = sinon.stub(keyCode, 'dispatchString').returns('dispatch-a');
        const toString = sinon.stub(keyCode, 'toString').returns('serialized-a');

        iterator.reset([keyCode]);

        expect(iterator.value()).to.equal('dispatch-a');
        expect(iterator.cmp('dispatch-a')).to.equal(0);
        expect(dispatchString.called).to.be.true;
        expect(toString.called).to.be.false;
    });
});

describe('TernarySearchTree for KeySequences', () => {
    let tree: TernarySearchTree<KeySequence, string>;

    beforeEach(() => {
        tree = TernarySearchTree.forKeySequences<string>();
    });

    it('should store and retrieve a single keybinding', () => {
        const keySequence: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_A, modifiers: [KeyModifier.CtrlCmd] })
        ];

        tree.set(keySequence, 'command.a');

        expect(tree.get(keySequence)).to.equal('command.a');
    });

    it('should store and retrieve multiple keybindings', () => {
        const keySequenceA: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_A, modifiers: [KeyModifier.CtrlCmd] })
        ];
        const keySequenceB: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_B, modifiers: [KeyModifier.CtrlCmd] })
        ];

        tree.set(keySequenceA, 'command.a');
        tree.set(keySequenceB, 'command.b');

        expect(tree.get(keySequenceA)).to.equal('command.a');
        expect(tree.get(keySequenceB)).to.equal('command.b');
    });

    it('should store and retrieve chord keybindings', () => {
        const chordSequence: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_K, modifiers: [KeyModifier.CtrlCmd] }),
            KeyCode.createKeyCode({ first: Key.KEY_C, modifiers: [KeyModifier.CtrlCmd] })
        ];

        tree.set(chordSequence, 'command.chord');

        expect(tree.get(chordSequence)).to.equal('command.chord');
    });

    it('should return undefined for non-existent keybindings', () => {
        const keySequence: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_X, modifiers: [KeyModifier.CtrlCmd] })
        ];

        expect(tree.get(keySequence)).to.be.undefined;
    });

    it('should find superstrings (partial matches for chords)', () => {
        const prefixSequence: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_K, modifiers: [KeyModifier.CtrlCmd] })
        ];
        const chordSequence1: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_K, modifiers: [KeyModifier.CtrlCmd] }),
            KeyCode.createKeyCode({ first: Key.KEY_C })
        ];
        const chordSequence2: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_K, modifiers: [KeyModifier.CtrlCmd] }),
            KeyCode.createKeyCode({ first: Key.KEY_D })
        ];

        tree.set(chordSequence1, 'command.kc');
        tree.set(chordSequence2, 'command.kd');

        // The prefix should find both chords as superstrings
        const superstrIterator = tree.findSuperstr(prefixSequence);
        expect(superstrIterator).to.not.be.undefined;

        const results: string[] = [];
        if (superstrIterator) {
            let result = superstrIterator.next();
            while (!result.done) {
                results.push(result.value);
                result = superstrIterator.next();
            }
        }

        expect(results).to.include('command.kc');
        expect(results).to.include('command.kd');
    });

    it('should not find superstrings when none exist', () => {
        const keySequenceA: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_A, modifiers: [KeyModifier.CtrlCmd] })
        ];
        const searchSequence: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_B, modifiers: [KeyModifier.CtrlCmd] })
        ];

        tree.set(keySequenceA, 'command.a');

        const superstrIterator = tree.findSuperstr(searchSequence);
        expect(superstrIterator).to.be.undefined;
    });

    it('should delete keybindings', () => {
        const keySequence: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_A, modifiers: [KeyModifier.CtrlCmd] })
        ];

        tree.set(keySequence, 'command.a');
        expect(tree.get(keySequence)).to.equal('command.a');

        tree.delete(keySequence);
        expect(tree.get(keySequence)).to.be.undefined;
    });

    it('should clear all keybindings', () => {
        const keySequenceA: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_A, modifiers: [KeyModifier.CtrlCmd] })
        ];
        const keySequenceB: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_B, modifiers: [KeyModifier.CtrlCmd] })
        ];

        tree.set(keySequenceA, 'command.a');
        tree.set(keySequenceB, 'command.b');

        tree.clear();

        expect(tree.get(keySequenceA)).to.be.undefined;
        expect(tree.get(keySequenceB)).to.be.undefined;
    });

    it('should update existing keybinding value', () => {
        const keySequence: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_A, modifiers: [KeyModifier.CtrlCmd] })
        ];

        tree.set(keySequence, 'command.original');
        expect(tree.get(keySequence)).to.equal('command.original');

        tree.set(keySequence, 'command.updated');
        expect(tree.get(keySequence)).to.equal('command.updated');
    });

    it('should iterate over all keybindings with forEach', () => {
        const keySequenceA: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_A, modifiers: [KeyModifier.CtrlCmd] })
        ];
        const keySequenceB: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_B, modifiers: [KeyModifier.CtrlCmd] })
        ];

        tree.set(keySequenceA, 'command.a');
        tree.set(keySequenceB, 'command.b');

        const results: string[] = [];
        tree.forEach(value => {
            results.push(value);
        });

        expect(results).to.have.lengthOf(2);
        expect(results).to.include('command.a');
        expect(results).to.include('command.b');
    });

    it('should handle keybindings with different modifiers', () => {
        const ctrlA: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_A, modifiers: [KeyModifier.CtrlCmd] })
        ];
        const shiftA: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_A, modifiers: [KeyModifier.Shift] })
        ];
        const altA: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_A, modifiers: [KeyModifier.Alt] })
        ];

        tree.set(ctrlA, 'command.ctrl.a');
        tree.set(shiftA, 'command.shift.a');
        tree.set(altA, 'command.alt.a');

        expect(tree.get(ctrlA)).to.equal('command.ctrl.a');
        expect(tree.get(shiftA)).to.equal('command.shift.a');
        expect(tree.get(altA)).to.equal('command.alt.a');
    });

    it('should store arrays of bindings for the same key sequence', () => {
        const keySequence: KeySequence = [
            KeyCode.createKeyCode({ first: Key.KEY_A, modifiers: [KeyModifier.CtrlCmd] })
        ];

        const bindings = ['command.a1', 'command.a2', 'command.a3'];
        const arrayTree = TernarySearchTree.forKeySequences<string[]>();
        arrayTree.set(keySequence, bindings);

        const result = arrayTree.get(keySequence);
        expect(result).to.deep.equal(bindings);
        expect(result).to.have.lengthOf(3);
    });
});

describe('TernarySearchTree balancing', () => {

    interface TreeNode {
        segment: string;
        value: unknown;
        height: number;
        left?: TreeNode;
        mid?: TreeNode;
        right?: TreeNode;
    }

    const rootOf = (tree: TernarySearchTree<URI, unknown>): TreeNode | undefined => (tree as unknown as { _root?: TreeNode })._root;

    /**
     * Asserts that every level is a balanced binary search tree with correct heights and without leftover nodes.
     * @returns the height of the level rooted at the given node
     */
    function assertBalanced(node: TreeNode | undefined): number {
        if (!node) {
            return 0;
        }
        const left = assertBalanced(node.left);
        const right = assertBalanced(node.right);
        expect(node.height, `height of '${node.segment}'`).to.equal(1 + Math.max(left, right));
        expect(Math.abs(right - left), `balance of '${node.segment}'`).to.be.at.most(1);
        expect(node.value !== undefined || node.mid !== undefined, `'${node.segment}' holds a value or a next level`).to.be.true;
        assertBalanced(node.mid);
        return node.height;
    }

    /** Measured height of the level that holds the children of the given URI. */
    function childLevelHeight(tree: TernarySearchTree<URI, unknown>, parent: string): number {
        let node = rootOf(tree);
        for (const segment of ['file', ...parent.split('/').filter(Boolean)]) {
            while (node && node.segment !== segment) {
                node = segment < node.segment ? node.left : node.right;
            }
            node = node?.mid;
        }
        const measure = (level: TreeNode | undefined): number => level ? 1 + Math.max(measure(level.left), measure(level.right)) : 0;
        return measure(node);
    }

    /** Deterministic pseudo-random numbers in `[0, 1)`, so that failures can be reproduced. */
    function random(seed: number): () => number {
        return () => {
            seed = (seed + 0x6D2B79F5) | 0;
            let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    const siblings = (count: number): URI[] => Array.from({ length: count }, (_, index) => new URI(`file:///workspace/node_modules/package-${String(index).padStart(5, '0')}`));

    it('keeps a level balanced when siblings are inserted in sorted order', () => {
        const tree = TernarySearchTree.forUris<number>(true);
        const uris = siblings(2000);
        uris.forEach((uri, index) => tree.set(uri, index));

        assertBalanced(rootOf(tree));
        // an AVL tree with 2000 nodes is at most 15 levels high, a degenerated one is 2000 levels high
        expect(childLevelHeight(tree, '/workspace/node_modules')).to.be.at.most(15);
        uris.forEach((uri, index) => expect(tree.get(uri)).to.equal(index));
    });

    it('keeps a level balanced when siblings are deleted in sorted order', () => {
        const tree = TernarySearchTree.forUris<number>(true);
        const uris = siblings(2000);
        uris.forEach((uri, index) => tree.set(uri, index));
        uris.slice(0, 1500).forEach(uri => tree.delete(uri));

        assertBalanced(rootOf(tree));
        expect(childLevelHeight(tree, '/workspace/node_modules')).to.be.at.most(10);
        uris.forEach((uri, index) => expect(tree.get(uri)).to.equal(index < 1500 ? undefined : index));
    });

    it('behaves like a map under random insertions and deletions', () => {
        const next = random(17);
        const tree = TernarySearchTree.forUris<number>(true);
        const expected = new Map<string, number>();
        const keys: string[] = [];
        for (let folder = 0; folder < 8; folder++) {
            keys.push(`file:///root/folder${folder}`);
            for (let file = 0; file < 40; file++) {
                keys.push(`file:///root/folder${folder}/file${file}`);
            }
        }
        for (let operation = 1; operation <= 4000; operation++) {
            const key = keys[Math.floor(next() * keys.length)];
            if (next() < 0.6) {
                tree.set(new URI(key), operation);
                expected.set(key, operation);
            } else {
                tree.delete(new URI(key));
                expected.delete(key);
            }
            if (operation % 100 === 0) {
                assertBalanced(rootOf(tree));
                for (const k of keys) {
                    expect(tree.get(new URI(k)), k).to.equal(expected.get(k));
                }
                const entries = new Map<string, number>();
                tree.forEach((value, uri) => entries.set(uri.toString(), value));
                expect(entries).to.deep.equal(expected);
            }
        }
    });

    it('keeps the next level of the sibling that replaces a deleted node', () => {
        const tree = TernarySearchTree.forUris<string>(true);
        // 'b' becomes the root of the level with 'a' and 'c' as children, 'c' has no value of its own
        tree.set(new URI('file:///b'), 'b');
        tree.set(new URI('file:///a'), 'a');
        tree.set(new URI('file:///c/x'), 'c/x');

        tree.delete(new URI('file:///b'));

        assertBalanced(rootOf(tree));
        expect(tree.get(new URI('file:///b'))).to.be.undefined;
        expect(tree.get(new URI('file:///a'))).to.equal('a');
        expect(tree.get(new URI('file:///c/x'))).to.equal('c/x');
    });

    it('keeps falsy values when deleting a key below them', () => {
        // eslint-disable-next-line no-null/no-null
        const known = null;
        const tree = TernarySearchTree.forUris<string | null>(true);
        tree.set(new URI('file:///folder'), known);
        tree.set(new URI('file:///folder/file'), 'file');

        tree.delete(new URI('file:///folder/file'));

        expect(tree.get(new URI('file:///folder'))).to.equal(known);
        expect(tree.get(new URI('file:///folder/file'))).to.be.undefined;
    });
});
