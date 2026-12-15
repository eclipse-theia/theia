// *****************************************************************************
// Copyright (C) 2018 Ericsson and others.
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

/* eslint-disable @typescript-eslint/no-explicit-any */

import { JSONValue } from '@lumino/coreutils';
import { inject, injectable, interfaces, postConstruct, named, optional } from 'inversify';
import { Disposable, DisposableCollection } from '../disposable.js';
import { Emitter, Event } from '../event.js';
import { Deferred, isThenable } from '../promise-util.js';
import { MaybePromise } from '../types.js';
import URI from '../uri.js';
import { PreferenceLanguageOverrideService } from './preference-language-override-service.js';
import { PreferenceProvider, PreferenceProviderDataChange, PreferenceProviderDataChanges, PreferenceResolveResult, PreferenceUtils } from './preference-provider.js';
import { PreferenceSchemaService } from './preference-schema.js';
import { BuiltInPreferenceScopeDescriptor, PreferenceScope, PreferenceScopeDescriptor, PreferenceScopeId } from './preference-scope.js';
import { PreferenceConfigurations } from './preference-configurations.js';
import { deepFreeze } from '../objects.js';
import { ILogger } from '../logger.js';

type AtLeastOneKey<T> = {
    [K in keyof T]: Pick<T, K> & Partial<Omit<T, K>>
}[keyof T];

interface PreferenceGetOptionsRaw<T> {
    /** Value to return when no stored value exists for the preference. */
    fallback: T | undefined;
    /** URI of the resource for which to retrieve the preference. */
    resource: string | undefined;
    /** Language-override identifier (e.g. `'typescript'`). */
    override: string | undefined;
}

/**
 * Options for {@link PreferenceService.get()}. At least one of the keys has to be present.
 */
export type PreferenceGetOptions<T> = AtLeastOneKey<PreferenceGetOptionsRaw<T>>;

/**
 * Representation of a preference change. A preference value can be set to `undefined` for a specific scope.
 * This means that the value from a more general scope will be used.
 *
 * @typeParam S the scopes of the preference service that reports the change.
 */
export interface PreferenceChange<S extends PreferenceScopeId = PreferenceScope> {
    readonly preferenceName: string;
    readonly scope: S;
    /**
     * URIs of the scopes in which this change applies.
     */
    readonly domain?: string[];

    /**
     * Tests wether the given resource is affected by the preference change.
     * @param resourceUri the uri of the resource to test.
     */
    affects(resourceUri?: string, overrideIdentifier?: string): boolean;
    readonly affectedOverrides: readonly string[];
}

export class PreferenceChangeImpl implements PreferenceChange {
    protected readonly change: PreferenceProviderDataChange;
    constructor(change: PreferenceProviderDataChange, readonly affectedOverrides: readonly string[]) {
        this.change = deepFreeze(change);
    }

    get preferenceName(): string {
        return this.change.preferenceName;
    }
    get scope(): PreferenceScope {
        return this.change.scope;
    }
    get domain(): string[] | undefined {
        return this.change.domain;
    }

    affects(resourceUri?: string, overrideIdentifier?: string): boolean {
        const resourcePath = resourceUri && new URI(resourceUri).path;
        const domain = this.change.domain;
        const affectsResource = !resourcePath || !domain || domain.some(uri => new URI(uri).path.relativity(resourcePath) >= 0);
        const affectsOverride = !overrideIdentifier || this.affectedOverrides.includes(overrideIdentifier);
        return affectsResource && affectsOverride;
    }
}

export type PreferenceChanges<S extends PreferenceScopeId = PreferenceScope> = PreferenceChange<S>[];

/**
 * The IDs of the scopes described by `D`.
 */
export type PreferenceScopeOf<D extends PreferenceScopeDescriptor> = D['id'];

/**
 * A preference service over any set of scopes. `D` is the union of the descriptors of its scopes, which give each
 * scope's ID and the key under which {@link GenericPreferenceService.inspect} reports the value in that scope.
 *
 * {@link PreferenceService} is this service over the built-in scopes. Code that works with a preference service whatever
 * its scopes takes `GenericPreferenceService<PreferenceScopeDescriptor>`, which accepts a `PreferenceService` too.
 *
 * @typeParam D the descriptors of the service's scopes.
 */
