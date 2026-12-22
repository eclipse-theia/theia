// *****************************************************************************
// Copyright (C) 2026 EclipseSource GmbH.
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
import { ApplyToKind, FileLocationKind, ProblemLocationKind, ProblemMatcher } from '../common/problem-matcher-protocol.js';
import { StartStopLineMatcher } from './task-line-matchers.js';

function autoMatcher(): ProblemMatcher {
    return {
        owner: 'test-auto',
        applyTo: ApplyToKind.allDocuments,
        fileLocation: FileLocationKind.Auto,
        filePrefix: '/workspace',
        pattern: {
            regexp: /^([^:]*):(\d+):(\d+): (.*)$/.source,
            kind: ProblemLocationKind.Location,
            file: 1,
            line: 2,
            character: 3,
            message: 4
        }
    };
}

describe('StartStopLineMatcher with FileLocationKind.Auto', () => {
    it('keeps absolute paths as-is', () => {
        const matcher = new StartStopLineMatcher(autoMatcher());
        const result = matcher.match('/abs/path/file.ts:10:5: boom');
        expect(result).to.not.equal(undefined);
        expect(result?.resource?.toString()).to.equal('file:///abs/path/file.ts');
    });

    it('resolves relative paths against filePrefix', () => {
        const matcher = new StartStopLineMatcher(autoMatcher());
        const result = matcher.match('rel/path/file.ts:10:5: boom');
        expect(result).to.not.equal(undefined);
        expect(result?.resource?.toString()).to.equal('file:///workspace/rel/path/file.ts');
    });

    it('strips a leading ./ from relative paths', () => {
        const matcher = new StartStopLineMatcher(autoMatcher());
        const result = matcher.match('./rel/file.ts:1:1: boom');
        expect(result).to.not.equal(undefined);
        expect(result?.resource?.toString()).to.equal('file:///workspace/rel/file.ts');
    });

});
