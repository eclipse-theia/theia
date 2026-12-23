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

import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { AsyncSubscription, subscribe, SubscribeCallback } from '@theia/core/shared/@parcel/watcher';
import { inject, injectable, named, postConstruct } from '@theia/core/shared/inversify';
import { Disposable, ILogger, PreferenceService } from '@theia/core';
import { Headers, RequestContext, RequestService } from '@theia/core/shared/@theia/request';
import { SkillInstallBackendService, SkillInstallClient } from '../common/skill/skill-install-protocol.js';
import { InstalledSkillInfo, ResolvedSkillEntry } from '../common/skill/skill-registry-types.js';
import { computeContentHash, FileContent } from '../common/content-hash.js';
import { GITHUB_TOKEN_PREF } from '../common/skill/skill-registry-preferences.js';

/** File name of the per-skill registry metadata. Dot-prefixed so it is excluded from the content hash. */
const REGISTRY_METADATA_FILE = '.registry.json';
/** Prefix of the sibling staging folders used by {@link writeSkill} during atomic installs. */
const STAGING_PREFIX = '.installing-';
/** Skill manifest that must exist at the root of every skill. */
const SKILL_MANIFEST = 'SKILL.md';
const USER_AGENT = 'Theia-AI-Registry';
/** Quiet period (ms) collapsing a burst of filesystem events into a single change notification. */
const WATCH_DEBOUNCE_MS = 300;

interface SkillRegistryMetadata {
    skillId: string;
    /**
     * Registry content hash recorded at install/link time. It is the baseline for both
     * update detection (registry's current hash differs) and drift detection (the on-disk
     * content hash differs), which works because {@link computeContentHash} reproduces
     * the registry's hash byte-for-byte.
     */
    contentHash: string;
    installedAt?: string;
}

interface GitHubContentItem {
    type: string;
    name: string;
    path: string;
    download_url?: string;
}

/** A hash-relevant file discovered while traversing a skill folder, with the stats that form its drift signature. */
interface SkillStatEntry {
    relativePath: string;
    full: string;
    size: number;
    mtimeMs: number;
}

@injectable()
export class SkillInstallBackendServiceImpl implements SkillInstallBackendService, Disposable {

    @inject(PreferenceService)
    protected readonly preferenceService: PreferenceService;

    @inject(RequestService)
    protected readonly requestService: RequestService;

    @inject(ILogger) @named('ai-registry:SkillInstallBackendServiceImpl')
    protected readonly logger: ILogger;

    protected readonly clients = new Set<SkillInstallClient>();
    protected subscription: AsyncSubscription | undefined;
    protected watching = false;
    protected notifyTimeout: ReturnType<typeof setTimeout> | undefined;

    /** Delays (ms) before subscribing again after consecutive watcher errors. Clients are told the watcher stopped once they are used up. */
    protected readonly watcherRestartDelays: readonly number[] = [1000, 5000, 30000];
    /** Time (ms) after which a watcher counts as stable, so that a later error starts with the first restart delay again. */
    protected readonly watcherStablePeriod = 60000;
    protected watcherRestartAttempts = 0;
    protected watcherRestartTimeout: ReturnType<typeof setTimeout> | undefined;
    protected watcherStartedAt: number | undefined;
    /** Increases with every start and stop of the watcher, so that results of a superseded start are ignored. */
    protected watcherGeneration = 0;

    /** Caches each skill folder's content hash keyed on a cheap stat signature, so drift detection avoids re-reading unchanged files. */
    protected readonly hashCache = new Map<string, { signature: string; contentHash: string }>();

    /**
     * Disambiguates staging folders created within the same millisecond. See {@link writeSkill}.
     */
    protected stagingCounter = 0;

    /**
     * Runs once after construction to sweep any stale staging folders left behind by a
     * backend crash mid-install (see {@link writeSkill}). Best-effort: failures are logged
     * and swallowed so an unreachable skills root never blocks the service from starting.
     */
    @postConstruct()
    protected init(): void {
        this.sweepStagingFolders().catch(error => this.logger.warn('Could not sweep stale skill staging folders at startup.', error));
    }

    /** Registers a frontend client and starts watching `~/.agents/skills` for external changes. */
    setClient(client: SkillInstallClient | undefined): void {
        if (!client) {
            return;
        }
        this.clients.add(client);
        this.ensureWatching();
    }