export interface GenericPreferenceService<D extends PreferenceScopeDescriptor> extends Disposable {
    /**
     * Promise indicating whether the service successfully initialized.
     */
    readonly ready: Promise<void>;
    /**
     * Indicates whether the service has successfully initialized. Will be `true` when {@link PreferenceService.ready the `ready` Promise} resolves.
     */
    readonly isReady: boolean;
    /**
     * Retrieve the stored value for the given preference.
     *
     * @param preferenceName the preference identifier.
     * @param options optional lookup options.
     *   - `fallback` – value to return when no stored value exists.
     *   - `resource` – URI of the resource for which the preference is stored (enables per-resource values, e.g. `files.encoding`).
     *   - `override` – language-override identifier (e.g. `'typescript'`).
     *
     * @returns the stored value when it exists, otherwise `options.fallback` (or `undefined` when no fallback is given).
     */
    get(preferenceName: string, defaultValue: string): string;
    get(preferenceName: string, defaultValue: number): number;
    get(preferenceName: string, defaultValue: boolean): boolean;
    get<T extends string | number | boolean>(preferenceName: string, defaultValue: T): T;
    get<T extends unknown[]>(preferenceName: string, defaultValue: T): T;
    get<T>(preferenceName: string, options: PreferenceGetOptions<T> & { fallback: T }): T;
    get<T>(preferenceName: string, options?: PreferenceGetOptions<T>): T | undefined;
    /**
     * Sets the given preference to the given value in the given scope, and only there. A value set for the preference in a
     * scope that takes precedence stays in place, so the new value may not take effect. Use {@link updateValue} to make a
     * value take effect.
     *
     * @param preferenceName the preference identifier.
     * @param value the new value of the preference.
     * @param scope the scope for which the value shall be set, i.e. user, workspace etc.
     * When the folder scope is specified a resourceUri must be provided.
     * @param resourceUri the uri of the resource for which the preference is stored. This used to store
     * a potentially different value for the same preference for different resources, for example `files.encoding`.
     * @param overrideIdentifier the identifier of the override to use.
     *
     * @returns a promise which resolves to `undefined` when setting the preference was successful. Otherwise it rejects
     * with an error.
     */
    set(preferenceName: string, value: any, scope?: PreferenceScopeOf<D>, resourceUri?: string, overrideIdentifier?: string): Promise<void>;

    /**
     * Determines and applies the changes necessary to apply `value` to either the `resourceUri` supplied or the active session.
     * The value is never written to a transient scope (see {@link PreferenceProvider.transient}):
     * if there is no setting for the `preferenceName`, the change will be applied in user scope.
     * If there is a setting conflicting with the specified `value`, the change will be applied in the most specific scope with a conflicting value.
     * The values in transient scopes that take precedence over the written scope, such as Session, are then removed,
     * so that the new value takes effect.
     *
     * The scope is chosen among the values currently in effect. A value of a `restricted` preference in the settings of an
     * untrusted workspace is left out, so the change goes to another scope; once the workspace is trusted, that value can
     * take precedence over it.
     *
     * The value may be written to the settings of the workspace, which are shared with whoever opens it and only apply once it is trusted.
     * To record a decision of the user, such as a consent, use {@link set} with the User scope instead.
     *
     * @param preferenceName the identifier of the preference to modify.
     * @param value the value to which to set the preference. `undefined` will reset the preference to its default value.
     * @param resourceUri the uri of the resource to which the change is to apply. If none is provided, folder scope will be ignored.
     * @param overrideIdentifier the identifier of the override to use.
     */
    updateValue(preferenceName: string, value: any, resourceUri?: string, overrideIdentifier?: string): Promise<void>

    /**
     * Registers a callback which will be called whenever a preference is changed.
     */
    onPreferenceChanged: Event<PreferenceChange<PreferenceScopeOf<D>>>;
    /**
     * Registers a callback which will be called whenever one or more preferences are changed.
     */
    onPreferencesChanged: Event<PreferenceChanges<PreferenceScopeOf<D>>>;
    /**
     * Retrieve the stored value for the given preference and resourceUri in all available scopes.
     *
     * @param preferenceName the preference identifier.
     * @param resourceUri the uri of the resource for which the preference is stored.
     * @param overrideIdentifier the identifier of the override to use.
     * Values for the override are returned where defined, values of the base preference otherwise.
     *
     * @return an object containing the value of the given preference for all scopes.
     */
    inspect<T extends JSONValue>(preferenceName: string, resourceUri?: string, overrideIdentifier?: string): GenericPreferenceInspection<D, T> | undefined;
    /**
     * For behavior, see {@link GenericPreferenceService.inspect}.
     *
     * @returns the value in the scope specified.
     */
    inspectInScope<T extends JSONValue>(preferenceName: string, scope: PreferenceScopeOf<D>, resourceUri?: string, overrideIdentifier?: string): T | undefined

