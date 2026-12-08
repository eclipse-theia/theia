// *****************************************************************************
// Copyright (C) 2020 TypeFox and others.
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
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// based on https://github.com/microsoft/vscode/blob/04c36be045a94fee58e5f8992d3e3fd980294a84/src/vs/base/common/map.ts#L251
// AVL balancing of the levels follows https://github.com/microsoft/vscode/blob/main/src/vs/base/common/ternarySearchTree.ts

/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @theia/explicit-return-type */

import URI from './uri.js';
import { CharCode } from './char-code.js';
import { compareSubstringIgnoreCase, compare, compareSubstring } from './strings.js';
import { KeySequence } from './keys.js';

export interface IKeyIterator<K> {
    reset(key: K): this;
    next(): this;

    hasNext(): boolean;
    cmp(a: string): number;
    value(): string;
}

export class PathIterator implements IKeyIterator<string> {

    private _value!: string;
    private _from!: number;
    private _to!: number;

    constructor(
        private readonly _splitOnBackslash: boolean = true,
        private readonly _caseSensitive: boolean = true
    ) { }

    reset(key: string): this {
        this._value = key.replace(/\\$|\/$/, '');
        this._from = 0;
        this._to = 0;
        return this.next();
    }

    hasNext(): boolean {
        return this._to < this._value.length;
    }

    next(): this {
        // this._data = key.split(/[\\/]/).filter(s => !!s);
        this._from = this._to;
        let justSeps = true;
        for (; this._to < this._value.length; this._to++) {
            const ch = this._value.charCodeAt(this._to);
            if (ch === CharCode.Slash || this._splitOnBackslash && ch === CharCode.Backslash) {
                if (justSeps) {
                    this._from++;
                } else {
                    break;
                }
            } else {
                justSeps = false;
            }
        }
        return this;
    }

    cmp(a: string): number {
        return this._caseSensitive
            ? compareSubstring(a, this._value, 0, a.length, this._from, this._to)
            : compareSubstringIgnoreCase(a, this._value, 0, a.length, this._from, this._to);
    }

    value(): string {
        return this._value.substring(this._from, this._to);
    }
}

const enum UriIteratorState {
    Scheme = 1, Authority = 2, Path = 3, Query = 4, Fragment = 5
}

export class UriIterator implements IKeyIterator<URI> {

    private _pathIterator!: PathIterator;
    private _value!: URI;
    private _states: UriIteratorState[] = [];
    private _stateIdx: number = 0;

    constructor(
        protected readonly caseSensitive: boolean
    ) { }

    reset(key: URI): this {
        this._value = key;
        this._states = [];
        if (this._value.scheme) {
            this._states.push(UriIteratorState.Scheme);
        }
        if (this._value.authority) {
            this._states.push(UriIteratorState.Authority);
        }
        if (this._value.path) {
            this._pathIterator = new PathIterator(false, this.caseSensitive);
            this._pathIterator.reset(key.path.toString());
            if (this._pathIterator.value()) {
                this._states.push(UriIteratorState.Path);
            }
        }
        if (this._value.query) {
            this._states.push(UriIteratorState.Query);
        }
        if (this._value.fragment) {
            this._states.push(UriIteratorState.Fragment);
        }
        this._stateIdx = 0;
        return this;
    }

    next(): this {
        if (this._states[this._stateIdx] === UriIteratorState.Path && this._pathIterator.hasNext()) {
            this._pathIterator.next();
        } else {
            this._stateIdx += 1;
        }
        return this;
    }

    hasNext(): boolean {
        return (this._states[this._stateIdx] === UriIteratorState.Path && this._pathIterator.hasNext())
            || this._stateIdx < this._states.length - 1;
    }