    /** Removes a disconnected client and stops the watcher once no clients remain. */
    disconnectClient(client: SkillInstallClient): void {
        this.clients.delete(client);
        if (this.clients.size === 0) {
            this.stopWatching();
        }
    }

    dispose(): void {
        this.clients.clear();
        this.stopWatching();
    }

    async install(entry: ResolvedSkillEntry): Promise<void> {
        const target = this.skillDir(entry.name);
        if (await this.exists(target)) {
            throw new Error(`A skill folder named "${entry.name}" already exists. Use Update or Fix Skill instead.`);
        }
        const files = await this.download(entry);
        this.validateSkill(entry, files);
        // Pass replaceExisting=false: install must not clobber a folder that appeared
        // between the existence check above and the rename below (e.g. a concurrent install).
        await this.writeSkill(entry, files, false);
    }

    async update(entry: ResolvedSkillEntry): Promise<void> {
        await this.cleanReplace(entry);
    }

    async fixSkill(entry: ResolvedSkillEntry): Promise<void> {
        await this.cleanReplace(entry);
    }

    async link(entry: ResolvedSkillEntry): Promise<void> {
        const target = this.skillDir(entry.name);
        if (!await this.exists(target)) {
            throw new Error(`No local skill folder named "${entry.name}" to link.`);
        }
        await this.writeRegistryMetadata(target, entry.skillId, entry.contentHash);
    }

    async unlink(name: string): Promise<void> {
        const metadataPath = path.join(this.skillDir(name), REGISTRY_METADATA_FILE);
        if (await this.exists(metadataPath)) {
            await fs.rm(metadataPath, { force: true });
        }
    }

    async uninstall(name: string): Promise<void> {
        const target = this.skillDir(name);
        // Only delete folders we manage - a folder without our registry metadata may be
        // a hand-placed skill the user does not want us to remove.
        if (!await this.exists(path.join(target, REGISTRY_METADATA_FILE))) {
            return;
        }
        await fs.rm(target, { recursive: true, force: true });
    }

    async listInstalledSkills(): Promise<InstalledSkillInfo[]> {
        const root = this.skillsRoot();
        if (!await this.exists(root)) {
            this.hashCache.clear();
            return [];
        }
        const dirents = await fs.readdir(root, { withFileTypes: true });
        const result: InstalledSkillInfo[] = [];
        const presentDirs = new Set<string>();
        for (const dirent of dirents) {
            if (!dirent.isDirectory() || dirent.name.startsWith('.')) {
                continue;
            }
            const dir = path.join(root, dirent.name);
            presentDirs.add(dir);
            const metadata = await this.readRegistryMetadata(dir);
            if (metadata) {
                const onDisk = await this.computeDriftHash(dir);
                result.push({
                    name: dirent.name,
                    skillId: metadata.skillId,
                    contentHash: metadata.contentHash,
                    // Drift = on-disk content differs from the registry hash we recorded;
                    // update detection (registry hash changed) is decided by the classifier.
                    drifted: onDisk !== metadata.contentHash
                });
            } else {
                result.push({ name: dirent.name, drifted: false });
            }
        }
        // Drop cached drift hashes for folders that no longer exist so the cache cannot grow
        // unbounded across many install/uninstall cycles.
        for (const cachedDir of this.hashCache.keys()) {
            if (!presentDirs.has(cachedDir)) {
                this.hashCache.delete(cachedDir);
            }
        }
        return result;
    }

    /** Delete the existing folder (if any) and re-download fresh registry content. */
    protected async cleanReplace(entry: ResolvedSkillEntry): Promise<void> {
        const target = this.skillDir(entry.name);
        // Only clean-replace folders we manage; refuse to clobber a hand-placed folder that
        // exists but carries no registry metadata (it must be adopted via Link first).
        if (await this.exists(target) && !await this.exists(path.join(target, REGISTRY_METADATA_FILE))) {
            throw new Error(`The skill folder "${entry.name}" is not managed by the registry. Link it first, then Update.`);
        }
        const files = await this.download(entry);
        this.validateSkill(entry, files);
        // Pass replaceExisting=true: the user explicitly asked us to overwrite the folder.
        await this.writeSkill(entry, files, true);
    }