    /**
     * Retrieve the stored value for the given preference and resourceUri.
     *
     * @param preferenceName the preference identifier.
     * @param defaultValue the value to return when no value for the given preference is stored.
     * @param resourceUri the uri of the resource for which the preference is stored. This used to retrieve
     * a potentially different value for the same preference for different resources, for example `files.encoding`.
     * @param overrideIdentifier the identifier of the override to use.
     *
     * @returns an object containing the value stored for the given preference and resourceUri when it exists,
     * otherwise the given default value. If determinable the object will also contain the uri of the configuration
     * resource in which the preference was stored.
     */
    resolve<T>(preferenceName: string, defaultValue?: T, resourceUri?: string, overrideIdentifier?: string): PreferenceResolveResult<T>;
    /**
     * Returns the uri of the configuration resource for the given scope and optional resource uri.
     *
     * @param scope the PreferenceScope to query for.
     * @param resourceUri the optional uri of the resource-specific preference handling
     * @param sectionName the optional preference section to query for.
     *
     * @returns the uri of the configuration resource for the given scope and optional resource uri it it exists,
     * `undefined` otherwise.
     */
    getConfigUri(scope: PreferenceScopeOf<D>, resourceUri?: string, sectionName?: string): URI | undefined;

    /**
     * The service's scopes and their providers, from lowest to highest precedence. The list is complete once the
     * service is {@link GenericPreferenceService.ready ready}.
     *
     * Use it to build a service that adds scopes on top of this one, see {@link PreferenceServiceFactory}.
     */
    getSources(): readonly PreferenceSource<D>[];
}

export const PreferenceService = Symbol('PreferenceService');
/**
 * Service to manage preferences including, among others, getting and setting preference values as well
 * as listening to preference changes.
 *
 * Depending on your use case you might also want to look at {@link createPreferenceProxy} with which
 * you can easily create a typesafe schema-based interface for your preferences. Internally the proxy
 * uses the PreferenceService so both approaches are compatible.
 */
export interface PreferenceService extends GenericPreferenceService<BuiltInPreferenceScopeDescriptor> {
    /**
     * Retrieve the stored value for the given preference and resourceUri in all available scopes.
     *
     * @param preferenceName the preference identifier.
     * @param resourceUri the uri of the resource for which the preference is stored.
     * @param overrideIdentifier the identifier of the override to use.
     * Values for the override are returned where defined, values of the base preference otherwise.
     *
     * @return an object containing the value of the given preference for all scopes.
     */
    inspect<T extends JSONValue>(preferenceName: string, resourceUri?: string, overrideIdentifier?: string): PreferenceInspection<T> | undefined;
}

/**
 * Return type of {@link GenericPreferenceService.inspect}: the value in each scope, as `${key}Value` for the scope's
 * inspection key, and the value that applies.
 * The value in a scope is `undefined` when the scope doesn't set the preference or the service doesn't have the scope.
 *
 * When the scopes aren't known, i.e. for `PreferenceScopeDescriptor`, only `preferenceName` and `value` are typed.
 * Use {@link GenericPreferenceInspection.getValue} to read the value in a scope.
 *
 * @typeParam D the descriptors of the service's scopes.
 */
export type GenericPreferenceInspection<D extends PreferenceScopeDescriptor, T = JSONValue> = (string extends D['inspectionKey'] ? unknown : {
    readonly [K in D['inspectionKey'] as `${K}Value`]?: T | undefined;
}) & {
    /**
     * The preference identifier.
     */
    readonly preferenceName: string;
    /**
     * The value that is active, i.e. the value that {@link GenericPreferenceService.get} returns.
     * Object values are merged across scopes.
     */
    readonly value: T | undefined;
};

export namespace GenericPreferenceInspection {
    /**
     * @returns the value that `inspection` reports for the scope with the given inspection key.
     */
    export function getValue<T>(inspection: GenericPreferenceInspection<PreferenceScopeDescriptor, T>, inspectionKey: string): T | undefined {
        return (inspection as unknown as Record<string, T | undefined>)[`${inspectionKey}Value`];
    }
}

