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

import { ContentReplacer, Replacement } from './content-replacer.js';

/**
 * Represents a match with its position and the actual matched content
 */
interface MatchInfo {
    startIndex: number;
    endIndex: number;
    matchedContent: string;
    /**
     * Set if an exact match was found after the indentation of its line and extended to the line start,
     * so that the replacement is indented like a whitespace-insensitive match
     */
    extendedToLineStart?: boolean;
}

/**
 * The strategy that found a match
 */
type MatchStrategy = 'exact' | 'normalized-line-endings' | 'line-trimmed' | 'fuzzy-multiline' | 'none';

/**
 * Result of finding matches
 */
interface MatchResult {
    matches: MatchInfo[];
    strategy: MatchStrategy;
}

/**
 * The number of columns a tab is assumed to take when the indentation of a fuzzy match is adjusted
 */
const TAB_WIDTH = 4;

export class ContentReplacerV2Impl implements ContentReplacer {
    /**
     * Applies a list of replacements to the original content using a multi-step matching strategy with improved flexibility.
     * @param originalContent The original file content.
     * @param replacements Array of Replacement objects.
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

            // Try multiple matching strategies
            const matchResult = this.findMatches(updatedContent, oldContent);

            if (matchResult.matches.length === 0) {
                const truncatedOld = this.truncateForError(oldContent);
                errorMessages.push(`Content to replace not found: "${truncatedOld}"`);
            } else if (matchResult.matches.length > 1) {
                if (multiple) {
                    updatedContent = this.replaceAllMatches(updatedContent, matchResult, oldContent, newContent);
                } else {
                    const truncatedOld = this.truncateForError(oldContent);
                    errorMessages.push(`Multiple occurrences found for: "${truncatedOld}". Set 'multiple' to true if multiple occurrences of the oldContent are expected to be ` +
                        'replaced at once.');
                }
            } else {
                updatedContent = this.replaceSingleMatch(updatedContent, matchResult.matches[0], matchResult.strategy, oldContent, newContent);
            }
        });

        return { updatedContent, errors: errorMessages };
    }

    /**
     * Normalizes line endings to LF
     */
    private normalizeLineEndings(text: string): string {
        return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    }

    /**
     * Finds matches using multiple strategies with increasing flexibility
     */
    private findMatches(content: string, search: string): MatchResult {
        // Strategy 1: Exact match
        const exactMatches = this.findExactMatches(content, search);
        if (exactMatches.length > 0) {
            return { matches: this.extendMatchesToLineStart(content, search, exactMatches), strategy: 'exact' };
        }

        // Strategy 2: Match with normalized line endings
        const normalizedMatches = this.findNormalizedLineEndingMatches(content, search);
        if (normalizedMatches.length > 0) {
            return { matches: this.extendMatchesToLineStart(content, search, normalizedMatches), strategy: 'normalized-line-endings' };
        }

        // Strategy 3: Single line trimmed match (for backward compatibility)
        const lineTrimmedMatches = this.findLineTrimmedMatches(content, search);
        if (lineTrimmedMatches.length > 0) {
            return { matches: lineTrimmedMatches, strategy: 'line-trimmed' };
        }

        // Strategy 4: Multi-line fuzzy match with trimmed comparison
        const fuzzyMatches = this.findFuzzyMultilineMatches(content, search);
        if (fuzzyMatches.length > 0) {
            return { matches: fuzzyMatches, strategy: 'fuzzy-multiline' };
        }

        return { matches: [], strategy: 'none' };
    }

    /**
     * Finds all exact matches of a substring within a string.
     */
    private findExactMatches(content: string, search: string): MatchInfo[] {
        const matches: MatchInfo[] = [];
        let startIndex = 0;

        while ((startIndex = content.indexOf(search, startIndex)) !== -1) {
            matches.push({
                startIndex,
                endIndex: startIndex + search.length,
                matchedContent: search
            });
            startIndex += search.length;
        }

        return matches;
    }