    /**
     * Writes a freshly-downloaded skill plus its registry metadata into a sibling staging
     * folder and then atomically swaps it into place, so an interrupted download never
     * leaves a partially-written skill folder behind.
     *
     * `replaceExisting` controls whether an existing target folder is removed first:
     * - `false` (install): the target must not exist; the staging rename surfaces the race
     *   if a concurrent install or external mkdir wins between the caller's existence check
     *   and the rename, instead of silently clobbering that folder.
     * - `true` (update/fix): the user explicitly asked us to replace the folder.
     *
     * The staging folder is always cleaned up in `finally`, so a thrown error or an
     * already-existing target never leaves an orphan `.installing-*` folder behind.
     */
    protected async writeSkill(entry: ResolvedSkillEntry, files: FileContent[], replaceExisting: boolean): Promise<void> {
        const root = this.skillsRoot();
        await fs.mkdir(root, { recursive: true });
        const target = this.skillDir(entry.name);
        // A counter as well as the clock: `Date.now()` only has millisecond resolution, so two
        // installs of the same skill in the same millisecond would otherwise pick the same staging
        // folder, and whichever finished first would delete it from under the other's rename.
        const staging = path.join(root, `${STAGING_PREFIX}${entry.name}-${Date.now()}-${this.stagingCounter++}`);
        let renamed = false;
        try {
            // Created up front rather than by the first file's `mkdir`, so that the metadata write
            // below has somewhere to go even for a skill whose file list came back empty.
            await fs.mkdir(staging, { recursive: true });
            for (const file of files) {
                const segments = file.relativePath.split('/');
                if (segments.some(segment => segment === '' || segment === '.' || segment === '..' || segment.includes('\\'))) {
                    throw new Error(`Refusing to write skill file with an unsafe path: "${file.relativePath}".`);
                }
                const dest = path.join(staging, ...segments);
                await fs.mkdir(path.dirname(dest), { recursive: true });
                await fs.writeFile(dest, Buffer.from(file.content));
            }
            await this.writeRegistryMetadataFile(path.join(staging, REGISTRY_METADATA_FILE), entry.skillId, entry.contentHash);
            if (replaceExisting) {
                await fs.rm(target, { recursive: true, force: true });
            }
            await fs.rename(staging, target);
            renamed = true;
        } finally {
            // Only when the rename did not happen. Removing unconditionally would, after a
            // successful rename, delete a path another install may already have staged there.
            if (!renamed) {
                await fs.rm(staging, { recursive: true, force: true });
            }
        }
    }

    protected validateSkill(entry: ResolvedSkillEntry, files: FileContent[]): void {
        const manifest = files.find(file => file.relativePath === SKILL_MANIFEST);
        if (!manifest) {
            throw new Error(`Skill "${entry.name}" has no ${SKILL_MANIFEST} at ${entry.sourcePath ?? 'the repository root'}.`);
        }
        const declaredName = this.extractFrontmatterName(new TextDecoder().decode(manifest.content));
        if (declaredName !== undefined && declaredName !== entry.name) {
            throw new Error(`Skill name mismatch: registry entry is "${entry.name}" but ${SKILL_MANIFEST} declares "${declaredName}".`);
        }
    }