/**
 * Return type of the {@link PreferenceService.inspect} call.
 * It is the {@link GenericPreferenceInspection} of the built-in scopes, with the fields spelled out.
 */
export interface PreferenceInspection<T = JSONValue> {
    /**
     * The preference identifier.
     */
    preferenceName: string,
    /**
     * Value in default scope.
     */
    defaultValue: T | undefined,
    /**
     * Value in user scope.
     */
    globalValue: T | undefined,
    /**
     * Value in workspace scope.
     */
    workspaceValue: T | undefined,
    /**
     * Value in folder scope.
     */
    workspaceFolderValue: T | undefined,
    /**
     * Value in session scope (in-memory, set via `--session-preference`).
     */
    sessionValue?: T | undefined,
    /**
     * The value that is active, i.e. the value that {@link PreferenceService.get} returns.
     * Object values are merged across scopes.
     */
    value: T | undefined;
}

export type PreferenceInspectionScope = keyof Omit<PreferenceInspection<unknown>, 'preferenceName'>;

/**
 * We cannot load providers directly in the case if they depend on `PreferenceService` somehow.
 * It allows to load them lazily after DI is configured.
 */
export const PreferenceProviderProvider = Symbol('PreferenceProviderProvider');
export type PreferenceProviderProvider = (scope: PreferenceScope, uri?: URI) => PreferenceProvider | undefined;

/**
 * A scope of a preference service, described by `D`, together with the provider that supplies its values.
 * The provider must report its changes with the source's `id` as their scope. A service never disposes the providers of its sources.
 */
export type PreferenceSource<D extends PreferenceScopeDescriptor = PreferenceScopeDescriptor> = D & {
    readonly provider: PreferenceProvider;
};

/**
 * Options of a {@link PreferenceServiceImpl} built by the {@link PreferenceServiceFactory}.
 * Without them, the service uses the scopes in `ValidPreferenceScopes` and their bound providers.
 */
export const PreferenceServiceOptions = Symbol('PreferenceServiceOptions');
export interface PreferenceServiceOptions {
    /**
     * The scopes of the service and their providers, from lowest to highest precedence. Scope IDs must be unique.
     * Given as a promise, the service has no scopes until it resolves, and becomes ready after that.
     */
    readonly sources: MaybePromise<readonly PreferenceSource[]>;
}

/**
 * Creates a preference service over the given sources, from lowest to highest precedence.
 * To add scopes on top of the application's preferences, pass the sources of the root service followed by the new ones.
 * The root service's sources are only complete once it is ready, so wait for that if it isn't:
 *
 * ```ts
 * const sources = () => [...preferenceService.getSources(), { id: 'chat', inspectionKey: 'chat', provider: chatLayer }];
 * const service = factory(preferenceService.isReady ? sources() : preferenceService.ready.then(sources));
 * ```
 *
 * Dispose the service when it is no longer needed. Disposing it doesn't dispose the providers.
 */
export const PreferenceServiceFactory = Symbol('PreferenceServiceFactory');
export type PreferenceServiceFactory = <D extends PreferenceScopeDescriptor>(sources: MaybePromise<readonly PreferenceSource<D>[]>) => GenericPreferenceService<D>;

/**
 * Binds the {@link PreferenceServiceFactory}. Each service it creates is a {@link PreferenceServiceImpl} in a child container
 * that holds its {@link PreferenceServiceOptions}.
 */
export function bindPreferenceServiceFactory(bind: interfaces.Bind): void {
    bind(PreferenceServiceFactory).toFactory(({ container }) =>
        <D extends PreferenceScopeDescriptor>(sources: MaybePromise<readonly PreferenceSource<D>[]>): GenericPreferenceService<D> => {
            const child = container.createChild();
            child.bind<PreferenceServiceOptions>(PreferenceServiceOptions).toConstantValue({ sources });
            child.bind(PreferenceServiceImpl).toSelf().inSingletonScope();
            return child.get(PreferenceServiceImpl) as unknown as GenericPreferenceService<D>;
        });
}

@injectable()
export class PreferenceServiceImpl implements PreferenceService {

    protected readonly onPreferenceChangedEmitter = new Emitter<PreferenceChange>();
    readonly onPreferenceChanged = this.onPreferenceChangedEmitter.event;

