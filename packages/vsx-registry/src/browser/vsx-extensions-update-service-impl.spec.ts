// *****************************************************************************
// Copyright (C) 2026 Safi Seid-Ahmad, K2view and others.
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

import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
const disableJSDOM = enableJSDOM();
// xterm.js (pulled in transitively via plugin-ext from VSXExtensionsModel) calls
// HTMLCanvasElement.prototype.getContext at module-load time. JSDOM's default impl
// throws 'Not implemented' without the optional `canvas` package; replace it with a
// no-op so the module graph evaluates. The tests below never render xterm itself.
const canvasProto = (globalThis as { HTMLCanvasElement?: { prototype: { getContext?: unknown } } }).HTMLCanvasElement?.prototype;
if (canvasProto) {
    canvasProto.getContext = () => undefined;
}
try { FrontendApplicationConfigProvider.set({}); } catch { /* already set by a sibling spec */ }

import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { Emitter, ILogger } from '@theia/core';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { ApplicationServer } from '@theia/core/lib/common/application-protocol';
import { DuplicateExtensionError, PluginServer } from '@theia/plugin-ext/lib/common/plugin-protocol';
import { VSCodeExtensionUri } from '@theia/plugin-ext-vscode/lib/common/plugin-vscode-uri';
import { VSXExtensionRaw } from '@theia/ovsx-client/lib/ovsx-types';
import { VSXRegistryService } from '../common/vsx-registry-service.js';
import { VSXExtensionsModel } from './vsx-extensions-model.js';
import { VSXExtensionsUpdateService } from './vsx-extensions-update-service.js';
import { VSXExtensionsUpdateServiceImpl } from './vsx-extensions-update-service-impl.js';

after(() => disableJSDOM());

interface Deferred {
    promise: Promise<VSXExtensionRaw | undefined>;
    resolve: (value?: VSXExtensionRaw) => void;
    reject: (error: Error) => void;
}

