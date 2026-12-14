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
import { ApplicationPackage, ApplicationProps } from '@theia/application-package';
import { FrontendGenerator } from './frontend-generator';

class TestFrontendGenerator extends FrontendGenerator {
    indexJs(): string {
        return this.compileIndexJs(new Map(), new Map([['preload', '@theia/core/lib/browser/preload/preload-module']]));
    }
}

function createPackage(target: ApplicationProps.Target): ApplicationPackage {
    // The entry point only looks at the target, the extension names and the frontend configuration.
    const pck = Object.create(ApplicationPackage.prototype) as ApplicationPackage;
    Object.defineProperty(pck, 'target', { value: target });
    Object.defineProperty(pck, 'extensionPackages', { value: [] });
    Object.defineProperty(pck, 'props', { value: { frontend: { config: {} } } });
    return pck;
}

const PORT_RESOLVER_MODULE = '@theia/core/lib/electron-browser/messaging/electron-backend-port-resolver';
const PRELOADER_MODULE = '@theia/core/lib/browser/preload/preloader';

type Preload = (container: unknown) => Promise<boolean>;

/**
 * Evaluates the `preload` function of the emitted `index.js`, with the modules that it imports replaced by `modules`.
 */
function compilePreload(index: string, modules: Record<string, unknown>, errors: string[]): Preload {
    const source = index.substring(index.indexOf('async function preload(container)'), index.indexOf('export default'))
        .replace(/\bimport\(/g, 'importModule(');
    const create = new Function('importModule', 'load', 'reportError', 'startupLog', `${source}\nreturn preload;`);
    return create(
        (path: string) => Promise.resolve(modules[path] ?? {}),
        () => Promise.resolve(),
        (message: string) => errors.push(message),
        () => undefined
    );
}

function settled(promise: Promise<unknown>): Promise<boolean> {
    return Promise.race([promise.then(() => true, () => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 10))]);
}

describe('FrontendGenerator', () => {

    describe('index.js of the Electron target', () => {

        const index = () => new TestFrontendGenerator(createPackage('electron')).indexJs();

        const ElectronBackendPortResolver = Symbol('ElectronBackendPortResolver');
        const Preloader = Symbol('Preloader');

        function runPreload(port: Promise<void>, preloaded: Promise<void>, errors: string[] = []): Promise<boolean> {
            const preload = compilePreload(index(), {
                [PORT_RESOLVER_MODULE]: { ElectronBackendPortResolver },
                [PRELOADER_MODULE]: { Preloader }
            }, errors);
            const services = new Map<symbol, unknown>([
                [ElectronBackendPortResolver, { resolve: () => port }],
                [Preloader, { initialize: () => preloaded }]
            ]);
            return preload({ get: (id: symbol) => services.get(id) });
        }

        it('finishes the preload phase before the backend port is resolved', async () => {
            const preload = runPreload(new Promise(() => { }), Promise.resolve());
            expect(await settled(preload)).to.be.true;
            expect(await preload).to.be.true;
        });

        it('waits for the preload contributions', async () => {
            expect(await settled(runPreload(Promise.resolve(), new Promise(() => { })))).to.be.false;
        });

        it('stops when the backend port cannot be resolved while a preload contribution waits for the backend', async () => {
            const errors: string[] = [];
            const preload = runPreload(Promise.reject(new Error('The backend did not start')), new Promise(() => { }), errors);
            expect(await settled(preload)).to.be.true;
            expect(await preload).to.be.false;
            expect(errors).to.deep.equal(['Failed to resolve the backend port.']);
        });

        it('resolves the backend port without waiting for it before the preload and the frontend modules', () => {
            expect(index()).to.contain('container.get(ElectronBackendPortResolver).resolve()');
            expect(index()).not.to.contain('await container.get(ElectronBackendPortResolver).resolve()');
        });
    });

    it('does not resolve a backend port for the browser target', () => {
        expect(new TestFrontendGenerator(createPackage('browser')).indexJs()).not.to.contain('ElectronBackendPortResolver');
    });
});
