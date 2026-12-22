// *****************************************************************************
// Copyright (C) 2025 EclipseSource GmbH.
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

export interface Replacement {
    oldContent: string;
    newContent: string;
    multiple?: boolean;
}

export interface ContentReplacer {
    /**
     * Applies a list of replacements to the original content using a multi-step matching strategy.
     * @param originalContent The original file content.
     * @param replacements Array of Replacement objects.
     * @returns An object containing the updated content and any error messages.
     */
    applyReplacements(originalContent: string, replacements: Replacement[]): { updatedContent: string, errors: string[] };
}

export class ContentReplacerV1Impl implements ContentReplacer {
    /**
     * Applies a list of replacements to the original content using a multi-step matching strategy.
     * @param originalContent The original file content.
     * @param replacements Array of Replacement objects.
     * @param allowMultiple If true, all occurrences of each oldContent will be replaced. If false, an error is returned when multiple occurrences are found.
     * @returns An object containing the updated content and any error messages.
     */
    applyReplacements(originalContent: string, replacements: Replacement[]): { updatedContent: string, errors: string[] } {
        let updatedContent = originalContent;
        const errorMessages: string[] = [];

        // Guard against conflicting replacements: if the same oldContent appears with different newContent, return with an error.
        const conflictMap = new Map<string, string>();
        for (const replacement of replacements) {
            if (conflictMap.has(replacement.oldContent) && conflictMap.get(replacement.oldContent) !== replacement.newContent) {
                return { updatedContent: originalContent, errors: [`Conflicting replacement values for: "${replacement.oldContent}"`] };
            }
            conflictMap.set(replacement.oldContent, replacement.newContent);
        }

        replacements.forEach(({ oldContent, newContent, multiple }) => {
            // If the old content is empty, prepend the new content to the beginning of the file (e.g. in new file)
            if (oldContent === '') {
                updatedContent = newContent + updatedContent;
                return;
            }

            const exactMatches = this.findExactMatches(updatedContent, oldContent);
            if (exactMatches.length > 0) {
                if (exactMatches.length > 1) {
                    if (multiple) {
                        updatedContent = this.replaceContentAll(updatedContent, oldContent, newContent);
                    } else {
                        errorMessages.push(`Multiple occurrences found for: "${oldContent}". Set 'multiple' to true if multiple occurrences of the oldContent are expected to be ` +
                            'replaced at once.');
                    }
                } else {
                    updatedContent = this.replaceContentOnce(updatedContent, oldContent, newContent);
                }
                return;
            }

            // No exact match: fall back to lines whose trimmed content matches.
            // The old content itself does not occur verbatim here, so the
            // matched lines must be replaced by range, not by exact search.
            const trimmedMatches = this.findLineTrimmedMatches(updatedContent, oldContent);
            if (trimmedMatches.length === 0) {
                errorMessages.push(`Content to replace not found: "${oldContent}"`);
            } else if (trimmedMatches.length > 1) {
                if (multiple) {
                    // Replace right-to-left so earlier indices stay valid.
                    for (let i = trimmedMatches.length - 1; i >= 0; i--) {
                        updatedContent = this.replaceLineRange(updatedContent, trimmedMatches[i].startIndex, trimmedMatches[i].endIndex, newContent);
                    }
                } else {
                    errorMessages.push(`Multiple occurrences found for: "${oldContent}". Set 'multiple' to true if multiple occurrences of the oldContent are expected to be ` +
                        'replaced at once.');
                }
            } else {
                updatedContent = this.replaceLineRange(updatedContent, trimmedMatches[0].startIndex, trimmedMatches[0].endIndex, newContent);
            }
        });

        return { updatedContent, errors: errorMessages };
    }

    /**
     * Finds all exact matches of a substring within a string.
     * @param content The content to search within.
     * @param search The substring to search for.
     * @returns An array of starting indices where the exact substring is found.
     */
    private findExactMatches(content: string, search: string): number[] {
        const indices: number[] = [];
        let startIndex = 0;

        while ((startIndex = content.indexOf(search, startIndex)) !== -1) {
            indices.push(startIndex);
            startIndex += search.length;
        }

        return indices;
    }

    /**
     * Attempts to find matches by trimming whitespace from lines in the original content and the search string.
     * @param content The original content.
     * @param search The substring to search for, potentially with varying whitespace.
     * @returns An array of starting indices where a trimmed match is found.
     */
    private findLineTrimmedMatches(content: string, search: string): { startIndex: number, endIndex: number }[] {
        const trimmedSearch = search.trim();
        const lines = content.split('\n');
        const matches: { startIndex: number, endIndex: number }[] = [];
        let offset = 0;
        for (let i = 0; i < lines.length; i++) {
            if (lines[i].trim() === trimmedSearch) {
                matches.push({ startIndex: offset, endIndex: offset + lines[i].length });
            }
            offset += lines[i].length + 1; // +1 for the newline character
        }
        return matches;
    }

    /**
     * Replaces the first occurrence of oldContent with newContent in the content.
     * @param content The original content.
     * @param oldContent The content to be replaced.
     * @param newContent The content to replace with.
     * @returns The content after replacement.
     */
    private replaceContentOnce(content: string, oldContent: string, newContent: string): string {
        const index = content.indexOf(oldContent);
        if (index === -1) { return content; }
        return content.substring(0, index) + newContent + content.substring(index + oldContent.length);
    }

    /**
     * Replaces all occurrences of oldContent with newContent in the content.
     * @param content The original content.
     * @param oldContent The content to be replaced.
     * @param newContent The content to replace with.
     * @returns The content after all replacements.
     */
    private replaceContentAll(content: string, oldContent: string, newContent: string): string {
        return content.split(oldContent).join(newContent);
    }
    /**
     * Replaces the content between `startIndex` and `endIndex` (exclusive) with `newContent`.
     */
    private replaceLineRange(content: string, startIndex: number, endIndex: number, newContent: string): string {
        return content.substring(0, startIndex) + newContent + content.substring(endIndex);
    }
}