    /**
     * Extends the matches that start after only spaces and tabs on their line to the line start.
     * Such a match may begin inside the indentation (e.g. `'  foo()'` in `'    foo()'`), so the indentation of `search` does not tell
     * the indentation of the line. Matches that start after other content on their line, or at the line start, are kept.
     */
    private extendMatchesToLineStart(content: string, search: string, matches: MatchInfo[]): MatchInfo[] {
        if (search.trim().length === 0) {
            return matches;
        }
        let previousEndIndex = 0;
        return matches.map(match => {
            const lineStartIndex = this.getLineStartIndexAt(content, match.startIndex);
            const prefix = content.substring(lineStartIndex, match.startIndex);
            const canExtend = /^[ \t]+$/.test(prefix) && lineStartIndex >= previousEndIndex;
            previousEndIndex = match.endIndex;
            if (!canExtend) {
                return match;
            }
            return {
                startIndex: lineStartIndex,
                endIndex: match.endIndex,
                matchedContent: content.substring(lineStartIndex, match.endIndex),
                extendedToLineStart: true
            };
        });
    }

    /**
     * Returns the index of the start of the line that contains the given index
     */
    private getLineStartIndexAt(content: string, index: number): number {
        let lineStartIndex = index;
        while (lineStartIndex > 0 && content[lineStartIndex - 1] !== '\n' && content[lineStartIndex - 1] !== '\r') {
            lineStartIndex--;
        }
        return lineStartIndex;
    }

    /**
     * Finds matches after normalizing line endings
     */
    private findNormalizedLineEndingMatches(content: string, search: string): MatchInfo[] {
        const normalizedContent = this.normalizeLineEndings(content);
        const normalizedSearch = this.normalizeLineEndings(search);

        const matches: MatchInfo[] = [];
        let startIndex = 0;

        while ((startIndex = normalizedContent.indexOf(normalizedSearch, startIndex)) !== -1) {
            // Map back to original content position
            const originalStartIndex = this.mapNormalizedPositionToOriginal(content, startIndex);
            const originalEndIndex = this.mapNormalizedPositionToOriginal(content, startIndex + normalizedSearch.length);

            matches.push({
                startIndex: originalStartIndex,
                endIndex: originalEndIndex,
                matchedContent: content.substring(originalStartIndex, originalEndIndex)
            });
            startIndex += normalizedSearch.length;
        }

        return matches;
    }

    /**
     * Maps a position in normalized content back to the original content
     */
    private mapNormalizedPositionToOriginal(originalContent: string, normalizedPosition: number): number {
        let originalPos = 0;
        let normalizedPos = 0;

        while (normalizedPos < normalizedPosition && originalPos < originalContent.length) {
            if (originalPos + 1 < originalContent.length &&
                originalContent[originalPos] === '\r' &&
                originalContent[originalPos + 1] === '\n') {
                // CRLF in original maps to single LF in normalized
                originalPos += 2;
                normalizedPos += 1;
            } else if (originalContent[originalPos] === '\r') {
                // Single CR in original maps to LF in normalized
                originalPos += 1;
                normalizedPos += 1;
            } else {
                // All other characters map 1:1
                originalPos += 1;
                normalizedPos += 1;
            }
        }

        return originalPos;
    }

    /**
     * Attempts to find matches by trimming whitespace from lines (single line only, for backward compatibility)
     */
    private findLineTrimmedMatches(content: string, search: string): MatchInfo[] {
        const trimmedSearch = search.trim();
        const lines = this.splitLines(content);

        for (let i = 0; i < lines.length; i++) {
            const trimmedLine = lines[i].trim();
            if (trimmedLine === trimmedSearch) {
                // Calculate the starting index of this line in the original content
                const startIndex = this.getLineStartIndex(content, i);
                const endIndex = startIndex + lines[i].length;
                return [{
                    startIndex,
                    endIndex,
                    matchedContent: lines[i]
                }];
            }
        }

        return [];
    }