    protected readonly onPreferencesChangedEmitter = new Emitter<PreferenceChanges>();
    readonly onPreferencesChanged = this.onPreferencesChangedEmitter.event;

    protected readonly toDispose = new DisposableCollection(this.onPreferenceChangedEmitter, this.onPreferencesChangedEmitter);

    @inject(PreferenceSchemaService)
    protected readonly schemaService: PreferenceSchemaService;

    @inject(PreferenceProviderProvider)
    protected readonly providerProvider: PreferenceProviderProvider;

    @inject(PreferenceConfigurations)
    protected readonly configurations: PreferenceConfigurations;

    @inject(PreferenceLanguageOverrideService)
    protected readonly preferenceOverrideService: PreferenceLanguageOverrideService;

    @inject(ILogger) @named('core:PreferenceServiceImpl')
    protected readonly logger: ILogger;

    @inject(PreferenceServiceOptions) @optional()
    protected readonly options: PreferenceServiceOptions | undefined;

    protected readonly preferenceProviders = new Map<PreferenceScopeId, PreferenceProvider>();
    protected readonly sources: PreferenceSource[] = [];
    /**
     * The IDs of the service's scopes, from lowest to highest precedence. Precedence is the position in this list.
     */
    protected scopes: readonly PreferenceScopeId[] = [];

    protected async initializeProviders(): Promise<void> {
        try {
            if (this.options) {
                // The providers of given sources exist already, so values resolve as soon as the sources are known.
                const given = this.options.sources;
                const sources: readonly PreferenceSource[] = isThenable<readonly PreferenceSource[]>(given) ? await given : given as readonly PreferenceSource[];
                if (this.toDispose.disposed) {
                    return;
                }
                this.scopes = sources.map(source => source.id);
                sources.forEach(source => this.addSource(source));
            } else {
                // The Default provider is registered at once, as it does not resolve this service, so that the schema defaults
                // are available to a `get()` in the same resolution pass, e.g. from another service's `postConstruct`.
                if (this.scopes.includes(PreferenceScope.Default)) {
                    this.addProvider(PreferenceScope.Default);
                }
                // Let Inversify cache this singleton before the other providers resolve it recursively.
                await Promise.resolve();
                for (const scope of this.scopes) {
                    if (scope !== PreferenceScope.Default) {
                        this.addProvider(scope);
                    }
                }
            }
            // The providers initialize independently of each other: wait for all of them at once,
            // so that their requests to the backend overlap instead of adding up.
            await Promise.all(this.sources.map(source => source.provider.ready));
            this._ready.resolve();
            this._isReady = true;
        } catch (e) {
            this._ready.reject(e);
        }
    }

    protected addProvider(scope: PreferenceScopeId): void {
        const source = this.findSource(scope);
        if (source) {
            this.addSource(source);
        } else {
            this.logger.warn(`No preference provider bound for ${this.getScopeName(scope)}`);
        }
    }

    @postConstruct()
    protected init(): void {
        if (!this.options) {
            this.scopes = this.schemaService.validScopes;
        }
        // A service may be disposed before it is ready. Only those who await `ready` need to learn about it.
        this._ready.promise.catch(() => { });
        this.toDispose.push(Disposable.create(() => this._ready.reject(new Error('preference service is disposed'))));
        this.initializeProviders();
    }

    protected addSource(source: PreferenceSource): void {
        this.sources.push(source);
        this.preferenceProviders.set(source.id, source.provider);
        this.toDispose.push(source.provider.onDidPreferencesChanged(changes =>
            this.reconcilePreferences(changes)
        ));
    }

    protected findSource(scope: PreferenceScopeId): PreferenceSource | undefined {
        const provider = this.providerProvider(scope as PreferenceScope);
        return provider && { id: scope, inspectionKey: PreferenceScope.getInspectionKey(scope as PreferenceScope), provider };
    }

    getSources(): readonly PreferenceSource<BuiltInPreferenceScopeDescriptor>[] {
        return [...this.sources] as PreferenceSource<BuiltInPreferenceScopeDescriptor>[];
    }

    protected getScopeName(scope: PreferenceScopeId): string {
        return PreferenceScope.is(scope) ? PreferenceScope.getName(scope) : scope;
    }

    /**
     * @returns the key under which {@link inspect} reports the value in the given scope.
     */
    protected getInspectionKey(scope: PreferenceScopeId): string {
        const source = this.sources.find(candidate => candidate.id === scope);
        return source ? source.inspectionKey : PreferenceScope.getInspectionKey(scope as PreferenceScope);
    }

