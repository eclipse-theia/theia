// *****************************************************************************
// Copyright (C) 2026 STMicroelectronics and others.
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
import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
import type { FileUploadServiceImpl as FileUploadServiceImplType } from './file-upload-service-impl.js';

describe('FileUploadServiceImpl', () => {

    let disableJSDOM: () => void;
    let FileUploadServiceImpl: typeof FileUploadServiceImplType;

    before(async () => {
        disableJSDOM = enableJSDOM();
        // The module is evaluated before the frontend knows the address of the backend.
        history.replaceState(undefined, '', '/index.html');
        ({ FileUploadServiceImpl } = await import('./file-upload-service-impl.js'));
    });
    after(() => disableJSDOM());

    it('uploads to the backend address that the frontend has when it uploads', () => {
        // The test page is served over HTTP, so the address of the backend follows its location.
        history.replaceState(undefined, '', '/workbench/?port=4242');
        const service = new FileUploadServiceImpl() as unknown as { getUploadUrl(): string };
        expect(service.getUploadUrl()).to.equal('http://localhost/workbench/file-upload');
    });
});