    /**
     * Finds matches using fuzzy multi-line comparison with trimmed lines
     */
    private findFuzzyMultilineMatches(content: string, search: string): MatchInfo[] {
        // Extract non-empty lines from search for matching
        const searchLines = this.splitLines(search);
        const nonEmptySearchLines = searchLines
            .map(line => line.trim())
            .filter(line => line.length > 0);

        if (nonEmptySearchLines.length === 0) { return []; }

        const contentLines = this.splitLines(content);
        const matches: MatchInfo[] = [];

        // Try to find sequences in content that match all non-empty lines from search
        for (let contentStart = 0; contentStart < contentLines.length; contentStart++) {
            // First, check if this could be a valid starting position
            const startLineTrimmed = contentLines[contentStart].trim();
            if (startLineTrimmed.length === 0 || startLineTrimmed !== nonEmptySearchLines[0]) {
                continue;
            }

            let searchIndex = 1; // We already matched the first line
            let contentIndex = contentStart + 1;
            let lastMatchedLine = contentStart;

            // Try to match remaining non-empty lines from search
            while (searchIndex < nonEmptySearchLines.length && contentIndex < contentLines.length) {
                const contentLineTrimmed = contentLines[contentIndex].trim();

                if (contentLineTrimmed.length === 0) {
                    // Skip empty lines in content
                    contentIndex++;
                } else if (contentLineTrimmed === nonEmptySearchLines[searchIndex]) {
                    // Found a match
                    lastMatchedLine = contentIndex;
                    searchIndex++;
                    contentIndex++;
                } else {
                    // No match, this starting position doesn't work
                    break;
                }
            }

            // Check if we matched all non-empty lines
            if (searchIndex === nonEmptySearchLines.length) {
                const startIndex = this.getLineStartIndex(content, contentStart);
                const endIndex = this.getLineEndIndex(content, lastMatchedLine);

                matches.push({
                    startIndex,
                    endIndex,
                    matchedContent: content.substring(startIndex, endIndex)
                });
            }
        }

        return matches;
    }

    /**
     * Calculates the starting index of a specific line number in the content.
     */
    private getLineStartIndex(content: string, lineNumber: number): number {
        if (lineNumber === 0) { return 0; }

        let index = 0;
        let currentLine = 0;

        while (currentLine < lineNumber && index < content.length) {
            if (content[index] === '\r' && index + 1 < content.length && content[index + 1] === '\n') {
                index += 2; // CRLF
                currentLine++;
            } else if (content[index] === '\r' || content[index] === '\n') {
                index += 1; // CR or LF
                currentLine++;
            } else {
                index += 1;
            }
        }

        return index;
    }

    /**
     * Calculates the ending index of a specific line number in the content (including the line).
     */
    private getLineEndIndex(content: string, lineNumber: number): number {
        const lines = this.splitLines(content);
        if (lineNumber >= lines.length) {
            return content.length;
        }
        return this.getLineStartIndex(content, lineNumber) + lines[lineNumber].length;
    }

    /**
     * Replaces a single match, adjusting the indentation of the replacement if the match was not exact
     */
    private replaceSingleMatch(content: string, match: MatchInfo, strategy: MatchStrategy, oldContent: string, newContent: string): string {
        const beforeMatch = content.substring(0, match.startIndex);
        const afterMatch = content.substring(match.endIndex);
        const replacement = this.createReplacement(content, match, strategy, oldContent, newContent);
        return beforeMatch + replacement + afterMatch;
    }

    /**
     * Replaces all matches, adjusting the indentation of each replacement if the matches were not exact
     */
    private replaceAllMatches(content: string, matchResult: MatchResult, oldContent: string, newContent: string): string {
        // Sort matches by position (descending) to avoid position shifts
        const sortedMatches = this.removeOverlappingMatches(matchResult.matches).sort((a, b) => b.startIndex - a.startIndex);

        let result = content;
        for (const match of sortedMatches) {
            const beforeMatch = result.substring(0, match.startIndex);
            const afterMatch = result.substring(match.endIndex);
            const replacement = this.createReplacement(content, match, matchResult.strategy, oldContent, newContent);
            result = beforeMatch + replacement + afterMatch;
        }

        return result;
    }

    /**
     * Removes the matches that overlap a match before them, e.g. the fuzzy matches of `'x\nx'` that start at each line of `'x\nx\nx'`
     */
    private removeOverlappingMatches(matches: MatchInfo[]): MatchInfo[] {
        const result: MatchInfo[] = [];
        for (const match of [...matches].sort((a, b) => a.startIndex - b.startIndex)) {
            if (result.length === 0 || match.startIndex >= result[result.length - 1].endIndex) {
                result.push(match);
            }
        }
        return result;
    }