    /**
     * @returns the scopes that {@link inspect} reports. The root service reports every built-in scope, as it always has.
     */
    protected getInspectedScopes(): readonly PreferenceScopeId[] {
        return this.options ? this.scopes : PreferenceScope.getScopes();
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    protected readonly _ready = new Deferred<void>();
    get ready(): Promise<void> {
        return this._ready.promise;
    }

    protected _isReady = false;
    get isReady(): boolean {
        return this._isReady;
    }

    protected getAffectedOverrides(change: PreferenceProviderDataChange): string[] {
        if (change.overrideIdentifier) { // changes to overrides never affect other overrides
            return [change.overrideIdentifier];
        }
        const preference = this.schemaService.getSchemaProperty(change.preferenceName);
        // Non-overridable preferences apply in every language context.
        if (preference && !preference.overridable) {
            return [...this.schemaService.overrideIdentifiers];
        }
        const affectedOverrides: string[] = [];
        for (const overrideId of this.schemaService.overrideIdentifiers) {
            if (!this.doHas(change.preferenceName, undefined, overrideId)) {
                affectedOverrides.push(overrideId);
            }
        }
        return affectedOverrides;
    }

    protected reconcilePreferences(changes: PreferenceProviderDataChanges): void {
        const changesToEmit: PreferenceChanges = [];
        // Precedence is the position in the service's list of scopes, not the value of the scope.
        const scopes = this.scopes;

        for (const change of changes) {
            const changePosition = scopes.indexOf(change.scope);
            if (changePosition < 0) {
                // Values in scopes that aren't valid here are never resolved.
                continue;
            }
            for (let position = scopes.length - 1; position >= 0; position--) {
                const scope = scopes[position];
                const provider = this.getProvider(scope);
                if (provider) {
                    const scopeValue: JSONValue | undefined = provider.get(change.preferenceName, undefined, change.overrideIdentifier);
                    if (position > changePosition && scopeValue !== undefined) {
                        const preference = this.schemaService.getSchemaProperty(change.preferenceName);
                        if (!preference?.type || preference.type === 'object' || preference.type === 'array'
                            || Array.isArray(preference.type) && preference.type.some(candidate => candidate === 'object' || candidate === 'array')) {
                            // Merge object/array preferences
                            changesToEmit.push(new PreferenceChangeImpl({ ...change }, this.getAffectedOverrides(change)));
                        }
                        break;
                    }
                    // Handle changes in the same scope
                    if (position === changePosition) {
                        const hasNewValue = change.newValue !== undefined || scope === PreferenceScope.Default;
                        const isResetToUndefined = change.newValue === undefined && scopeValue === undefined; // is reset to undefined (no default value)
                        if (hasNewValue || isResetToUndefined) {
                            changesToEmit.push(new PreferenceChangeImpl({ ...change }, this.getAffectedOverrides(change)));
                            break;
                        }
                    }
                    // Handle fallback to more general scope when preference is reset
                    if (position < changePosition && change.newValue === undefined && scopeValue !== undefined) {
                        // preference is changed to `undefined`, use the value from a more general scope
                        changesToEmit.push(new PreferenceChangeImpl({ ...change, scope: scope as PreferenceScope }, this.getAffectedOverrides(change)));
                        break;
                    }
                }
            }
        }

        // emit the changes
        if (changesToEmit.length > 0) {
            this.onPreferencesChangedEmitter.fire(changesToEmit);
        }
        changesToEmit.forEach(change => this.onPreferenceChangedEmitter.fire(change));
    }

    protected getProvider(scope: PreferenceScopeId): PreferenceProvider | undefined {
        return this.preferenceProviders.get(scope);
    }

    has(preferenceName: string, resourceUri?: string, overrideIdentifier?: string): boolean {
        return this.get(preferenceName, { resource: resourceUri, override: overrideIdentifier }) !== undefined;
    }

    get(preferenceName: string, defaultValue: string): string;
    get(preferenceName: string, defaultValue: number): number;
    get(preferenceName: string, defaultValue: boolean): boolean;
    get<T extends string | number | boolean>(preferenceName: string, defaultValue: T): T;
    get<T extends unknown[]>(preferenceName: string, defaultValue: T): T;
    get<T>(preferenceName: string, options: PreferenceGetOptions<T> & { fallback: T }): T;
    get<T>(preferenceName: string, options?: PreferenceGetOptions<T>): T | undefined;
    get<T>(preferenceName: string, optionsOrFallback?: PreferenceGetOptions<T> | string | number | boolean | T[]): T | undefined {
        let fallback: T | undefined;
        let resource: string | undefined;
        let override: string | undefined;
        if (typeof optionsOrFallback === 'string'
            || typeof optionsOrFallback === 'number'
            || typeof optionsOrFallback === 'boolean'
            || Array.isArray(optionsOrFallback)) {
            fallback = optionsOrFallback as T;
        } else if (optionsOrFallback) {
            ({ fallback, resource, override } = optionsOrFallback);
        }
        return this.resolve<T>(preferenceName, fallback, resource, override).value;
    }

    resolve<T>(preferenceName: string, defaultValue?: T, resourceUri?: string, overrideIdentifier?: string): PreferenceResolveResult<T> {
        const { value, configUri } = this.doResolve(preferenceName, defaultValue, resourceUri, overrideIdentifier);
        if (value === undefined && overrideIdentifier && this.schemaService.overrideIdentifiers.has(overrideIdentifier)) {
            return this.doResolve(preferenceName, defaultValue, resourceUri, undefined);
        }
        return { value, configUri };
    }

    async set(preferenceName: string, value: any, scope: PreferenceScope | undefined, resourceUri?: string, overrideIdentifier?: string): Promise<void> {
        const resolvedScope = scope ?? (!resourceUri ? PreferenceScope.Workspace : PreferenceScope.Folder);
        if (resolvedScope === PreferenceScope.Folder && !resourceUri) {
            throw new Error('Unable to write to Folder Settings because no resource is provided.');
        }
        const provider = this.getProvider(resolvedScope);
        if (provider && await provider.setPreference(preferenceName, value, resourceUri, overrideIdentifier)) {
            return;
        }
        throw new Error(`Unable to write to ${this.getScopeName(resolvedScope)} Settings.`);
    }

    inspect<T extends JSONValue>(preferenceName: string, resourceUri?: string, overrideIdentifier?: string): PreferenceInspection<T> | undefined {
        // The applied value is what `get` returns: `null` counts as a value, objects merge across scopes,
        // and a language-specific value in any scope takes precedence over the plain value.
        const { value } = this.resolve<T>(preferenceName, undefined, resourceUri, overrideIdentifier);
        const inspection: Record<string, unknown> = { preferenceName };
        for (const scope of this.getInspectedScopes()) {
            inspection[`${this.getInspectionKey(scope)}Value`] = this.inspectInScope<T>(preferenceName, scope as PreferenceScope, resourceUri, overrideIdentifier);
        }
        inspection.value = value;
        return inspection as unknown as PreferenceInspection<T>;
    }

    inspectInScope<T extends JSONValue>(preferenceName: string, scope: PreferenceScope, resourceUri?: string, overrideIdentifier?: string): T | undefined {
        const value = this.doInspectInScope<T>(preferenceName, scope, resourceUri, overrideIdentifier);
        if (value === undefined && overrideIdentifier && this.schemaService.overrideIdentifiers.has(overrideIdentifier)) {
            return this.doInspectInScope<T>(preferenceName, scope, resourceUri, undefined);
        }
        return value;
    }

    async updateValue(preferenceName: string, value: any, resourceUri?: string, overrideIdentifier?: string): Promise<void> {
        const inspection = this.inspect<any>(preferenceName, resourceUri, overrideIdentifier);
        // 1. Nothing to do if the value is already in effect, wherever it comes from.
        if (!inspection || PreferenceUtils.deepEqual(inspection.value, value)) {
            return;
        }
        // 2. Choose the persistent scopes to write to, see `getScopesToChange`.
        const targets = this.getScopesToChange(inspection, value);

        // 3. Write. A value equal to the default is removed from User rather than written there.
        const isDeletion = value === undefined
            || (targets.length === 1 && targets[0] === PreferenceScope.User && PreferenceUtils.deepEqual(value, inspection.defaultValue));
        await Promise.all(targets.map(scope => this.set(preferenceName, isDeletion ? undefined : value, scope as PreferenceScope, resourceUri, overrideIdentifier)));

        // 4. Remove the value from the transient scopes that take precedence over what was written, such as Session or a
        // chat's layer, so that it takes effect. Only the exact value is removed: a plain value stays when a language override
        // is written, as the override takes precedence anyway. Without a target, this is above the lowest persistent scope.
        const isTransient = (scope: PreferenceScopeId): boolean => !!this.getProvider(scope)?.transient;
        const lowest = targets.length > 0
            ? Math.min(...targets.map(scope => this.scopes.indexOf(scope)))
            : this.scopes.findIndex(scope => this.getProvider(scope) && !isTransient(scope));
        if (lowest < 0) {
            return;
        }
        const toClear = this.scopes.slice(lowest + 1).filter(scope => isTransient(scope)
            && this.doInspectInScope(preferenceName, scope, resourceUri, overrideIdentifier) !== undefined);
        await Promise.all(toClear.map(scope => this.set(preferenceName, undefined, scope as PreferenceScope, resourceUri, overrideIdentifier)));
    }

    /**
     * Chooses the scopes to which {@link updateValue} writes `intendedValue`, among the scopes whose provider isn't
     * transient: to reset, every one with a value; otherwise the most specific one with a value, or User. Folder only has a
     * value in `inspection` when it was inspected for a resource.
     *
     * A provider leaves out the values that the schema doesn't allow in its scope, so a scope with a value is one where the
     * preference is valid, and the value written there takes effect.
     *
     * @returns no scopes if `intendedValue` is already in effect.
     */
    protected getScopesToChange(inspection: PreferenceInspection<any>, intendedValue: any): PreferenceScope[] {
        if (PreferenceUtils.deepEqual(inspection.value, intendedValue)) {
            return [];
        }
        // Scopes in ascending order of scope breadth.
        const persistentScopes = [...this.scopes].reverse().filter(scope => {
            const provider = this.getProvider(scope);
            return !!provider && !provider.transient;
        }) as PreferenceScope[];
        const isScopeDefined = (scope: PreferenceScope) => this.getScopedValueFromInspection(inspection, scope) !== undefined;
        if (intendedValue === undefined) {
            return persistentScopes.filter(isScopeDefined);
        }
        return [persistentScopes.find(isScopeDefined) ?? PreferenceScope.User];
    }

    protected getScopedValueFromInspection<T>(inspection: PreferenceInspection<T>, scope: PreferenceScope): T | undefined {
        return GenericPreferenceInspection.getValue(inspection, this.getInspectionKey(scope)) as T | undefined;
    }

    protected doHas(preferenceName: string, resourceUri?: string, overrideIdentifier?: string): boolean {
        return this.doGet(preferenceName, undefined, resourceUri, overrideIdentifier) !== undefined;
    }
    protected doInspectInScope<T>(preferenceName: string, scope: PreferenceScopeId, resourceUri?: string, overrideIdentifier?: string): T | undefined {
        const provider = this.getProvider(scope);
        return provider && provider.get<T>(preferenceName, resourceUri, overrideIdentifier);
    }
    protected doGet<T>(preferenceName: string, defaultValue?: T, resourceUri?: string, overrideIdentifier?: string): T | undefined {
        return this.doResolve(preferenceName, defaultValue, resourceUri, overrideIdentifier).value;
    }
    protected doResolve<T>(preferenceName: string, defaultValue?: T, resourceUri?: string, overrideIdentifier?: string): PreferenceResolveResult<T> {
        const result: PreferenceResolveResult<T> = {};
        for (const scope of this.scopes) {
            const provider = this.getProvider(scope);
            if (provider?.canHandleScope(scope as PreferenceScope)) {
                const { configUri, value } = provider.resolve<T>(preferenceName, resourceUri, overrideIdentifier);
                if (value !== undefined) {
                    result.configUri = configUri;
                    result.value = PreferenceUtils.merge(result.value as any, value as any) as any;
                }
            }
        }
        return {
            configUri: result.configUri,
            value: result.value !== undefined ? deepFreeze(result.value) : defaultValue
        };
    }

    getConfigUri(scope: PreferenceScope, resourceUri?: string, sectionName: string = this.configurations.getConfigName()): URI | undefined {
        const provider = this.getProvider(scope);
        if (!provider || !this.configurations.isAnyConfig(sectionName)) {
            return undefined;
        }
        const configUri = provider.getConfigUri && provider.getConfigUri(resourceUri, sectionName);
        if (configUri) {
            return configUri;
        }
        return provider.getContainingConfigUri && provider.getContainingConfigUri(resourceUri, sectionName);
    }
}
