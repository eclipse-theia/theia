// *****************************************************************************
// Copyright (C) 2026 Javier MV and others.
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

import * as Docker from 'dockerode';
import * as fs from '@theia/core/shared/fs-extra';
import * as os from 'os';
import * as path from 'path';
import { injectable } from '@theia/core/shared/inversify';
import { ContainerCreationContribution } from '../docker-container-service.js';
import { DevContainerConfiguration } from '../devcontainer-file.js';
import { ContainerOutputProvider } from '../../electron-common/container-output-provider.js';
import { OutputHelper } from './main-container-creation-contributions.js';

/**
 * Changes the IDs of `CONTAINER_USER` and the owner of its home folder. It leaves the user as is if `NEW_UID` is taken,
 * and keeps its GID if `NEW_GID` is taken or if its primary group is `root`, which must not be renumbered.
 * It only needs a POSIX shell, `sed` and `chown` in the image.
 */
const DOCKERFILE = String.raw`
ARG BASE_IMAGE
FROM $BASE_IMAGE
ARG IMAGE_USER
ARG CONTAINER_USER
ARG NEW_UID
ARG NEW_GID
USER root
RUN set -e; \
    while IFS=: read -r name _ uid gid _ home _; do \
        if [ "$name" = "$CONTAINER_USER" ]; then OLD_UID=$uid; OLD_GID=$gid; HOME_DIR=$home; \
        elif [ "$uid" = "$NEW_UID" ]; then UID_OWNER=$name; fi; \
    done < /etc/passwd; \
    while IFS=: read -r name _ gid _; do \
        if [ "$gid" = "$NEW_GID" ]; then GID_OWNER=$name; fi; \
    done < /etc/group; \
    if [ -z "$OLD_UID" ]; then echo "User $CONTAINER_USER is not in /etc/passwd"; exit 0; fi; \
    if [ -n "$UID_OWNER" ]; then echo "UID $NEW_UID belongs to $UID_OWNER, keeping $OLD_UID for $CONTAINER_USER"; exit 0; fi; \
    if [ "$OLD_GID" = 0 ] || [ -n "$GID_OWNER" ]; then NEW_GID=$OLD_GID; fi; \
    if [ "$OLD_UID:$OLD_GID" = "$NEW_UID:$NEW_GID" ]; then exit 0; fi; \
    echo "Updating $CONTAINER_USER from $OLD_UID:$OLD_GID to $NEW_UID:$NEW_GID"; \
    sed -i "s/^\($CONTAINER_USER:[^:]*\):[^:]*:[^:]*:/\1:$NEW_UID:$NEW_GID:/" /etc/passwd; \
    sed -i "s/^\([^:]*:[^:]*\):$OLD_GID:/\1:$NEW_GID:/" /etc/group; \
    if [ -d "$HOME_DIR" ] && [ "$HOME_DIR" != / ]; then chown -Rh "$NEW_UID:$NEW_GID" "$HOME_DIR"; fi
USER $IMAGE_USER
`;

/**
 * Implements `updateRemoteUserUID`: on Linux, gives the container user the UID and GID of the local user,
 * so that both can write to the bind-mounted workspace.
 * See https://containers.dev/implementors/spec/
 *
 * The change is made in an image built on top of the original one, where no host folder is mounted yet.
 */
@injectable()
export class UpdateRemoteUserUidContribution implements ContainerCreationContribution {

    async handleContainerCreation(createOptions: Docker.ContainerCreateOptions, containerConfig: DevContainerConfiguration,
        api: Docker, outputProvider?: ContainerOutputProvider): Promise<void> {
        const localUser = this.getLocalUser();
        if (!createOptions.Image || !localUser || containerConfig.updateRemoteUserUID === false) {
            return;
        }
        try {
            const imageUser = (await api.getImage(createOptions.Image).inspect()).Config.User || 'root';
            const [containerUser] = (createOptions.User || imageUser).split(':');
            if (containerUser === 'root' || /^\d+$/.test(containerUser)) {
                return;
            }
            createOptions.Image = await this.buildImage(api, {
                BASE_IMAGE: createOptions.Image,
                IMAGE_USER: imageUser,
                CONTAINER_USER: containerUser,
                NEW_UID: String(localUser.uid),
                NEW_GID: String(localUser.gid)
            }, outputProvider);
        } catch (error) {
            // The container still works with the original image, except for the file permissions.
            outputProvider?.onRemoteOutput(`Could not update the UID of the container user: ${error.message}`);
        }
    }

    /**
     * Returns the IDs to give to the container user, or `undefined` if they should not be changed.
     */
    protected getLocalUser(): { uid: number, gid: number } | undefined {
        if (process.platform !== 'linux') {
            return undefined;
        }
        const uid = process.getuid!();
        return uid === 0 ? undefined : { uid, gid: process.getgid!() };
    }

    /**
     * Builds the image with the updated user and returns its ID.
     */
    protected async buildImage(api: Docker, buildargs: Record<string, string>, outputProvider?: ContainerOutputProvider): Promise<string> {
        const context = await fs.mkdtemp(path.join(os.tmpdir(), 'theia-update-uid-'));
        try {
            await fs.writeFile(path.join(context, 'Dockerfile'), DOCKERFILE);
            const stream = await api.buildImage({ context, src: ['Dockerfile'] }, { buildargs });
            const dedup = OutputHelper.createDedupContext();
            return await new Promise<string>((resolve, reject) => api.modem.followProgress(stream, (error, outputs) => {
                // A failed build step is reported in the output, not as an error of the stream.
                const buildError = outputs?.find(output => output.error)?.error;
                const imageId = outputs?.findLast(output => output.aux?.ID)?.aux.ID;
                if (error || buildError || !imageId) {
                    reject(error ?? new Error(buildError ?? 'the build returned no image'));
                } else {
                    resolve(imageId);
                }
            }, progress => outputProvider?.onRemoteOutput(OutputHelper.parseProgress(progress, dedup))));
        } finally {
            await fs.remove(context);
        }
    }
}