    /**
     * Creates the text that replaces a match: `newContent` with the line endings of `content`.
     * Its indentation is adjusted if the match ignored whitespace, or if `newContent` is indented less than `oldContent`.
     */
    private createReplacement(content: string, match: MatchInfo, strategy: MatchStrategy, oldContent: string, newContent: string): string {
        // Detect the line ending style from entire original content, not just the match
        const originalLineEnding = content.includes('\r\n') ? '\r\n' :
            content.includes('\r') ? '\r' : '\n';

        // Convert line endings in newContent to match original
        const newContentWithCorrectLineEndings = this.convertLineEndings(newContent, originalLineEnding);

        const oldBaseIndent = this.getBaseIndentation(oldContent);
        if ((strategy === 'exact' || strategy === 'normalized-line-endings') && !match.extendedToLineStart) {
            // `oldContent` matched with its whitespace, so `newContent` is indented like the file,
            // unless the model left out the indentation of `newContent`
            const newBaseIndent = this.getBaseIndentation(newContent);
            const oldReferenceIndent = this.getReferenceIndentation(oldContent, newContent);
            if (this.getIndentationWidth(newBaseIndent) < this.getIndentationWidth(oldReferenceIndent)) {
                return this.adjustIndentation(oldReferenceIndent, newBaseIndent, oldContent, newContentWithCorrectLineEndings, originalLineEnding);
            }
            return this.clearAddedWhitespaceLines(oldContent, newContentWithCorrectLineEndings, originalLineEnding);
        }
        const targetIndent = this.getBaseIndentation(match.matchedContent);
        if (match.extendedToLineStart) {
            return this.adjustExtendedMatchIndentation(targetIndent, oldBaseIndent, oldContent, newContentWithCorrectLineEndings, originalLineEnding);
        }
        return this.adjustIndentation(targetIndent, oldBaseIndent, oldContent, newContentWithCorrectLineEndings, originalLineEnding);
    }

    /**
     * Adjusts the indentation of `newContent` for an exact match that was extended to the start of its line.
     * Only the first line of `oldContent` was found without the indentation of the file, so the first line is shifted
     * like in a whitespace-insensitive match. The following lines are kept if `oldContent` has non-empty following lines,
     * since these matched exactly and are indented like the file, or if all of them are indented at least as deep as the line of the match.
     * Otherwise they are shifted like the first line.
     */
    private adjustExtendedMatchIndentation(targetIndent: string, referenceIndent: string, oldContent: string, newContent: string, lineEnding: string): string {
        const [firstLine, ...followingLines] = this.splitLines(newContent);
        if (followingLines.length === 0 || !this.followsFileIndentation(targetIndent, oldContent, followingLines)) {
            return this.adjustIndentation(targetIndent, referenceIndent, oldContent, newContent, lineEnding);
        }
        return this.adjustIndentation(targetIndent, referenceIndent, oldContent, firstLine, lineEnding) + lineEnding
            + this.clearAddedWhitespaceLines(oldContent, followingLines.join(lineEnding), lineEnding);
    }

    /**
     * Tells whether the lines of `newContent` after the first one are indented like the file
     */
    private followsFileIndentation(targetIndent: string, oldContent: string, followingLines: string[]): boolean {
        const oldContentHasFollowingLines = this.splitLines(oldContent).slice(1).some(line => line.trim().length > 0);
        if (oldContentHasFollowingLines) {
            return true;
        }
        const targetWidth = this.getIndentationWidth(targetIndent);
        return followingLines.every(line => line.trim().length === 0 || this.getIndentationWidth(this.getIndentation(line)) >= targetWidth);
    }

    /**
     * Adjusts the indentation of `newContent`: every line is shifted by the difference between `targetIndent`,
     * the indentation of the matched lines in the file, and `referenceIndent`, the indentation `newContent` is written relative to.
     * Shifting stops at column 0. Whitespace-only lines that are not in `oldContent` become empty.
     */
    private adjustIndentation(targetIndent: string, referenceIndent: string, oldContent: string, newContent: string, lineEnding: string): string {
        const shift = this.getIndentationWidth(targetIndent) - this.getIndentationWidth(referenceIndent);
        // Follow the file's indentation style. If the match is not indented, there is nothing to follow, so keep the style of each line.
        const fileUsesTabs = targetIndent.length > 0 ? targetIndent.includes('\t') : undefined;
        const oldLines = new Set(this.splitLines(oldContent));

        const result = this.splitLines(newContent).map(line => {
            if (line.trim().length === 0) {
                return this.clearAddedWhitespaceLine(line, oldLines);
            }
            const indent = this.getIndentation(line);
            const useTabs = fileUsesTabs ?? indent.includes('\t');
            if (shift === 0 && useTabs === indent.includes('\t')) {
                return line;
            }
            const width = Math.max(0, this.getIndentationWidth(indent) + shift);
            return this.createIndentation(width, useTabs) + line.substring(indent.length);
        });

        return result.join(lineEnding);
    }