    cmp(a: string): number {
        if (this._states[this._stateIdx] === UriIteratorState.Scheme) {
            return compareSubstringIgnoreCase(a, this._value.scheme);
        } else if (this._states[this._stateIdx] === UriIteratorState.Authority) {
            return compareSubstringIgnoreCase(a, this._value.authority);
        } else if (this._states[this._stateIdx] === UriIteratorState.Path) {
            return this._pathIterator.cmp(a);
        } else if (this._states[this._stateIdx] === UriIteratorState.Query) {
            return compare(a, this._value.query);
        } else if (this._states[this._stateIdx] === UriIteratorState.Fragment) {
            return compare(a, this._value.fragment);
        }
        throw new Error();
    }

    value(): string {
        if (this._states[this._stateIdx] === UriIteratorState.Scheme) {
            return this._value.scheme;
        } else if (this._states[this._stateIdx] === UriIteratorState.Authority) {
            return this._value.authority;
        } else if (this._states[this._stateIdx] === UriIteratorState.Path) {
            return this._pathIterator.value();
        } else if (this._states[this._stateIdx] === UriIteratorState.Query) {
            return this._value.query;
        } else if (this._states[this._stateIdx] === UriIteratorState.Fragment) {
            return this._value.fragment;
        }
        throw new Error();
    }
}

const enum Dir {
    Left = -1,
    Mid = 0,
    Right = 1
}

/**
 * The siblings of a level, i.e. the segments that follow the same key prefix, form a binary search tree
 * of `left` and `right` nodes, while `mid` leads to the next level. Each level is kept AVL-balanced, so
 * that a lookup visits a logarithmic number of siblings even if keys are inserted in sorted order.
 */
class TernarySearchTreeNode<K, V> {
    segment!: string;
    value: V | undefined;
    key!: K;
    left: TernarySearchTreeNode<K, V> | undefined;
    mid: TernarySearchTreeNode<K, V> | undefined;
    right: TernarySearchTreeNode<K, V> | undefined;
    /** Height of the binary search tree of siblings rooted at this node, `mid` belongs to the next level. */
    height = 1;

    /** Whether the node neither holds a value nor leads to a next level, so that it can be removed. */
    isRemovable(): boolean {
        return this.value === undefined && !this.mid;
    }

    updateHeight(): void {
        this.height = 1 + Math.max(this.left?.height ?? 0, this.right?.height ?? 0);
    }

    balanceFactor(): number {
        return (this.right?.height ?? 0) - (this.left?.height ?? 0);
    }

    rotateLeft(): TernarySearchTreeNode<K, V> {
        const newRoot = this.right!;
        this.right = newRoot.left;
        newRoot.left = this;
        this.updateHeight();
        newRoot.updateHeight();
        return newRoot;
    }

    rotateRight(): TernarySearchTreeNode<K, V> {
        const newRoot = this.left!;
        this.left = newRoot.right;
        newRoot.right = this;
        this.updateHeight();
        newRoot.updateHeight();
        return newRoot;
    }
}

export class KeySequenceIterator implements IKeyIterator<KeySequence> {
    private _value!: KeySequence;
    private _index: number = 0;

    reset(key: KeySequence): this {
        this._value = key;
        this._index = 0;
        return this;
    }

    next(): this {
        this._index++;
        return this;
    }

    hasNext(): boolean {
        return this._index < this._value.length - 1;
    }

    cmp(a: string): number {
        const current = this._value[this._index]?.dispatchString() ?? '';
        return compare(a, current);
    }

    value(): string {
        return this._value[this._index]?.dispatchString() ?? '';
    }
}

export class TernarySearchTree<K, V> {

    static forUris<E>(caseSensitive: boolean): TernarySearchTree<URI, E> {
        return new TernarySearchTree<URI, E>(new UriIterator(caseSensitive));
    }

    static forPaths<E>(): TernarySearchTree<string, E> {
        return new TernarySearchTree<string, E>(new PathIterator());
    }

    static forKeySequences<E>(): TernarySearchTree<KeySequence, E> {
        return new TernarySearchTree<KeySequence, E>(new KeySequenceIterator());
    }

    private _iter: IKeyIterator<K>;
    private _root: TernarySearchTreeNode<K, V> | undefined;

