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

import { enableJSDOM } from '@theia/core/lib/browser/test/jsdom';
let disableJSDOM = enableJSDOM();
import { FrontendApplicationConfigProvider } from '@theia/core/lib/browser/frontend-application-config-provider';
FrontendApplicationConfigProvider.set({});

import 'reflect-metadata';

import { expect } from 'chai';
import { Container } from '@theia/core/shared/inversify';
import { URI } from '@theia/core';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { SkillService } from '@theia/ai-core/lib/browser/skill-service';
import { Skill } from '@theia/ai-core/lib/common/skill';
import { GetSkillFileContent, ListSkills } from './skill-file-functions.js';

disableJSDOM();

describe('ListSkills', () => {
    let tool: ListSkills;

    const skill = (qualifiedName: string, description: string): Skill =>
        ({ name: qualifiedName, qualifiedName, description, location: `/skills/${qualifiedName}/SKILL.md` });

    const skills = [
        skill('pdf', 'Extract text\nand tables from PDF files.'),
        skill('coding-workflow', 'Carry out a code change: refactor, bug fix, test fix.'),
        skill('ext:ponytail', 'Minimal code for any coding task, including refactor.')
    ];

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    beforeEach(() => {
        const container = new Container();
        container.bind(SkillService).toConstantValue({ getSkills: () => skills } as unknown as SkillService);
        container.bind(ListSkills).toSelf();
        tool = container.get(ListSkills);
    });

    const call = async (args: object | undefined): Promise<string> =>
        await tool.getTool().handler(args === undefined ? '' : JSON.stringify(args)) as string;

    it('lists all skills by qualified name with single-line descriptions when no query is given', async () => {
        const expected = '- pdf: Extract text and tables from PDF files.\n' +
            '- coding-workflow: Carry out a code change: refactor, bug fix, test fix.\n' +
            '- ext:ponytail: Minimal code for any coding task, including refactor.';
        expect(await call(undefined)).to.equal(expected);
        expect(await call({})).to.equal(expected);
    });

    it('keeps only skills matching any keyword, case-insensitively, best matches first', async () => {
        expect(await call({ query: 'Refactor BUG' })).to.equal(
            '- coding-workflow: Carry out a code change: refactor, bug fix, test fix.\n' +
            '- ext:ponytail: Minimal code for any coding task, including refactor.');
    });

    it('matches against the qualified name', async () => {
        expect(await call({ query: 'ext:' })).to.equal('- ext:ponytail: Minimal code for any coding task, including refactor.');
    });

    it('reports when nothing matches', async () => {
        expect(await call({ query: 'calendar' })).to.contain('No skill matches \'calendar\'');
    });
});

describe('GetSkillFileContent', () => {
    let tool: GetSkillFileContent;
    let readUris: string[];

    const skillLocation = '/skills/pdf/SKILL.md';
    const files = new Map<string, string>([
        [URI.fromFilePath(skillLocation).toString(), '---\nname: pdf\ndescription: PDF\n---\nSee references/REFERENCE.md'],
        [URI.fromFilePath('/skills/pdf/references/REFERENCE.md').toString(), 'reference content'],
        [URI.fromFilePath('/skills/pdf-secret/SECRET.md').toString(), 'secret'],
        [URI.fromFilePath('/skills/other/SKILL.md').toString(), 'other skill']
    ]);

    before(() => {
        disableJSDOM = enableJSDOM();
    });

    after(() => {
        disableJSDOM();
    });

    beforeEach(() => {
        readUris = [];
        const skill: Skill = { name: 'pdf', qualifiedName: 'pdf', description: 'PDF', location: skillLocation };
        const fileService = {
            read: async (uri: URI) => {
                readUris.push(uri.toString());
                const value = files.get(uri.toString());
                if (value === undefined) {
                    throw new Error(`not found: ${uri.path}`);
                }
                return { value };
            }
        };
        const container = new Container();
        container.bind(SkillService).toConstantValue({ getSkill: (name: string) => name === 'pdf' ? skill : undefined } as unknown as SkillService);
        container.bind(FileService).toConstantValue(fileService as unknown as FileService);
        container.bind(GetSkillFileContent).toSelf();
        tool = container.get(GetSkillFileContent);
    });

    const call = async (args: object): Promise<string> =>
        await tool.getTool().handler(JSON.stringify(args)) as string;

    it('returns the SKILL.md body without frontmatter when no path is given', async () => {
        expect(await call({ skillName: 'pdf' })).to.equal('See references/REFERENCE.md');
    });

    it('returns a file relative to the skill directory', async () => {
        expect(await call({ skillName: 'pdf', path: 'references/REFERENCE.md' })).to.equal('reference content');
        expect(await call({ skillName: 'pdf', path: './references/../references/REFERENCE.md' })).to.equal('reference content');
        expect(await call({ skillName: 'pdf', path: 'references\\REFERENCE.md' })).to.equal('reference content');
    });

    for (const path of ['../other/SKILL.md', 'references/../../other/SKILL.md', '../pdf-secret/SECRET.md', '/skills/other/SKILL.md', 'C:/skills/other/SKILL.md', '.']) {
        it(`rejects '${path}' without reading it`, async () => {
            expect(await call({ skillName: 'pdf', path })).to.contain('must be relative and stay within the directory');
            expect(readUris).to.be.empty;
        });
    }

    it('reports a missing skill file', async () => {
        expect(await call({ skillName: 'pdf', path: 'references/MISSING.md' })).to.contain('Failed to load skill file');
    });

    it('reports an unknown skill', async () => {
        expect(await call({ skillName: 'unknown', path: 'references/REFERENCE.md' })).to.contain('Skill not found');
    });
});