    /** Extracts the `name` field from a leading YAML frontmatter block, if present. */
    protected extractFrontmatterName(content: string): string | undefined {
        const match = /^---\s*\r?\n([\s\S]*?)\r?\n---/.exec(content);
        if (!match) {
            return undefined;
        }
        const line = match[1].split(/\r?\n/).find(entry => /^\s*name\s*:/.test(entry));
        if (!line) {
            return undefined;
        }
        return line.replace(/^\s*name\s*:/, '').trim().replace(/^['"]|['"]$/g, '');
    }

    protected async download(entry: ResolvedSkillEntry): Promise<FileContent[]> {
        const { owner, repo } = this.parseGitHub(entry.sourceUrl);
        const token = this.resolveToken();
        return this.downloadDir(owner, repo, entry.sourcePath ?? '', '', token);
    }

    protected async downloadDir(owner: string, repo: string, repoPath: string, relativeBase: string, token?: string): Promise<FileContent[]> {
        const suffix = this.encodePath(repoPath);
        const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents${suffix ? '/' + suffix : ''}`;
        const items = await this.githubJson(apiUrl, token);
        if (!Array.isArray(items)) {
            throw new Error(`Expected a directory at ${repoPath || 'the repository root'} of ${owner}/${repo}.`);
        }
        const files: FileContent[] = [];
        for (const item of items as GitHubContentItem[]) {
            const rel = relativeBase ? `${relativeBase}/${item.name}` : item.name;
            if (item.type === 'dir') {
                files.push(...await this.downloadDir(owner, repo, item.path, rel, token));
            } else if (item.type === 'file' && item.download_url) {
                files.push({ relativePath: rel, content: await this.downloadRaw(item.download_url, token) });
            }
        }
        return files;
    }

    protected parseGitHub(sourceUrl: string): { owner: string; repo: string } {
        let url: URL;
        try {
            url = new URL(sourceUrl);
        } catch {
            throw new Error(`Invalid skill source URL: ${sourceUrl}`);
        }
        if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') {
            throw new Error(`Only GitHub skill sources are supported; "${url.hostname}" is not GitHub.`);
        }
        const segments = url.pathname.split('/').filter(Boolean);
        if (segments.length < 2) {
            throw new Error(`Cannot determine owner/repo from skill source URL: ${sourceUrl}`);
        }
        return { owner: segments[0], repo: segments[1].replace(/\.git$/, '') };
    }

    protected encodePath(repoPath: string): string {
        return repoPath.split('/').filter(Boolean).map(encodeURIComponent).join('/');
    }

    protected async githubJson(url: string, token?: string): Promise<unknown> {
        const context = await this.requestService.request({
            url,
            headers: this.headers(token, 'application/vnd.github+json')
        });
        if (!RequestContext.isSuccess(context)) {
            throw new Error(`GitHub API request failed (${url}): HTTP ${context.res.statusCode ?? 'unknown'}`);
        }
        return RequestContext.asJson(context);
    }

    protected async downloadRaw(url: string, token?: string): Promise<Uint8Array> {
        const context = await this.requestService.request({ url, headers: this.headers(token) });
        if (!RequestContext.isSuccess(context)) {
            throw new Error(`Failed to download skill file (${url}): HTTP ${context.res.statusCode ?? 'unknown'}`);
        }
        return this.toBytes(context);
    }

    protected headers(token?: string, accept?: string): Headers {
        const headers: Headers = { 'User-Agent': USER_AGENT };
        if (accept) {
            headers['Accept'] = accept;
        }
        if (token) {
            headers['Authorization'] = `Bearer ${token}`;
        }
        return headers;
    }

    protected toBytes(context: RequestContext): Uint8Array {
        // The backend's NodeRequestService returns raw bytes; the string branch only
        // applies to the compressed (base64) form used when a context crosses the RPC wire.
        const buffer = context.buffer;
        return typeof buffer === 'string' ? Buffer.from(buffer, 'base64') : buffer;
    }

    /** Preference value (trimmed) when set, otherwise `GITHUB_TOKEN` from the environment. */
    protected resolveToken(): string | undefined {
        const fromPreference = this.preferenceService.get<string>(GITHUB_TOKEN_PREF, undefined)?.trim();
        const token = fromPreference || process.env.GITHUB_TOKEN?.trim();
        return token || undefined;
    }

    /**
     * Content hash of a skill folder, reusing the cached result while the folder's file
     * stats (size + mtime of the hash-relevant files) are unchanged. Any install, update,
     * fix, or external edit changes those stats and invalidates the cache automatically.
     *
     * A single recursive traversal collects the stats that form the cheap drift signature;
     * the file contents are read (and hashed) only on a cache miss, so an unchanged folder
     * is walked once and never re-read.
     */
    protected async computeDriftHash(dir: string): Promise<string> {
        const stats = await this.readSkillStats(dir);
        const signature = stats
            .map(stat => `${stat.relativePath}:${stat.size}:${stat.mtimeMs}`)
            .sort()
            .join('|');
        const cached = this.hashCache.get(dir);
        if (cached && cached.signature === signature) {
            return cached.contentHash;
        }
        const files: FileContent[] = await Promise.all(stats.map(async stat =>
            ({ relativePath: stat.relativePath, content: await fs.readFile(stat.full) })));
        const contentHash = computeContentHash(files);
        this.hashCache.set(dir, { signature, contentHash });
        return contentHash;
    }

    /**
     * Single recursive traversal of the hash-relevant files under `dir`, capturing each
     * file's POSIX relative path, absolute path, size and mtime. Dot-prefixed entries are
     * skipped at every level, matching {@link computeContentHash}.
     */
    protected async readSkillStats(dir: string, relativeBase: string = ''): Promise<SkillStatEntry[]> {
        const dirents = await fs.readdir(dir, { withFileTypes: true });
        const entries: SkillStatEntry[] = [];
        for (const dirent of dirents) {
            if (dirent.name.startsWith('.')) {
                continue;
            }
            const rel = relativeBase ? `${relativeBase}/${dirent.name}` : dirent.name;
            const full = path.join(dir, dirent.name);
            if (dirent.isDirectory()) {
                entries.push(...await this.readSkillStats(full, rel));
            } else if (dirent.isFile()) {
                const stat = await fs.stat(full);
                entries.push({ relativePath: rel, full, size: stat.size, mtimeMs: stat.mtimeMs });
            }
        }
        return entries;
    }

    protected async readRegistryMetadata(dir: string): Promise<SkillRegistryMetadata | undefined> {
        const metadataPath = path.join(dir, REGISTRY_METADATA_FILE);
        try {
            const raw = await fs.readFile(metadataPath, 'utf8');
            const parsed = JSON.parse(raw) as Partial<SkillRegistryMetadata>;
            if (typeof parsed.skillId === 'string' && typeof parsed.contentHash === 'string') {
                return { skillId: parsed.skillId, contentHash: parsed.contentHash, installedAt: parsed.installedAt };
            }
        } catch {
            // Missing or malformed metadata - treat as not registry-managed.
        }
        return undefined;
    }

    protected async writeRegistryMetadata(dir: string, skillId: string, contentHash: string): Promise<void> {
        await this.writeRegistryMetadataFile(path.join(dir, REGISTRY_METADATA_FILE), skillId, contentHash);
    }

    protected async writeRegistryMetadataFile(metadataPath: string, skillId: string, contentHash: string): Promise<void> {
        const metadata: SkillRegistryMetadata = { skillId, contentHash, installedAt: new Date().toISOString() };
        await fs.writeFile(metadataPath, JSON.stringify(metadata, undefined, 2));
    }

    /**
     * Lazily starts a debounced recursive watch on `~/.agents/skills`, notifying clients on
     * change. Uses `@parcel/watcher` (the same backend as Theia's filesystem watcher) so
     * additions and removals - including bare directory deletions - are reported reliably
     * across platforms.
     */
    protected ensureWatching(): void {
        // A pending restart starts the watcher by itself.
        if (this.watching || this.watcherRestartTimeout) {
            return;
        }
        this.watcherRestartAttempts = 0;
        this.startWatching(false);
    }

    protected startWatching(restart: boolean): void {
        this.watching = true;
        const generation = ++this.watcherGeneration;
        const root = this.skillsRoot();
        fs.mkdir(root, { recursive: true })
            .then(() => this.subscribeToDirectory(root, (error, events) => {
                if (error) {
                    if (generation === this.watcherGeneration) {
                        this.handleWatcherError(error);
                    }
                    return;
                }
                if (events.length > 0) {
                    this.scheduleNotify();
                }
            }))
            .then(subscription => {
                // A disconnect (stopWatching) or a restart may have run while the subscription
                // was pending; tear it down if we were superseded so we never leak an orphaned watcher.
                if (generation !== this.watcherGeneration) {
                    subscription.unsubscribe();
                    return;
                }
                this.subscription = subscription;
                this.watcherStartedAt = Date.now();
                if (restart) {
                    // Changes made while the watcher was down were not reported.
                    this.scheduleNotify();
                }
            })
            .catch(error => {
                if (generation !== this.watcherGeneration) {
                    // Superseded: a newer start or a stop owns the watcher state now.
                    return;
                }
                if (restart) {
                    this.handleWatcherError(error);
                    return;
                }
                this.watching = false;
                this.logger.warn('Could not watch the skills directory for changes.', error);
            });
    }

    /**
     * Subscribes again after a watcher error, with a back-off of {@link watcherRestartDelays}. A new
     * subscription recovers from errors such as `Unable to poll: Interrupted system call`, which
     * `@parcel/watcher` reports on Linux when a signal interrupts its inotify thread. Clients are
     * told that the watcher stopped only once all restart attempts have failed.
     */
    protected handleWatcherError(error: unknown): void {
        if (!this.watching) {
            // Already handled, or stopped because the last client disconnected.
            return;
        }
        const stable = this.watcherStartedAt !== undefined && Date.now() - this.watcherStartedAt >= this.watcherStablePeriod;
        this.stopWatching();
        if (stable) {
            this.watcherRestartAttempts = 0;
        }
        const delay = this.watcherRestartDelays[this.watcherRestartAttempts];
        if (delay === undefined) {
            this.logger.warn('Stopped watching the skills directory after repeated watcher errors.', error);
            this.notifyWatcherStopped();
            return;
        }
        this.watcherRestartAttempts += 1;
        this.logger.warn(`Restarting the watcher of the skills directory in ${delay} ms after a watcher error.`, error);
        this.watcherRestartTimeout = setTimeout(() => {
            this.watcherRestartTimeout = undefined;
            this.startWatching(true);
        }, delay);
    }

    /** Subscribes to changes below `directory`. `protected` so that tests can replace `@parcel/watcher`. */
    protected subscribeToDirectory(directory: string, callback: SubscribeCallback): Promise<AsyncSubscription> {
        return subscribe(directory, callback);
    }

    protected stopWatching(): void {
        this.watching = false;
        this.watcherGeneration += 1;
        this.watcherStartedAt = undefined;
        if (this.watcherRestartTimeout) {
            clearTimeout(this.watcherRestartTimeout);
            this.watcherRestartTimeout = undefined;
        }
        if (this.notifyTimeout) {
            clearTimeout(this.notifyTimeout);
            this.notifyTimeout = undefined;
        }
        this.subscription?.unsubscribe();
        this.subscription = undefined;
    }

    protected scheduleNotify(): void {
        if (this.notifyTimeout) {
            clearTimeout(this.notifyTimeout);
        }
        this.notifyTimeout = setTimeout(() => {
            this.notifyTimeout = undefined;
            for (const client of this.clients) {
                client.notifyDidChangeInstalledSkills();
            }
        }, WATCH_DEBOUNCE_MS);
    }

    /** Tells every connected client that the watcher stopped, so the UI can prompt a reload. */
    protected notifyWatcherStopped(): void {
        for (const client of this.clients) {
            client.notifyWatcherStopped();
        }
    }

    protected skillsRoot(): string {
        return path.join(os.homedir(), '.agents', 'skills');
    }

    protected skillDir(name: string): string {
        this.assertValidSkillName(name);
        return path.join(this.skillsRoot(), name);
    }

    /**
     * Rejects skill names that are not a single, safe path segment. The name originates from
     * registry JSON, so guarding here prevents a `..` or separator from escaping the skills
     * root when it is joined into a filesystem path.
     */
    protected assertValidSkillName(name: string): void {
        if (!name || name === '.' || name === '..' || /[/\\]/.test(name) || path.isAbsolute(name)) {
            throw new Error(`Invalid skill name "${name}": a skill name must be a single path segment without separators.`);
        }
    }

    protected async exists(target: string): Promise<boolean> {
        try {
            await fs.stat(target);
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Removes any `.installing-*` staging folders left under the skills root by a backend
     * crash mid-install. Same-process installs always clean their own staging in the
     * `finally` of {@link writeSkill}; this sweep handles the cross-process-crash case so
     * those folders do not accumulate forever.
     */
    protected async sweepStagingFolders(): Promise<void> {
        const root = this.skillsRoot();
        if (!await this.exists(root)) {
            return;
        }
        const dirents = await fs.readdir(root, { withFileTypes: true });
        await Promise.all(dirents
            .filter(dirent => dirent.isDirectory() && dirent.name.startsWith(STAGING_PREFIX))
            .map(dirent => fs.rm(path.join(root, dirent.name), { recursive: true, force: true })
                .catch(error => this.logger.warn(`Could not remove stale skill staging folder "${dirent.name}".`, error))));
    }
}