    constructor(segments: IKeyIterator<K>) {
        this._iter = segments;
    }

    clear(): void {
        this._root = undefined;
    }

    set(key: K, element: V): V | undefined {
        const iter = this._iter.reset(key);
        const stack: [Dir, TernarySearchTreeNode<K, V>][] = [];
        let created = false;
        let node: TernarySearchTreeNode<K, V>;

        if (!this._root) {
            this._root = new TernarySearchTreeNode<K, V>();
            this._root.segment = iter.value();
        }

        node = this._root;
        while (true) {
            const val = iter.cmp(node.segment);
            if (val > 0) {
                // left
                if (!node.left) {
                    node.left = new TernarySearchTreeNode<K, V>();
                    node.left.segment = iter.value();
                    created = true;
                }
                stack.push([Dir.Left, node]);
                node = node.left;

            } else if (val < 0) {
                // right
                if (!node.right) {
                    node.right = new TernarySearchTreeNode<K, V>();
                    node.right.segment = iter.value();
                    created = true;
                }
                stack.push([Dir.Right, node]);
                node = node.right;

            } else if (iter.hasNext()) {
                // mid
                iter.next();
                if (!node.mid) {
                    node.mid = new TernarySearchTreeNode<K, V>();
                    node.mid.segment = iter.value();
                    created = true;
                }
                stack.push([Dir.Mid, node]);
                node = node.mid;
            } else {
                break;
            }
        }
        const oldElement = node.value;
        node.value = element;
        node.key = key;
        if (created) {
            this._root = this.rebalance(stack, node);
        }
        return oldElement;
    }

    get(key: K): V | undefined {
        const iter = this._iter.reset(key);
        let node = this._root;
        while (node) {
            const val = iter.cmp(node.segment);
            if (val > 0) {
                // left
                node = node.left;
            } else if (val < 0) {
                // right
                node = node.right;
            } else if (iter.hasNext()) {
                // mid
                iter.next();
                node = node.mid;
            } else {
                break;
            }
        }
        return node ? node.value : undefined;
    }

    delete(key: K): void {

        const iter = this._iter.reset(key);
        const stack: [Dir, TernarySearchTreeNode<K, V>][] = [];
        let node = this._root;

        // find node
        while (node) {
            const val = iter.cmp(node.segment);
            if (val > 0) {
                // left
                stack.push([Dir.Left, node]);
                node = node.left;
            } else if (val < 0) {
                // right
                stack.push([Dir.Right, node]);
                node = node.right;
            } else if (iter.hasNext()) {
                // mid
                iter.next();
                stack.push([Dir.Mid, node]);
                node = node.mid;
            } else {
                break;
            }
        }
        if (!node) {
            return;
        }

        // remove element
        node.value = undefined;
        if (!node.isRemovable()) {
            return;
        }

        // remove the node, and every parent that is left without a value and a next level, from its level
        let subtree = this.removeNode(node);
        for (let i = stack.length - 1; i >= 0; i--) {
            const [dir, parent] = stack[i];
            this.attach(parent, dir, subtree);
            subtree = dir === Dir.Mid && parent.isRemovable() ? this.removeNode(parent) : this.balance(parent);
        }
        this._root = subtree;
    }

    /**
     * Re-attaches the given subtree along the search path that led to it, balancing every level on the way up.
     * @returns the new root of the tree
     */
    private rebalance(stack: [Dir, TernarySearchTreeNode<K, V>][], subtree: TernarySearchTreeNode<K, V>): TernarySearchTreeNode<K, V> {
        for (let i = stack.length - 1; i >= 0; i--) {
            const [dir, parent] = stack[i];
            this.attach(parent, dir, subtree);
            subtree = this.balance(parent);
        }
        return subtree;
    }

    private attach(parent: TernarySearchTreeNode<K, V>, dir: Dir, child: TernarySearchTreeNode<K, V> | undefined): void {
        switch (dir) {
            case Dir.Left: parent.left = child; break;
            case Dir.Mid: parent.mid = child; break;
            case Dir.Right: parent.right = child; break;
        }
    }

