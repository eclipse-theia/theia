// *****************************************************************************
// Copyright (C) 2018 Red Hat, Inc. and others.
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

import * as path from 'path';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { DuplicateExtensionError, PluginDeployerHandler, PluginDeployerResolverContext, PluginIdentifiers, PluginType } from '@theia/plugin-ext';
import { LocalPluginDeployerResolver } from '@theia/plugin-ext/lib/main/node/resolvers/local-plugin-deployer-resolver';
import { PluginVSCodeEnvironment } from '../common/plugin-vscode-environment.js';
import { isVSCodePluginFile } from './plugin-vscode-file-handler.js';
import * as fs from '@theia/core/shared/fs-extra';
import {
    existsInDeploymentDir, extractExtensionIdentityFromVsix, getExtensionDeploymentDir, getTempDir, moveToDeploymentDir, TMP_DIR_PREFIX, unpackToDeploymentDir, unpackToTempDir
} from './plugin-vscode-utils.js';
import { ILogger } from '@theia/core';
import { ArchiveExtractor } from '@theia/filesystem/lib/node/archive/archive-extractor';

@injectable()
export class LocalVSIXFilePluginDeployerResolver extends LocalPluginDeployerResolver {
    static LOCAL_FILE = 'local-file';
    static FILE_EXTENSION = '.vsix';

    @inject(PluginVSCodeEnvironment) protected readonly environment: PluginVSCodeEnvironment;
    @inject(PluginDeployerHandler) protected readonly pluginDeployerHandler: PluginDeployerHandler;

    @inject(ILogger) @named('plugin-ext-vscode:LocalVSIXFilePluginDeployerResolver')
    protected override readonly logger: ILogger;

    @inject(ArchiveExtractor)
    protected readonly archiveExtractor: ArchiveExtractor;

    protected get supportedScheme(): string {
        return LocalVSIXFilePluginDeployerResolver.LOCAL_FILE;
    }

    override accept(pluginId: string): boolean {
        return super.accept(pluginId) && isVSCodePluginFile(pluginId);
    }

    async resolveFromLocalPath(pluginResolverContext: PluginDeployerResolverContext, localPath: string): Promise<void> {
        // Extract the true extension identity from the VSIX package.json
        // This prevents duplicate installations when the same extension is installed from VSIX files with different filenames
        // See: https://github.com/eclipse-theia/theia/issues/16845
        const components = await extractExtensionIdentityFromVsix(localPath, this.archiveExtractor);

        if (!components) {
            // Fallback to filename-based ID if package.json cannot be read
            // This maintains backward compatibility for edge cases
            const fallbackId = path.basename(localPath, LocalVSIXFilePluginDeployerResolver.FILE_EXTENSION);
            this.logger.warn(`[${pluginResolverContext.getOriginId()}]: Could not read extension identity from VSIX, falling back to filename: ${fallbackId}`);

            if (await existsInDeploymentDir(this.environment, fallbackId)) {
                this.logger.info(`[${pluginResolverContext.getOriginId()}]: Target dir already exists in plugin deployment dir`);
                return;
            }

            const fallbackDeploymentDir = await unpackToDeploymentDir(this.environment, localPath, fallbackId, this.archiveExtractor);
            pluginResolverContext.addPlugin(fallbackId, fallbackDeploymentDir);
            return;
        }

        const versionedId = PluginIdentifiers.componentsToVersionedId(components);

        // The versioned ID is the key of a plugin in the deployment, so a user copy with the version of a built-in extension would never run.
        // Refuse it before anything is unpacked, for every install path: "Install from VSIX...", the install command and `--install-extension`.
        if (this.isBuiltInVersion(versionedId)) {
            throw DuplicateExtensionError.create(
                `Version ${components.version} of the extension '${PluginIdentifiers.componentsToUnversionedId(components)}' is built in. ` +
                'A VSIX file with the same version cannot replace it.');
        }

        // As in VS Code, a VSIX always replaces the installed extension: the same version, an upgrade or a downgrade.
        // "Install from VSIX..." asks the user before it calls the install.
        // The handler skips IDs that it knows and would keep the old metadata, so a redeploy of this version always needs an undeploy.
        // The handler also keeps that metadata for a version that it uninstalled, for example after an upgrade, although the directory is gone.
        // Other versions need no removal here: the handler uninstalls them when it deploys this one.
        const extensionDeploymentDir = await this.replaceInDeploymentDir(localPath, versionedId, () => this.pluginDeployerHandler.undeployPlugin(versionedId));
        pluginResolverContext.addPlugin(versionedId, extensionDeploymentDir);
    }

    protected isBuiltInVersion(versionedId: PluginIdentifiers.VersionedId): boolean {
        const unversionedId = PluginIdentifiers.toUnversioned(versionedId);
        return this.pluginDeployerHandler.getDeployedPluginsById(unversionedId)
            .some(plugin => plugin.type !== PluginType.User && PluginIdentifiers.componentsToVersionedId(plugin.metadata.model) === versionedId);
    }

    /**
     * Replaces the deployment directory of an extension with the content of `sourcePath`.
     *
     * The source is unpacked to a temp directory first, so a source that cannot be unpacked changes nothing.
     * Then the existing directory is moved aside, `beforeRemove` runs, and the new content is moved in.
     * If `beforeRemove` or the move fails, the existing directory is moved back.
     * `beforeRemove` can also delete locations of the extension outside of the deployment directory. These are not restored.
     *
     * @param beforeRemove called after the source is unpacked and before the new content replaces the existing directory.
     */
    protected async replaceInDeploymentDir(sourcePath: string, extensionId: string, beforeRemove: () => Promise<unknown>): Promise<string> {
        const extensionDeploymentDir = await getExtensionDeploymentDir(this.environment, extensionId);
        const tempDir = await unpackToTempDir(this.environment, sourcePath, extensionId, this.archiveExtractor);
        let backupParentDir: string | undefined;
        let backupDir: string | undefined;
        try {
            if (await fs.pathExists(extensionDeploymentDir)) {
                // The backup is in a temp directory of the deployment directory: on the same file system, and not loaded as a plugin at start.
                backupParentDir = await getTempDir(this.environment, TMP_DIR_PREFIX);
                const previousDir = path.join(backupParentDir, 'previous');
                await this.moveAside(extensionDeploymentDir, previousDir);
                // Set only after the rename succeeds: until then, the deployment directory is still the installed copy.
                backupDir = previousDir;
            }
            await beforeRemove();
            await moveToDeploymentDir(tempDir, extensionDeploymentDir, extensionId);
        } catch (e) {
            await fs.remove(tempDir);
            if (backupDir) {
                await fs.remove(extensionDeploymentDir);
                await fs.rename(backupDir, extensionDeploymentDir);
            }
            if (backupParentDir) {
                await fs.remove(backupParentDir);
            }
            this.logger.error(`[${extensionId}]: could not replace "${extensionDeploymentDir}"`, e);
            throw e;
        }
        if (backupParentDir) {
            await fs.remove(backupParentDir);
        }
        return extensionDeploymentDir;
    }

    /**
     * Moves the installed deployment directory of an extension to `backupDir`, before it is replaced.
     * If this fails, the installed directory stays in place.
     */
    protected async moveAside(extensionDeploymentDir: string, backupDir: string): Promise<void> {
        await fs.rename(extensionDeploymentDir, backupDir);
    }
}
