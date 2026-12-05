// *****************************************************************************
// Copyright (C) 2026 Contributors to the Eclipse Foundation and others.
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
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { expect } from 'chai';
import type { ILink } from 'xterm';
import type { LinkContext } from './terminal-link-helpers.js';
import type { TerminalLink, TerminalLinkProvider, TerminalLinkProviderContribution } from './terminal-link-provider.js';
import type { TerminalWidgetImpl } from './terminal-widget-impl.js';

describe('TerminalLinkProviderContribution', () => {

    let disableJSDOM: () => void;
    let ContributionClass: typeof TerminalLinkProviderContribution;

    before(async () => {
        disableJSDOM = enableJSDOM();
        (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => undefined;
        const { FrontendApplicationConfigProvider } = await import('@theia/core/lib/browser/frontend-application-config-provider');
        FrontendApplicationConfigProvider.set({});
        ({ TerminalLinkProviderContribution: ContributionClass } = await import('./terminal-link-provider.js'));
    });

    after(() => {
        disableJSDOM();
    });

    function createHarness(providers: TerminalLinkProvider[], lineText: string): {
        provideLinks: () => Promise<ILink[]>;
        warnings: unknown[];
    } {
        let registeredProvider: { provideLinks: (line: number, callback: (links?: ILink[]) => void) => void } | undefined;
        const bufferLine = {
            isWrapped: false,
            translateToString: (): string => lineText
        };
        const fakeTerminal = {
            cols: Math.max(80, lineText.length + 1),
            buffer: {
                active: {
                    length: 1,
                    getLine: (index: number): typeof bufferLine | undefined => index === 0 ? bufferLine : undefined
                }
            },
            registerLinkProvider: (provider: { provideLinks: (line: number, callback: (links?: ILink[]) => void) => void }): { dispose: () => void } => {
                registeredProvider = provider;
                return { dispose: (): void => undefined };
            }
        };
        const widget = {
            getTerminal: (): typeof fakeTerminal => fakeTerminal
        } as unknown as TerminalWidgetImpl;

        const warnings: unknown[] = [];
        const logger = new MockLogger();
        logger.warn = async (message: unknown): Promise<void> => {
            warnings.push(message);
        };

        const contribution = Object.create(ContributionClass.prototype) as TerminalLinkProviderContribution;
        Object.assign(contribution, {
            terminalLinkContributionProvider: {
                getContributions: () => providers
            },
            xtermLinkFactory: (link: TerminalLink, _terminal: TerminalWidgetImpl, context: LinkContext): ILink => ({
                text: context.text.substring(link.startIndex, link.startIndex + link.length),
                range: {
                    start: { x: link.startIndex + 1, y: 1 },
                    end: { x: link.startIndex + link.length, y: 1 }
                },
                activate: (): void => {
                    link.handle();
                }
            }),
            logger
        });
        contribution.onCreate(widget);

        return {
            provideLinks: (): Promise<ILink[]> => new Promise(resolve => {
                registeredProvider!.provideLinks(1, links => resolve(links ?? []));
            }),
            warnings
        };
    }

    it('should prefer higher-priority providers when returned link ranges overlap', async () => {
        const invoked: string[] = [];
        const fallbackProvider: TerminalLinkProvider = {
            priority: -100,
            provideLinks: async () => [{
                startIndex: 0,
                length: 16,
                handle: async () => { invoked.push('fallback'); }
            }]
        };
        const fileProvider: TerminalLinkProvider = {
            provideLinks: async () => [{
                startIndex: 0,
                length: 16,
                handle: async () => { invoked.push('file'); }
            }]
        };
        const pluginProvider: TerminalLinkProvider = {
            provideLinks: async () => [{
                startIndex: 17,
                length: 8,
                handle: async () => { invoked.push('plugin'); }
            }]
        };

        // Even when fallbackProvider is registered first, fileProvider and pluginProvider must win.
        const harness = createHarness([fallbackProvider, fileProvider, pluginProvider], '/tmp/outside.txt JIRA-123');
        const links = await harness.provideLinks();
        expect(links).to.have.lengthOf(2);
        links[0].activate({} as MouseEvent, links[0].text);
        links[1].activate({} as MouseEvent, links[1].text);
        expect(invoked).to.deep.equal(['file', 'plugin']);
    });

    it('should drop partial overlaps while keeping adjacent non-overlapping links', async () => {
        const invoked: string[] = [];
        const primary: TerminalLinkProvider = {
            provideLinks: async () => [{
                startIndex: 0,
                length: 5,
                handle: async () => { invoked.push('primary'); }
            }]
        };
        const secondary: TerminalLinkProvider = {
            priority: -100,
            provideLinks: async () => [
                {
                    startIndex: 3,
                    length: 4,
                    handle: async () => { invoked.push('overlapping'); }
                },
                {
                    startIndex: 5,
                    length: 5,
                    handle: async () => { invoked.push('adjacent'); }
                }
            ]
        };

        const harness = createHarness([secondary, primary], '0123456789');
        const links = await harness.provideLinks();
        expect(links).to.have.lengthOf(2);
        links[0].activate({} as MouseEvent, links[0].text);
        links[1].activate({} as MouseEvent, links[1].text);
        expect(invoked).to.deep.equal(['primary', 'adjacent']);
    });

    it('should continue providing links when one provider rejects', async () => {
        const failing: TerminalLinkProvider = {
            provideLinks: async () => {
                throw new Error('boom');
            }
        };
        const healthy: TerminalLinkProvider = {
            provideLinks: async () => [{
                startIndex: 0,
                length: 10,
                handle: async () => undefined
            }]
        };

        const harness = createHarness([failing, healthy], '/tmp/a.txt');
        const links = await harness.provideLinks();
        expect(links).to.have.lengthOf(1);
        expect(harness.warnings).to.have.lengthOf(1);
    });
});