    /**
     * Restores the AVL balance of a node whose `left` and `right` subtrees are balanced.
     * @returns the node that takes the place of the given one in its level
     */
    private balance(node: TernarySearchTreeNode<K, V>): TernarySearchTreeNode<K, V> {
        node.updateHeight();
        const balanceFactor = node.balanceFactor();
        if (balanceFactor > 1) {
            // right heavy
            if (node.right!.balanceFactor() < 0) {
                node.right = node.right!.rotateRight();
            }
            return node.rotateLeft();
        }
        if (balanceFactor < -1) {
            // left heavy
            if (node.left!.balanceFactor() > 0) {
                node.left = node.left!.rotateLeft();
            }
            return node.rotateRight();
        }
        return node;
    }

    /**
     * Removes a node from its level. A node with two children is replaced by its in-order successor,
     * which moves together with its value and its next level.
     * @returns the balanced subtree that takes the place of the removed node in its level
     */
    private removeNode(node: TernarySearchTreeNode<K, V>): TernarySearchTreeNode<K, V> | undefined {
        if (!node.left || !node.right) {
            return node.left ?? node.right;
        }
        let successor = node.right;
        while (successor.left) {
            successor = successor.left;
        }
        successor.right = this.removeLeftmost(node.right);
        successor.left = node.left;
        return this.balance(successor);
    }

    /**
     * Detaches the leftmost node of a level's subtree.
     * @returns the balanced remainder of the subtree
     */
    private removeLeftmost(node: TernarySearchTreeNode<K, V>): TernarySearchTreeNode<K, V> | undefined {
        if (!node.left) {
            return node.right;
        }
        node.left = this.removeLeftmost(node.left);
        return this.balance(node);
    }

    findSubstr(key: K): V | undefined {
        const iter = this._iter.reset(key);
        let node = this._root;
        let candidate: V | undefined = undefined;
        while (node) {
            const val = iter.cmp(node.segment);
            if (val > 0) {
                // left
                node = node.left;
            } else if (val < 0) {
                // right
                node = node.right;
            } else if (iter.hasNext()) {
                // mid
                iter.next();
                candidate = node.value || candidate;
                node = node.mid;
            } else {
                break;
            }
        }
        return node && node.value || candidate;
    }

    findSuperstr(key: K): Iterator<V> | undefined {
        const iter = this._iter.reset(key);
        let node = this._root;
        while (node) {
            const val = iter.cmp(node.segment);
            if (val > 0) {
                // left
                node = node.left;
            } else if (val < 0) {
                // right
                node = node.right;
            } else if (iter.hasNext()) {
                // mid
                iter.next();
                node = node.mid;
            } else {
                // collect
                if (!node.mid) {
                    return undefined;
                } else {
                    return this._nodeIterator(node.mid);
                }
            }
        }
        return undefined;
    }

    private _nodeIterator(node: TernarySearchTreeNode<K, V>): Iterator<V> {
        let res: { done: false; value: V; };
        let idx: number;
        let data: V[];
        const next = (): IteratorResult<V> => {
            if (!data) {
                // lazy till first invocation
                data = [];
                idx = 0;
                this._forEach(node, value => data.push(value));
            }
            if (idx >= data.length) {
                return { done: true, value: undefined };
            }

            if (!res) {
                res = { done: false, value: data[idx++] };
            } else {
                res.value = data[idx++];
            }
            return res;
        };
        return { next };
    }

    forEach(callback: (value: V, index: K) => any) {
        this._forEach(this._root, callback);
    }

    private _forEach(node: TernarySearchTreeNode<K, V> | undefined, callback: (value: V, index: K) => any) {
        if (node) {
            // left
            this._forEach(node.left, callback);

            // node
            if (node.value) {
                // callback(node.value, this._iter.join(parts));
                callback(node.value, node.key);
            }
            // mid
            this._forEach(node.mid, callback);

            // right
            this._forEach(node.right, callback);
        }
    }
}
