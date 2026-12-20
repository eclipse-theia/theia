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

import { expect } from 'chai';
import * as Docker from 'dockerode';
import { existsSync } from 'fs';
import { UpdateRemoteUserUidContribution } from './update-remote-user-uid-contribution.js';
import { DevContainerConfiguration } from '../devcontainer-file.js';
import { ContainerOutputProvider } from '../../electron-common/container-output-provider.js';

class TestContribution extends UpdateRemoteUserUidContribution {
    localUser: { uid: number, gid: number } | undefined = { uid: 1000, gid: 1001 };
    protected override getLocalUser(): { uid: number, gid: number } | undefined {
        return this.localUser;
    }
}

describe('UpdateRemoteUserUidContribution', () => {

    const BUILT = [{ stream: 'Step 1/9' }, { aux: { ID: 'updated-image' } }];

    let contribution: TestContribution;
    let builds: { context: string, buildargs: Record<string, string> }[];
    let lines: string[];

    beforeEach(() => {
        contribution = new TestContribution();
        builds = [];
        lines = [];
    });

    /**
     * Runs the contribution for an image with the given `USER` and returns the image to create the container from.
     */
    async function handle(createOptions: Docker.ContainerCreateOptions, config: Partial<DevContainerConfiguration> = {},
        imageUser = '', outputs: object[] = BUILT): Promise<string | undefined> {
        const api = {
            getImage: () => ({ inspect: async () => ({ Config: { User: imageUser } }) }),
            buildImage: async ({ context }: Docker.ImageBuildContext, { buildargs }: { buildargs: Record<string, string> }) => {
                expect(existsSync(`${context}/Dockerfile`)).to.equal(true);
                builds.push({ context, buildargs });
            },
            modem: {
                followProgress: (_: unknown, onFinished: (error: unknown, outputs: object[]) => void) => onFinished(undefined, outputs)
            }
        } as unknown as Docker;
        const output = { onRemoteOutput: (line: string) => lines.push(line) } as unknown as ContainerOutputProvider;
        await contribution.handleContainerCreation(createOptions, { image: 'test', ...config } as DevContainerConfiguration, api, output);
        return createOptions.Image;
    }

    it('should build an image with the IDs of the local user', async () => {
        expect(await handle({ Image: 'test', User: 'dev' })).to.equal('updated-image');
        expect(builds).to.have.lengthOf(1);
        expect(builds[0].buildargs).to.deep.equal({
            BASE_IMAGE: 'test', IMAGE_USER: 'root', CONTAINER_USER: 'dev', NEW_UID: '1000', NEW_GID: '1001'
        });
        expect(existsSync(builds[0].context), 'the temporary folder should be removed').to.equal(false);
    });

    it('should use the user of the image if the container does not set one', async () => {
        await handle({ Image: 'test' }, {}, 'dev:staff');
        expect(builds[0].buildargs).to.include({ IMAGE_USER: 'dev:staff', CONTAINER_USER: 'dev' });
    });

    it('should do nothing if updateRemoteUserUID is false', async () => {
        expect(await handle({ Image: 'test', User: 'dev' }, { updateRemoteUserUID: false })).to.equal('test');
        expect(builds).to.deep.equal([]);
    });

    it('should do nothing for root and numeric users', async () => {
        for (const user of ['', 'root', 'root:root', '0', '1234', '1234:1234']) {
            expect(await handle({ Image: 'test', User: user }), user).to.equal('test');
        }
        expect(builds).to.deep.equal([]);
    });

    it('should do nothing without a suitable local user', async () => {
        contribution.localUser = undefined;
        expect(await handle({ Image: 'test', User: 'dev' })).to.equal('test');
        expect(builds).to.deep.equal([]);
    });

    it('should do nothing without an image', async () => {
        expect(await handle({ User: 'dev' })).to.equal(undefined);
        expect(builds).to.deep.equal([]);
    });

    it('should report a failed build and keep the original image', async () => {
        expect(await handle({ Image: 'test', User: 'dev' }, {}, '', [{ error: 'sed: not found' }])).to.equal('test');
        expect(lines).to.deep.equal(['Could not update the UID of the container user: sed: not found']);
        expect(existsSync(builds[0].context)).to.equal(false);
    });

    it('should keep the original image if the build returns none', async () => {
        expect(await handle({ Image: 'test', User: 'dev' }, {}, '', [])).to.equal('test');
        expect(lines).to.have.lengthOf(1);
    });
});