    /**
     * Empties the whitespace-only lines of `newContent` that are not in `oldContent`
     */
    private clearAddedWhitespaceLines(oldContent: string, newContent: string, lineEnding: string): string {
        const oldLines = new Set(this.splitLines(oldContent));
        return this.splitLines(newContent)
            .map(line => line.trim().length === 0 ? this.clearAddedWhitespaceLine(line, oldLines) : line)
            .join(lineEnding);
    }

    /**
     * Keeps a whitespace-only line of `oldContent`, e.g. in a multi-line string, but empties one the model added,
     * so that no trailing whitespace is introduced
     */
    private clearAddedWhitespaceLine(line: string, oldLines: Set<string>): string {
        return oldLines.has(line) ? line : '';
    }

    /**
     * Splits the given content into lines, accepting any line ending
     */
    private splitLines(content: string): string[] {
        return content.split(/\r\n|\r|\n/);
    }

    /**
     * Returns the indentation of the first non-empty line of the given content
     */
    private getBaseIndentation(content: string): string {
        const firstLine = this.splitLines(content).find(line => line.trim().length > 0);
        return firstLine ? this.getIndentation(firstLine) : '';
    }

    /**
     * Returns the indentation of `oldContent` that the first non-empty line of `newContent` corresponds to:
     * that of the first line of `oldContent` with the same text, or else the smallest one of `oldContent`,
     * as `newContent` may leave out the deeper lines `oldContent` starts with
     */
    private getReferenceIndentation(oldContent: string, newContent: string): string {
        const oldLines = this.splitLines(oldContent).filter(line => line.trim().length > 0);
        const newFirstLine = this.splitLines(newContent).find(line => line.trim().length > 0)?.trim();
        const sameLine = oldLines.find(line => line.trim() === newFirstLine);
        if (sameLine !== undefined) {
            return this.getIndentation(sameLine);
        }
        return oldLines
            .map(line => this.getIndentation(line))
            .reduce<string | undefined>((smallest, indent) =>
                smallest === undefined || this.getIndentationWidth(indent) < this.getIndentationWidth(smallest) ? indent : smallest, undefined) ?? '';
    }

    /**
     * Returns the leading whitespace of the given line
     */
    private getIndentation(line: string): string {
        return line.match(/^[ \t]*/)?.[0] ?? '';
    }

    /**
     * Returns the number of columns the given indentation takes
     */
    private getIndentationWidth(indentation: string): number {
        let width = 0;
        for (const character of indentation) {
            width += character === '\t' ? TAB_WIDTH : 1;
        }
        return width;
    }

    /**
     * Creates an indentation of the given number of columns, using tabs as far as possible if `useTabs` is set
     */
    private createIndentation(width: number, useTabs: boolean): string {
        if (!useTabs) {
            return ' '.repeat(width);
        }
        return '\t'.repeat(Math.floor(width / TAB_WIDTH)) + ' '.repeat(width % TAB_WIDTH);
    }

    /**
     * Converts line endings in content to the specified line ending style
     */
    private convertLineEndings(content: string, lineEnding: string): string {
        // First normalize to LF
        const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

        // Then convert to target line ending
        if (lineEnding === '\r\n') {
            return normalized.replace(/\n/g, '\r\n');
        } else if (lineEnding === '\r') {
            return normalized.replace(/\n/g, '\r');
        }
        return normalized;
    }

    /**
     * Truncates content for error messages to avoid overly long error messages
     */
    private truncateForError(content: string, maxLength: number = 100): string {
        if (content.length <= maxLength) {
            return content;
        }

        const half = Math.floor(maxLength / 2) - 3; // -3 for "..."
        return content.substring(0, half) + '...' + content.substring(content.length - half);
    }
}