describe('VSXExtensionsUpdateService', () => {

    let installed: string[];
    let builtIns: Set<string>;
    let uninstalled: Set<string>;
    let results: Map<string, VSXExtensionRaw | Error | undefined>;
    let lookups: { query: { extensionId?: string; targetPlatform?: string }; options?: { includePreRelease?: boolean; newerThan?: string } }[];
    let installCalls: unknown[][];
    let installError: Error | undefined;
    let platformError: Error | undefined;
    let modelEmitter: Emitter<void>;
    let service: VSXExtensionsUpdateService;
    let changes: number;
    let deferred: Map<string, Deferred> | undefined;
    let inFlight: number;
    let maxInFlight: number;

    function raw(id: string, version: string): VSXExtensionRaw {
        const [namespace, name] = id.split('.');
        return { namespace, name, version } as VSXExtensionRaw;
    }

    beforeEach(() => {
        installed = [];
        builtIns = new Set();
        uninstalled = new Set();
        results = new Map();
        lookups = [];
        installCalls = [];
        installError = undefined;
        platformError = undefined;
        deferred = undefined;
        inFlight = 0;
        maxInFlight = 0;
        modelEmitter = new Emitter<void>();
        changes = 0;

        const model = {
            get installed(): IterableIterator<string> {
                return [...installed].values();
            },
            isBuiltIn: (id: string) => builtIns.has(id),
            isUninstalled: (id: string) => uninstalled.has(id),
            onDidChange: modelEmitter.event,
            ready: Promise.resolve()
        };
        const registry = {
            findLatestCompatibleExtension: async (query: { extensionId?: string; targetPlatform?: string }, options?: { includePreRelease?: boolean; newerThan?: string }) => {
                lookups.push({ query, options });
                const id = query.extensionId!;
                inFlight++;
                maxInFlight = Math.max(maxInFlight, inFlight);
                try {
                    if (deferred) {
                        const entry: Deferred = {} as Deferred;
                        entry.promise = new Promise((resolve, reject) => {
                            entry.resolve = resolve;
                            entry.reject = reject;
                        });
                        deferred.set(id, entry);
                        return await entry.promise;
                    }
                    await Promise.resolve();
                    const result = results.get(id);
                    if (result instanceof Error) {
                        throw result;
                    }
                    return result;
                } finally {
                    inFlight--;
                }
            }
        };
        const applicationServer = {
            getApplicationPlatform: async () => {
                if (platformError) {
                    throw platformError;
                }
                return 'linux-x64';
            }
        };
        const pluginServer = {
            install: async (...args: unknown[]) => {
                installCalls.push(args);
                if (installError) {
                    throw installError;
                }
            }
        };

        const container = new Container();
        container.bind(VSXExtensionsModel).toConstantValue(model as unknown as VSXExtensionsModel);
        container.bind(VSXRegistryService).toConstantValue(registry as unknown as VSXRegistryService);
        container.bind(ApplicationServer).toConstantValue(applicationServer as unknown as ApplicationServer);
        container.bind(PluginServer).toConstantValue(pluginServer as unknown as PluginServer);
        container.bind(ILogger).toConstantValue(new MockLogger()).whenTargetNamed('vsx-registry:VSXExtensionsUpdateServiceImpl');
        container.bind(VSXExtensionsUpdateServiceImpl).toSelf().inSingletonScope();
        service = container.get(VSXExtensionsUpdateServiceImpl);
        service.onDidChange(() => changes++);
    });

    afterEach(() => {
        modelEmitter.dispose();
    });

    it('marks an extension outdated when the registry has a newer version', async () => {
        installed = ['a.b@1.0.0'];
        results.set('a.b', raw('a.b', '1.1.0'));
        expect(await service.checkForUpdates()).to.be.true;
        expect(service.getOutdatedIds()).to.deep.equal(['a.b']);
        expect(service.getLatestVersion('a.b')).to.equal('1.1.0');
        expect(service.isOutdated('a.b')).to.be.true;
    });

    it('passes includePreRelease: false, the installed version and the target platform', async () => {
        installed = ['a.b@1.0.0'];
        await service.checkForUpdates();
        expect(lookups).to.have.length(1);
        expect(lookups[0].query).to.deep.equal({ extensionId: 'a.b', includeAllVersions: true, targetPlatform: 'linux-x64' });
        expect(lookups[0].options).to.deep.equal({ includePreRelease: false, newerThan: '1.0.0' });
    });

    it('limits the lookup to versions newer than the highest installed one', async () => {
        installed = ['a.b@1.9.0', 'a.b@1.10.0', 'a.b@1.2.0'];
        uninstalled.add('a.b@1.10.0');
        await service.checkForUpdates();
        expect(lookups[0].options?.newerThan).to.equal('1.10.0');
    });

    it('does not query built-in extensions', async () => {
        installed = ['a.b@1.0.0', 'c.d@1.0.0'];
        builtIns.add('a.b');
        await service.checkForUpdates();
        expect(lookups.map(l => l.query.extensionId)).to.deep.equal(['c.d']);
    });

    it('does not query extensions pending uninstallation', async () => {
        installed = ['a.b@1.0.0', 'c.d@1.0.0', 'c.d@1.1.0'];
        uninstalled.add('a.b@1.0.0');
        uninstalled.add('c.d@1.0.0');
        await service.checkForUpdates();
        // c.d still has a version that is not uninstalled, a.b has none
        expect(lookups.map(l => l.query.extensionId)).to.deep.equal(['c.d']);
    });

    it('queries each id once even when several versions are installed', async () => {
        installed = ['a.b@1.0.0', 'a.b@1.1.0'];
        await service.checkForUpdates();
        expect(lookups).to.have.length(1);
    });

    it('is not outdated when the latest version is not newer', async () => {
        installed = ['a.b@1.1.0', 'c.d@1.1.0'];
        results.set('a.b', raw('a.b', '1.1.0'));
        results.set('c.d', raw('c.d', '1.0.0'));
        await service.checkForUpdates();
        expect(service.getOutdatedIds()).to.deep.equal([]);
        expect(service.getLatestVersion('a.b')).to.equal('1.1.0');
        expect(service.isOutdated('c.d')).to.be.false;
    });

    it('is not outdated when a version is not valid semver', async () => {
        installed = ['a.b@foo', 'c.d@1.0.0'];
        results.set('a.b', raw('a.b', '1.0.0'));
        results.set('c.d', raw('c.d', 'bar'));
        await service.checkForUpdates();
        expect(service.getOutdatedIds()).to.deep.equal([]);
        // an extension whose installed version cannot be compared is not looked up at all
        expect(lookups.map(l => l.query.extensionId)).to.deep.equal(['c.d']);
    });

    it('is not outdated once the new version is installed next to the old one', async () => {
        installed = ['a.b@1.0.0', 'a.b@1.1.0'];
        results.set('a.b', raw('a.b', '1.1.0'));
        await service.checkForUpdates();
        expect(service.isOutdated('a.b')).to.be.false;
    });

    it('skips ids the registry does not know and continues', async () => {
        installed = ['a.b@1.0.0', 'c.d@1.0.0', 'e.f@1.0.0'];
        results.set('a.b', undefined);
        results.set('c.d', { error: 'not found' } as VSXExtensionRaw);
        results.set('e.f', raw('e.f', '2.0.0'));
        expect(await service.checkForUpdates()).to.be.true;
        expect(service.getOutdatedIds()).to.deep.equal(['e.f']);
        expect(service.getLatestVersion('a.b')).to.be.undefined;
        expect(service.getLatestVersion('c.d')).to.be.undefined;
    });

    it('continues after a rejected lookup and reports that not everything was checked', async () => {
        installed = ['a.b@1.0.0', 'c.d@1.0.0'];
        results.set('a.b', new Error('boom'));
        results.set('c.d', raw('c.d', '2.0.0'));
        expect(await service.checkForUpdates()).to.be.false;
        expect(service.getOutdatedIds()).to.deep.equal(['c.d']);
    });

    it('reports a rejected lookup that is not followed by another one', async () => {
        installed = ['a.b@1.0.0', 'c.d@1.0.0', 'e.f@1.0.0', 'g.h@1.0.0', 'i.j@1.0.0'];
        results.set('c.d', new Error('boom'));
        results.set('g.h', new Error('boom'));
        expect(await service.checkForUpdates()).to.be.false;
        expect(lookups).to.have.length(5);
    });

    it('keeps checking the other extensions when three of them are always rejected', async () => {
        const rejected = ['a.b', 'c.d', 'e.f'];
        const answered = ['g.h', 'i.j', 'k.l', 'm.n', 'o.p', 'q.r'];
        installed = [...rejected, ...answered].map(id => `${id}@1.0.0`);
        rejected.forEach(id => results.set(id, new Error('unknown extension')));
        results.set('g.h', raw('g.h', '2.0.0'));
        results.set('q.r', raw('q.r', '2.0.0'));
        expect(await service.checkForUpdates()).to.be.false;
        // the three rejections come first, while a lookup that gets answered is still running
        expect(lookups).to.have.length(9);
        expect(service.getOutdatedIds()).to.deep.equal(['g.h', 'q.r']);
    });

    it('resolves false when the only lookup is rejected', async () => {
        installed = ['a.b@1.0.0'];
        results.set('a.b', new Error('boom'));
        expect(await service.checkForUpdates()).to.be.false;
    });

    it('resolves false when both lookups are rejected', async () => {
        installed = ['a.b@1.0.0', 'c.d@1.0.0'];
        results.set('a.b', new Error('boom'));
        results.set('c.d', new Error('boom'));
        expect(await service.checkForUpdates()).to.be.false;
    });

    it('resolves false when one of two lookups is rejected and the other resolves', async () => {
        installed = ['a.b@1.0.0', 'c.d@1.0.0'];
        results.set('a.b', new Error('boom'));
        results.set('c.d', raw('c.d', '1.0.0'));
        expect(await service.checkForUpdates()).to.be.false;
        expect(lookups).to.have.length(2);
    });

    it('resolves false when the application platform cannot be determined', async () => {
        installed = ['a.b@1.0.0'];
        platformError = new Error('no platform');
        expect(await service.checkForUpdates()).to.be.false;
        expect(lookups).to.have.length(0);
    });

    it('stops after three consecutive rejections when no lookup was answered and keeps results of earlier runs', async () => {
        installed = ['a.b@1.0.0'];
        results.set('a.b', raw('a.b', '2.0.0'));
        await service.checkForUpdates();
        lookups = [];

        installed = ['a.b@1.0.0', 'c.d@1.0.0', 'e.f@1.0.0', 'g.h@1.0.0', 'i.j@1.0.0', 'k.l@1.0.0', 'm.n@1.0.0', 'o.p@1.0.0'];
        for (const id of ['a.b', 'c.d', 'e.f', 'g.h', 'i.j', 'k.l', 'm.n', 'o.p']) {
            results.set(id, new Error('boom'));
        }
        expect(await service.checkForUpdates()).to.be.false;
        expect(lookups.length).to.be.lessThan(8);
        expect(service.getLatestVersion('a.b')).to.equal('2.0.0');
        expect(service.getOutdatedIds()).to.deep.equal(['a.b']);
    });

    it('goes on when a lookup that was already running is answered after three rejections', async () => {
        const ids = Array.from({ length: 10 }, (_, i) => `p.e${i}`);
        installed = ids.map(id => `${id}@1.0.0`);
        deferred = new Map();
        const flush = () => new Promise(resolve => setTimeout(resolve, 0));
        let settled = false;
        const run = service.checkForUpdates().finally(() => settled = true);
        await flush();
        expect(lookups).to.have.length(4);
        deferred.get('p.e0')!.reject(new Error('boom'));
        deferred.get('p.e1')!.reject(new Error('boom'));
        await flush();
        expect(lookups).to.have.length(6);
        deferred.get('p.e2')!.reject(new Error('boom'));
        await flush();
        // nothing was answered yet: the worker of p.e2 does not start another lookup
        expect(lookups).to.have.length(6);
        const answered = new Set(['p.e0', 'p.e1', 'p.e2']);
        while (!settled) {
            for (const [id, entry] of deferred) {
                if (!answered.has(id)) {
                    answered.add(id);
                    entry.resolve(id === 'p.e3' ? raw(id, '2.0.0') : undefined);
                }
            }
            await flush();
        }
        expect(await run).to.be.false;
        expect(lookups).to.have.length(10);
        expect(service.getOutdatedIds()).to.deep.equal(['p.e3']);
    });

    it('removes a cached entry when the registry no longer offers the extension', async () => {
        installed = ['a.b@1.0.0', 'c.d@1.0.0'];
        results.set('a.b', raw('a.b', '1.1.0'));
        results.set('c.d', raw('c.d', '1.1.0'));
        await service.checkForUpdates();
        expect(service.getOutdatedIds()).to.deep.equal(['a.b', 'c.d']);
        results.set('a.b', undefined);
        results.set('c.d', { error: 'gone' } as VSXExtensionRaw);
        const before = changes;
        expect(await service.checkForUpdates()).to.be.true;
        expect(service.getLatestVersion('a.b')).to.be.undefined;
        expect(service.getLatestVersion('c.d')).to.be.undefined;
        expect(service.getOutdatedIds()).to.deep.equal([]);
        expect(changes).to.equal(before + 1);
    });

    it('keeps a cached entry when its lookup is rejected', async () => {
        installed = ['a.b@1.0.0', 'c.d@1.0.0'];
        results.set('a.b', raw('a.b', '1.1.0'));
        results.set('c.d', raw('c.d', '1.0.0'));
        await service.checkForUpdates();
        results.set('a.b', new Error('boom'));
        expect(await service.checkForUpdates()).to.be.false;
        expect(service.getLatestVersion('a.b')).to.equal('1.1.0');
        expect(service.getOutdatedIds()).to.deep.equal(['a.b']);
    });

    it('is no longer outdated once all its versions are pending uninstallation', async () => {
        installed = ['a.b@1.0.0'];
        results.set('a.b', raw('a.b', '1.1.0'));
        await service.checkForUpdates();
        expect(service.isOutdated('a.b')).to.be.true;
        const before = changes;
        uninstalled.add('a.b@1.0.0');
        modelEmitter.fire();
        expect(service.isOutdated('a.b')).to.be.false;
        expect(service.getOutdatedIds()).to.deep.equal([]);
        expect(changes).to.equal(before + 1);
    });

    it('runs at most four lookups at once', async () => {
        const ids = Array.from({ length: 10 }, (_, i) => `p.e${i}`);
        installed = ids.map(id => `${id}@1.0.0`);
        deferred = new Map();
        const run = service.checkForUpdates();
        for (let i = 0; i < 10; i++) {
            const pending = [...deferred.entries()];
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(inFlight).to.be.at.most(VSXExtensionsUpdateServiceImpl.MAX_CONCURRENT_LOOKUPS);
            // resolve whatever is outstanding
            for (const [id, d] of pending) {
                d.resolve(raw(id, '1.0.0'));
                deferred.delete(id);
            }
        }
        expect(await run).to.be.true;
        expect(maxInFlight).to.equal(4);
        expect(lookups).to.have.length(10);
    });

    it('shares one run between concurrent calls', async () => {
        installed = ['a.b@1.0.0', 'c.d@1.0.0'];
        const [first, second] = await Promise.all([service.checkForUpdates(), service.checkForUpdates()]);
        expect(first).to.be.true;
        expect(second).to.be.true;
        expect(lookups).to.have.length(2);
    });

    it('fires onDidChange only when the outdated set changes', async () => {
        installed = ['a.b@1.0.0'];
        results.set('a.b', raw('a.b', '1.1.0'));
        await service.checkForUpdates();
        expect(changes).to.equal(1);
        await service.checkForUpdates();
        expect(changes).to.equal(1);
        installed = [];
        modelEmitter.fire();
        expect(changes).to.equal(2);
        expect(service.getOutdatedIds()).to.deep.equal([]);
    });

    it('does not query the registry when the model changes', async () => {
        installed = ['a.b@1.0.0'];
        results.set('a.b', raw('a.b', '1.1.0'));
        await service.checkForUpdates();
        lookups = [];
        modelEmitter.fire();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(lookups).to.have.length(0);
    });

    it('installUpdate installs the cached latest version', async () => {
        installed = ['a.b@1.0.0'];
        results.set('a.b', raw('a.b', '1.1.0'));
        await service.checkForUpdates();
        expect(await service.installUpdate('a.b')).to.be.true;
        expect(installCalls).to.deep.equal([[VSCodeExtensionUri.fromId('a.b').toString(), undefined, { version: '1.1.0' }]]);
    });

    it('installUpdate returns false on DuplicateExtensionError', async () => {
        installed = ['a.b@1.0.0'];
        results.set('a.b', raw('a.b', '1.1.0'));
        await service.checkForUpdates();
        installError = DuplicateExtensionError.create('already installed');
        expect(await service.installUpdate('a.b')).to.be.false;
    });

    it('installUpdate returns false without calling the server when not outdated', async () => {
        installed = ['a.b@1.0.0'];
        expect(await service.installUpdate('a.b')).to.be.false;
        expect(installCalls).to.have.length(0);
    });
});
