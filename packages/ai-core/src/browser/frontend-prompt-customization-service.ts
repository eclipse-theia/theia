// *****************************************************************************
// Copyright (C) 2024 EclipseSource GmbH.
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

import { DisposableCollection, URI, Event, Emitter, ILogger } from '@theia/core';
import { OpenerService } from '@theia/core/lib/browser';
import { inject, injectable, postConstruct, named } from '@theia/core/shared/inversify';
import {
    PromptFragmentCustomizationService, CustomAgentDescription, CustomAgentPromptVariant, CustomizedPromptFragment, CommandPromptFragmentMetadata, CustomAgentsLocation,
    PromptFragmentCustomizationSource, CustomAgentPromptOverrideMergeReport
} from '../common/index.js';
import { ConfigurableInMemoryResources } from '../common/configurable-in-memory-resources.js';
import { parseFrontmatter, serializeFrontmatter } from '../common/frontmatter.js';
import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { FileChangesEvent } from '@theia/filesystem/lib/common/files';
import { AICorePreferences, PREFERENCE_NAME_PROMPT_TEMPLATES } from '../common/ai-core-preferences.js';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { PROMPT_TEMPLATE_EXTENSION } from './prompttemplate-contribution.js';
import { parseTemplateWithMetadata, ParsedTemplate } from './prompttemplate-parser.js';
import { WorkspaceService } from '@theia/workspace/lib/browser';

/**
 * Subdirectory (relative to a prompt-templates scope) holding one folder per custom agent.
 */
export const CUSTOM_AGENTS_DIRECTORY = 'agents';

/**
 * Filename of the per-agent definition file (frontmatter + prompt body) inside `agents/<id>/`.
 */
export const CUSTOM_AGENT_FILE_NAME = 'agent.md';

/**
 * Filename of the legacy single-file custom-agent format (pre-1.73). No longer loaded; a scope
 * that still holds one only triggers a warning.
 */
const LEGACY_CUSTOM_AGENTS_FILE_NAME = 'customAgents.yml';

/**
 * Filename stem (without extension) of the prompt override created by the old "Edit prompt"
 * action. Lives at `<scope>/agents/<id>/prompt.prompttemplate` and maps to the agent's prompt id
 * `<id>_prompt`. Like `<agent-name>_prompt.prompttemplate`, it is excluded from the variant
 * loader, applies over the agent prompt until merged, and is never created anymore.
 */
export const CUSTOM_AGENT_DEFAULT_PROMPT_STEM = 'prompt';

/** The prompt overrides of the custom agents in one scope. */
interface CustomAgentScopePromptOverrides {
    scope: URI;
    agents: { folder: URI, overrides: URI[] }[];
}

/** Suffix appended to a prompt override's filename when it is merged into its agent file. */
const CUSTOM_AGENT_PROMPT_OVERRIDE_BACKUP_SUFFIX = '.bak';

/**
 * Workspace-relative parent folder whose `agents/` folder is deprecated as a custom-agent
 * location. Agents there are still loaded, with a warning, but it is no longer offered as a
 * creation location. Discovery is removed in 1.79.
 */
export const DEPRECATED_CUSTOM_AGENT_WORKSPACE_DIRECTORY = '.prompts';

/**
 * Workspace-relative parent folders scanned for custom agents, independent of the configurable
 * prompt-templates directories. Scanning both folders mirrors the skills convention introduced
 * in #17553, but the duplicate-id precedence is intentionally inverted: here `.agents` is listed
 * first, so it becomes the default location for newly created agents and wins over `.prompts`,
 * whereas for skills `.prompts` wins over `.agents` (see `combineSkillDirectories` in
 * `skill-service.ts`). `.prompts` is retained for backward compatibility with agents authored
 * before the move to `.agents`; see {@link DEPRECATED_CUSTOM_AGENT_WORKSPACE_DIRECTORY}.
 */
export const CUSTOM_AGENT_WORKSPACE_DIRECTORIES = ['.agents', DEPRECATED_CUSTOM_AGENT_WORKSPACE_DIRECTORY];

interface CustomAgentFrontmatter {
    name: string;
    description: string;
    defaultLLM: string;
    showInChat?: boolean;
    /** Allowed but ignored when present; if set, must match the folder name. */
    id?: string;
}

namespace CustomAgentFrontmatter {
    export function is(value: unknown): value is CustomAgentFrontmatter {
        if (!value || typeof value !== 'object') {
            return false;
        }
        const entry = value as Record<string, unknown>;
        if (typeof entry.name !== 'string' || typeof entry.description !== 'string' || typeof entry.defaultLLM !== 'string') {
            return false;
        }
        if ('showInChat' in entry && typeof entry.showInChat !== 'boolean') {
            return false;
        }
        if ('id' in entry && typeof entry.id !== 'string') {
            return false;
        }
        return true;
    }
}

export enum CustomizationSource {
    CUSTOMIZED = 1,
    FOLDER = 2,
    FILE = 3,
}

export function getCustomizationSourceString(origin: CustomizationSource): string {
    switch (origin) {
        case CustomizationSource.FILE:
            return 'Workspace Template Files';
        case CustomizationSource.FOLDER:
            return 'Workspace Template Directories';
        default:
            return 'Prompt Templates Folder';
    }
}

/**
 * Interface defining properties that can be updated in the customization service
 */
export interface PromptFragmentCustomizationProperties {
    /** Array of directory paths to load templates from */
    directoryPaths?: string[];

    /** Array of file paths to treat as templates */
    filePaths?: string[];

    /** Array of file extensions to consider as template files */
    extensions?: string[];

    /**
     * Absolute parent directories scanned for custom agents (their `agents/` folder),
     * independent of {@link directoryPaths}. Resolved from
     * {@link CUSTOM_AGENT_WORKSPACE_DIRECTORIES} against the workspace roots.
     */
    agentDirectoryPaths?: string[];
}

/**
 * Internal representation of a fragment entry in the customization service
 * Extends TemplateMetadata to include command-related properties
 */
interface PromptFragmentCustomization extends CommandPromptFragmentMetadata {
    /** The template content */
    template: string;

    /** Source URI where this template is stored (first/primary source when merged) */
    sourceUri: string;

    /** All source URIs when multiple equal-priority sources were merged */
    sourceUris: string[];

    /** Source type of the customization */
    origin: CustomizationSource;

    /** Priority level (higher values override lower ones) */
    priority: number;

    /** Fragment ID */
    id: string;

    /** Unique customization ID */
    customizationId: string;
}

/**
 * Information about a template file being watched for changes
 */
interface WatchedFileInfo {
    /** The URI of the watched file */
    uri: URI;

    /** The fragment ID associated with this file */
    fragmentId: string;

    /** The customization ID for this file */
    customizationId: string;
}

@injectable()
export class DefaultPromptFragmentCustomizationService implements PromptFragmentCustomizationService {
    @inject(EnvVariablesServer)
    protected readonly envVariablesServer: EnvVariablesServer;

    @inject(AICorePreferences)
    protected readonly preferences: AICorePreferences;

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(OpenerService)
    protected readonly openerService: OpenerService;

    @inject(ConfigurableInMemoryResources)
    protected readonly inMemoryResources: ConfigurableInMemoryResources;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(ILogger) @named('ai-core:DefaultPromptFragmentCustomizationService')
    protected readonly logger: ILogger;

    /** Stores URI strings of template files from directories currently being monitored for changes. */
    protected trackedTemplateURIs = new Set<string>();

    /** Contains the currently active customization, mapped by prompt fragment ID. */
    protected activeCustomizations = new Map<string, PromptFragmentCustomization>();

    /** Tracks all loaded customizations, including overridden ones, mapped by source URI. */
    protected allCustomizations = new Map<string, PromptFragmentCustomization>();

    /** Stores additional directory paths for loading template files. */
    protected additionalTemplateDirs = new Set<string>();

    /**
     * Built-in parent directories scanned for custom agents (`.agents`, `.prompts`), independent of
     * {@link additionalTemplateDirs}. Insertion order is preserved so the first entry (`.agents`)
     * acts as the default location for newly created agents.
     */
    protected customAgentDirs = new Set<string>();

    /** Contains file extensions that identify prompt template files. */
    protected templateExtensions = new Set<string>([PROMPT_TEMPLATE_EXTENSION]);

    /** Stores specific file paths, provided by the settings, that should be treated as templates. */
    protected workspaceTemplateFiles = new Set<string>();

    /** Maps URI strings to WatchedFileInfo objects for individually watched template files. */
    protected watchedFiles = new Map<string, WatchedFileInfo>();

    /** Collection of disposable resources for cleanup when the service updates or is disposed. */
    protected toDispose = new DisposableCollection();

    protected readonly onDidChangePromptFragmentCustomizationEmitter = new Emitter<string[]>();
    readonly onDidChangePromptFragmentCustomization: Event<string[]> = this.onDidChangePromptFragmentCustomizationEmitter.event;

    protected readonly onDidChangeCustomAgentsEmitter = new Emitter<void>();

    readonly onDidChangeCustomAgents: Event<void> = this.onDidChangeCustomAgentsEmitter.event;

    /** `customAgents.yml` files already reported by {@link warnIfLegacyCustomAgentsFile}. */
    protected readonly warnedLegacyCustomAgentsFiles = new Set<string>();

    /** Deprecated `agents/` directories already reported by {@link warnIfDeprecatedCustomAgentScope}. */
    protected readonly warnedDeprecatedCustomAgentDirectories = new Set<string>();

    /** Templates already reported by {@link warnAboutNameBasedPromptTemplates}. */
    protected readonly warnedNameBasedPromptTemplates = new Set<string>();

    @postConstruct()
    protected init(): void {
        this.preferences.onPreferenceChanged(event => {
            if (event.preferenceName === PREFERENCE_NAME_PROMPT_TEMPLATES) {
                this.update();
            }
        });
        this.update();
    }

    /**
     * Updates the service by reloading all template files and watching for changes
     */
    protected async update(): Promise<void> {
        this.toDispose.dispose();
        // we need to assign local variables, so that updates running in parallel don't interfere with each other
        const activeCustomizationsCopy = new Map<string, PromptFragmentCustomization>();
        const trackedTemplateURIsCopy = new Set<string>();
        const allCustomizationsCopy = new Map<string, PromptFragmentCustomization>();
        const watchedFilesCopy = new Map<string, WatchedFileInfo>();

        // Process in order of priority (lowest to highest)
        // First process the main templates directory (lowest priority)
        const templatesURI = await this.getTemplatesDirectoryURI();
        await this.processTemplateDirectory(
            activeCustomizationsCopy, trackedTemplateURIsCopy, allCustomizationsCopy, templatesURI, 1, CustomizationSource.CUSTOMIZED); // Priority 1 for customized fragments

        // Process additional template directories (medium priority). Skip any directory that
        // resolves to the main templates directory — a user can set both prefs to the same
        // path; re-processing the same dir overwrites the priority-1 entries with priority-2,
        // which then hides them from `editBuiltIn`'s priority-1-only lookup.
        const processedScopeKeys = new Set<string>([templatesURI.toString()]);
        for (const dirURI of this.getDedupedAdditionalScopes(templatesURI)) {
            processedScopeKeys.add(dirURI.toString());
            await this.processTemplateDirectory(
                activeCustomizationsCopy, trackedTemplateURIsCopy, allCustomizationsCopy, dirURI, 2, CustomizationSource.FOLDER); // Priority 2 for folder fragments
        }

        // Process built-in custom-agent directories (`.agents`/`.prompts`) not already covered as
        // template directories above: register the prompt fragments inside their `agents/<id>/`
        // folders and watch them, so agents under these scopes get the same live refresh and
        // prompt-fragment editing as those under template directories — without loading loose
        // prompt templates from these built-in scopes themselves.
        for (const dirPath of this.customAgentDirs) {
            const scopeURI = URI.fromFilePath(dirPath);
            if (processedScopeKeys.has(scopeURI.toString())) {
                continue;
            }
            processedScopeKeys.add(scopeURI.toString());
            await this.processCustomAgentScope(
                activeCustomizationsCopy, trackedTemplateURIsCopy, allCustomizationsCopy, scopeURI, 2, CustomizationSource.FOLDER);
        }

        // Process specific template files (highest priority)
        await this.processTemplateFiles(activeCustomizationsCopy, trackedTemplateURIsCopy, allCustomizationsCopy, watchedFilesCopy);

        this.activeCustomizations = activeCustomizationsCopy;
        this.trackedTemplateURIs = trackedTemplateURIsCopy;
        this.allCustomizations = allCustomizationsCopy;
        this.watchedFiles = watchedFilesCopy;

        this.onDidChangeCustomAgentsEmitter.fire();
    }

    /**
     * Adds a template to the customizations map, handling conflicts based on priority
     * @param activeCustomizationsCopy The map to add the customization to
     * @param id The fragment ID
     * @param template The template content
     * @param sourceUri The URI of the source file (used to distinguish updates from conflicts)
     * @param allCustomizationsCopy The map to track all loaded customizations
     * @param priority The customization priority
     * @param origin The source type of the customization
     * @param metadata Optional command metadata
     */
    protected addTemplate(
        activeCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        id: string,
        template: string,
        sourceUri: string,
        allCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        priority: number,
        origin: CustomizationSource,
        metadata?: CommandPromptFragmentMetadata
    ): void {
        // Generate a unique customization ID based on source URI and priority
        const customizationId = this.generateCustomizationId(id, sourceUri);

        // Create customization object with metadata
        const customization: PromptFragmentCustomization = {
            id,
            template,
            sourceUri,
            sourceUris: [sourceUri],
            priority,
            customizationId,
            origin,
            ...(metadata && {
                name: metadata.name,
                description: metadata.description,
                isCommand: metadata.isCommand,
                commandName: metadata.commandName,
                commandDescription: metadata.commandDescription,
                commandArgumentHint: metadata.commandArgumentHint,
                commandAgents: metadata.commandAgents,
            })
        };

        // Always add to allCustomizationsCopy to keep track of all customizations including overridden ones
        if (sourceUri) {
            allCustomizationsCopy.set(sourceUri, customization);
        }

        const existingEntry = activeCustomizationsCopy.get(id);

        if (existingEntry) {
            // If the existing entry was merged from multiple sources and we're
            // operating on the live maps (incremental watcher update), a single
            // file change can't reconstruct the merge correctly. Schedule a
            // full rebuild instead. During update() the maps are fresh locals,
            // so this check won't fire.
            if (existingEntry.sourceUris.length > 1 && activeCustomizationsCopy === this.activeCustomizations) {
                this.update();
                return;
            }

            // If this is an update to the same file (same source URI)
            if (sourceUri && existingEntry.sourceUri === sourceUri) {
                // Update the content while keeping the same priority and source
                activeCustomizationsCopy.set(id, customization);
                return;
            }

            // If the new customization has higher priority, replace the existing one
            if (priority > existingEntry.priority) {
                activeCustomizationsCopy.set(id, customization);
                return;
            } else if (priority === existingEntry.priority) {
                // Same priority from different sources: concatenate with provenance labels.
                // Build a new object so we don't mutate the entry shared with allCustomizationsCopy.
                const existingLabel = this.provenanceLabel(existingEntry.sourceUri);
                const newLabel = this.provenanceLabel(sourceUri);
                const mergedTemplate = `### ${existingLabel}\n\n${existingEntry.template}\n\n### ${newLabel}\n\n${template}`;
                const mergedEntry: PromptFragmentCustomization = {
                    ...existingEntry,
                    template: mergedTemplate,
                    sourceUris: [...existingEntry.sourceUris, sourceUri],
                };
                activeCustomizationsCopy.set(id, mergedEntry);
            }
            return;
        }

        // No conflict at all, add the customization
        activeCustomizationsCopy.set(id, customization);
    }

    /**
     * Generates a unique customization ID based on the fragment ID, source URI, and priority
     * @param id The fragment ID
     * @param sourceUri The source URI of the template
     * @returns A unique customization ID
     */
    protected generateCustomizationId(id: string, sourceUri: string): string {
        // Create a customization ID that contains information about the source and priority
        // This ensures uniqueness across different customization sources
        const sourceHash = this.hashString(sourceUri);
        return `${id}_${sourceHash}`;
    }

    /**
     * Extracts a human-readable provenance label from a source URI.
     * Returns the name of the workspace root that contains the file,
     * falling back to the file's own base name if it is not inside any root.
     */
    protected provenanceLabel(uri: string): string {
        try {
            const parsed = new URI(uri);
            const rootUri = this.workspaceService.getWorkspaceRootUri(parsed);
            if (rootUri) {
                return rootUri.path.base;
            }
            return parsed.path.dir.base || parsed.path.base || uri;
        } catch {
            return uri;
        }
    }

    /**
     * Simple hash function to generate a short identifier from a string
     * @param str The string to hash
     * @returns A string hash
     */
    protected hashString(str: string): string {
        let hash = 0;
        for (let i = 0; i < str.length; i++) {
            const char = str.charCodeAt(i);
            hash = ((hash << 5) - hash) + char;
            hash = hash & hash; // Convert to 32bit integer
        }
        return Math.abs(hash).toString(36).substring(0, 8);
    }

    /**
     * Parses a template file that may contain YAML front matter
     * @param fileContent The raw file content
     * @returns Parsed metadata and template content
     */
    protected parseTemplateWithMetadata(fileContent: string): ParsedTemplate {
        return parseTemplateWithMetadata(fileContent);
    }

    /**
     * Removes a customization from customizations maps based on the source URI.
     * Also checks for any lower-priority customizations with the same ID that might need to be loaded.
     * @param sourceUri The URI of the source file being removed
     * @param allCustomizationsCopy The map of all loaded customizations
     * @param activeCustomizationsCopy The map of active customizations
     * @param trackedTemplateURIsCopy Optional set of tracked URIs to update
     * @returns The fragment ID that was removed, or undefined if no customization was found
     */
    protected removeCustomizationFromMaps(
        sourceUri: string,
        allCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        activeCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        trackedTemplateURIsCopy: Set<string>
    ): string | undefined {
        // Get the customization entry from allCustomizationsCopy
        const removedCustomization = allCustomizationsCopy.get(sourceUri);
        if (!removedCustomization) {
            return undefined;
        }
        const fragmentId = removedCustomization.id;
        allCustomizationsCopy.delete(sourceUri);
        trackedTemplateURIsCopy.delete(sourceUri);

        // If the customization is in the active customizations map, we check if there is another customization previously conflicting with it
        const activeCustomization = activeCustomizationsCopy.get(fragmentId);
        if (activeCustomization && activeCustomization.sourceUri === sourceUri) {
            activeCustomizationsCopy.delete(fragmentId);
            // Find any lower-priority customizations with the same ID that were previously ignored
            const lowerPriorityCustomizations = Array.from(allCustomizationsCopy.values())
                .filter(t => t.id === fragmentId)
                .sort((a, b) => b.priority - a.priority); // Sort by priority (highest first)

            // If there are any lower-priority customizations, add the highest priority one
            if (lowerPriorityCustomizations.length > 0) {
                const highestRemainingCustomization = lowerPriorityCustomizations[0];
                activeCustomizationsCopy.set(fragmentId, highestRemainingCustomization);
            }

        }

        return fragmentId;
    }

    /**
     * Process the template files specified by path, watching for changes
     * and loading their content into the customizations map
     * @param activeCustomizationsCopy Map to store active customizations
     * @param trackedTemplateURIsCopy Set to track URIs being monitored
     * @param allCustomizationsCopy Map to store all loaded customizations
     * @param watchedFilesCopy Map to store file watch information
     */
    protected async processTemplateFiles(
        activeCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        trackedTemplateURIsCopy: Set<string>,
        allCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        watchedFilesCopy: Map<string, WatchedFileInfo>
    ): Promise<void> {
        const priority = 3; // Highest priority for specific files

        const parsedPromptFragments = new Set<string>();

        for (const filePath of this.workspaceTemplateFiles) {
            const fileURI = URI.fromFilePath(filePath);
            const fragmentId = this.getFragmentIdFromFilePath(filePath);
            const uriString = fileURI.toString();
            const customizationId = this.generateCustomizationId(fragmentId, uriString);

            watchedFilesCopy.set(uriString, { uri: fileURI, fragmentId, customizationId });
            this.toDispose.push(this.fileService.watch(fileURI, { recursive: false, excludes: [] }));

            if (await this.fileService.exists(fileURI)) {
                trackedTemplateURIsCopy.add(uriString);
                const fileContent = await this.fileService.read(fileURI);
                const parsed = this.parseTemplateWithMetadata(fileContent.value);
                this.addTemplate(activeCustomizationsCopy, fragmentId, parsed.template, uriString, allCustomizationsCopy, priority, CustomizationSource.FILE, parsed.metadata);
                parsedPromptFragments.add(fragmentId);
            }
        }

        this.onDidChangePromptFragmentCustomizationEmitter.fire(Array.from(parsedPromptFragments));

        this.toDispose.push(this.fileService.onDidFilesChange(async (event: FileChangesEvent) => {
            // Only watch for changes that are in the watchedFiles map
            if (!event.changes.some(change => this.watchedFiles.get(change.resource.toString()))) {
                return;
            }
            // Track changes for batched notification
            const changedFragmentIds = new Set<string>();

            // Handle deleted files
            for (const deletedFile of event.getDeleted()) {
                const fileUriString = deletedFile.resource.toString();
                const fileInfo = this.watchedFiles.get(fileUriString);

                if (fileInfo) {
                    const removedFragmentId = this.removeCustomizationFromMaps(fileUriString, allCustomizationsCopy, activeCustomizationsCopy, trackedTemplateURIsCopy);
                    if (removedFragmentId) {
                        changedFragmentIds.add(removedFragmentId);
                    }
                }
            }

            // Handle updated files
            for (const updatedFile of event.getUpdated()) {
                const fileUriString = updatedFile.resource.toString();
                const fileInfo = this.watchedFiles.get(fileUriString);

                if (fileInfo) {
                    const fileContent = await this.fileService.read(fileInfo.uri);
                    const parsed = this.parseTemplateWithMetadata(fileContent.value);
                    this.addTemplate(
                        this.activeCustomizations,
                        fileInfo.fragmentId,
                        parsed.template,
                        fileUriString,
                        this.allCustomizations,
                        priority,
                        CustomizationSource.FILE,
                        parsed.metadata
                    );
                    changedFragmentIds.add(fileInfo.fragmentId);
                }
            }

            // Handle newly created files
            for (const addedFile of event.getAdded()) {
                const fileUriString = addedFile.resource.toString();
                const fileInfo = this.watchedFiles.get(fileUriString);

                if (fileInfo) {
                    const fileContent = await this.fileService.read(fileInfo.uri);
                    const parsed = this.parseTemplateWithMetadata(fileContent.value);
                    this.addTemplate(
                        this.activeCustomizations,
                        fileInfo.fragmentId,
                        parsed.template,
                        fileUriString,
                        this.allCustomizations,
                        priority,
                        CustomizationSource.FILE,
                        parsed.metadata
                    );
                    this.trackedTemplateURIs.add(fileUriString);
                    changedFragmentIds.add(fileInfo.fragmentId);
                }
            }

            const changedFragmentIdsArray = Array.from(changedFragmentIds);
            if (changedFragmentIdsArray.length > 0) {
                this.onDidChangePromptFragmentCustomizationEmitter.fire(changedFragmentIdsArray);
            };
        }));
    }

    /**
     * Extract a fragment ID from a file path
     * @param filePath The path to the template file
     * @returns A fragment ID derived from the file name
     */
    protected getFragmentIdFromFilePath(filePath: string): string {
        const uri = URI.fromFilePath(filePath);
        return this.removePromptTemplateSuffix(uri.path.name);
    }

    /**
     * Processes a directory for template files, adding them to the customizations map
     * and setting up file watching
     * @param activeCustomizationsCopy Map to store active customizations
     * @param trackedTemplateURIsCopy Set to track URIs being monitored
     * @param allCustomizationsCopy Map to store all loaded customizations
     * @param dirURI URI of the directory to process
     * @param priority Priority level for customizations in this directory
     * @param customizationSource Source type of the customization
     */
    protected async processTemplateDirectory(
        activeCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        trackedTemplateURIsCopy: Set<string>,
        allCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        dirURI: URI,
        priority: number,
        customizationSource: CustomizationSource
    ): Promise<void> {
        const dirExists = await this.fileService.exists(dirURI);

        // Process existing files if directory exists
        if (dirExists) {
            await this.processExistingTemplateDirectory(
                activeCustomizationsCopy,
                trackedTemplateURIsCopy,
                allCustomizationsCopy,
                dirURI,
                priority,
                customizationSource
            );
            await this.processCustomAgentFolders(
                activeCustomizationsCopy,
                trackedTemplateURIsCopy,
                allCustomizationsCopy,
                dirURI,
                priority,
                customizationSource
            );
        }

        // Set up file watching for the directory (works for both existing and non-existing directories)
        this.setupDirectoryWatcher(dirURI, priority, customizationSource);
    }

    /**
     * Processes a built-in custom-agent scope (`.agents`/`.prompts`): registers the prompt fragments
     * inside its `agents/<id>/` folders and watches the scope for changes. Unlike
     * {@link processTemplateDirectory} it does not scan loose `*.prompttemplate` files in the scope
     * root, so `.agents` does not become a general prompt-template directory.
     * @param dirURI URI of the agent scope directory
     * @param priority Priority level for customizations in this scope
     * @param customizationSource Source type of the customization
     */
    protected async processCustomAgentScope(
        activeCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        trackedTemplateURIsCopy: Set<string>,
        allCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        dirURI: URI,
        priority: number,
        customizationSource: CustomizationSource
    ): Promise<void> {
        await this.processCustomAgentFolders(
            activeCustomizationsCopy,
            trackedTemplateURIsCopy,
            allCustomizationsCopy,
            dirURI,
            priority,
            customizationSource
        );
        // Watch for changes (works for both existing and non-existing directories), restricted to
        // agent folders so newly created/edited agents under `.agents` are picked up live.
        this.setupDirectoryWatcher(dirURI, priority, customizationSource, true);
    }

    /**
     * Scan `<dirURI>/agents/<id>/*.prompttemplate` files and register each as a customized
     * prompt fragment so they appear in the Prompt Fragments configuration view and so
     * `editPromptFragmentCustomization` / `removePromptFragmentCustomization` can find their
     * source URIs.
     *
     * Prompt overrides (`prompt.prompttemplate` and `<agent-name>_prompt.prompttemplate`, with the
     * name read from the sibling `agent.md`) map to the agent's prompt id `<id>_prompt`.
     * Any other `.prompttemplate` file uses its filename stem as the fragment id (matching
     * how variants are registered via {@link readCustomAgentPromptVariants}).
     */
    protected async processCustomAgentFolders(
        activeCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        trackedTemplateURIsCopy: Set<string>,
        allCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        scopeDir: URI,
        priority: number,
        customizationSource: CustomizationSource
    ): Promise<void> {
        const agentsDirURI = scopeDir.resolve(CUSTOM_AGENTS_DIRECTORY);
        let agentsStat;
        try {
            agentsStat = await this.fileService.resolve(agentsDirURI);
        } catch {
            return;
        }
        if (!agentsStat.isDirectory || !agentsStat.children?.length) {
            return;
        }
        for (const agentChild of agentsStat.children) {
            if (!agentChild.isDirectory) {
                continue;
            }
            const agentName = (await this.readCustomAgentFrontmatter(agentChild.resource))?.name;
            const folderStat = await this.fileService.resolve(agentChild.resource).catch(() => undefined);
            if (!folderStat?.children?.length) {
                continue;
            }
            for (const file of folderStat.children) {
                if (!file.isFile || !this.isPromptTemplateExtension(file.resource.path.ext)) {
                    continue;
                }
                const fragmentId = this.getCustomAgentFolderFragmentId(agentChild.resource, file.resource, agentName);
                if (!fragmentId) {
                    continue;
                }
                await this.addCustomAgentFolderTemplate(
                    activeCustomizationsCopy, trackedTemplateURIsCopy, allCustomizationsCopy, file.resource, fragmentId, priority, customizationSource
                );
            }
        }
    }

    /**
     * Reads a `.prompttemplate` file of an agent folder and registers it under the given fragment id.
     */
    protected async addCustomAgentFolderTemplate(
        activeCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        trackedTemplateURIsCopy: Set<string>,
        allCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        fileURI: URI,
        fragmentId: string,
        priority: number,
        customizationSource: CustomizationSource
    ): Promise<void> {
        trackedTemplateURIsCopy.add(fileURI.toString());
        try {
            const fileContent = await this.fileService.read(fileURI);
            const parsed = this.parseTemplateWithMetadata(fileContent.value);
            this.addTemplate(
                activeCustomizationsCopy,
                fragmentId,
                parsed.template,
                fileURI.toString(),
                allCustomizationsCopy,
                priority,
                customizationSource,
                parsed.metadata
            );
        } catch (e) {
            this.logger.debug(`Failed to load custom-agent customization ${fileURI.toString()}: ${e?.message ?? e}`);
        }
    }

    /**
     * Re-registers the `.prompttemplate` files of an agent folder whose fragment id depends on the
     * agent file, e.g. after the agent was renamed: `<old name>_prompt.prompttemplate` stops being the
     * prompt override and becomes a variant, and `prompt.prompttemplate` only applies while the agent
     * file is valid.
     * @returns The ids of the fragments whose customization changed
     */
    protected async reloadCustomAgentFolder(
        agentFolderURI: URI,
        priority: number,
        customizationSource: CustomizationSource
    ): Promise<string[]> {
        const agentName = (await this.readCustomAgentFrontmatter(agentFolderURI))?.name;
        const folderStat = await this.fileService.resolve(agentFolderURI).catch(() => undefined);
        const existingTemplates = new Set<string>();
        const templateURIs = new Map<string, URI>();
        for (const file of folderStat?.children ?? []) {
            if (file.isFile && this.isPromptTemplateExtension(file.resource.path.ext)) {
                existingTemplates.add(file.resource.toString());
                templateURIs.set(file.resource.toString(), file.resource);
            }
        }
        // Also visit tracked templates that no longer exist, so that they are unregistered
        for (const uriString of this.trackedTemplateURIs) {
            const fileURI = new URI(uriString);
            if (fileURI.parent.isEqual(agentFolderURI)) {
                templateURIs.set(uriString, fileURI);
            }
        }
        const changedFragmentIds = new Set<string>();
        for (const [uriString, fileURI] of templateURIs) {
            const previousFragmentId = this.allCustomizations.get(uriString)?.id;
            const fragmentId = existingTemplates.has(uriString)
                ? this.getCustomAgentFolderFragmentId(agentFolderURI, fileURI, agentName)
                : undefined;
            if (fragmentId === previousFragmentId) {
                continue;
            }
            if (previousFragmentId) {
                this.removeCustomizationFromMaps(uriString, this.allCustomizations, this.activeCustomizations, this.trackedTemplateURIs);
                changedFragmentIds.add(previousFragmentId);
            }
            if (fragmentId) {
                await this.addCustomAgentFolderTemplate(
                    this.activeCustomizations, this.trackedTemplateURIs, this.allCustomizations, fileURI, fragmentId, priority, customizationSource
                );
                changedFragmentIds.add(fragmentId);
            }
        }
        return Array.from(changedFragmentIds);
    }

    /**
     * Return the parent URI when `resource` lives in `<scopeDirURI>/agents/<id>/`; otherwise
     * undefined. Used to decide whether a newly-added file should be processed as a
     * custom-agent prompt customization.
     */
    protected matchesCustomAgentFolder(resource: URI, scopeDirURI: URI): URI | undefined {
        const parent = resource.parent;
        const grandParent = parent.parent;
        if (!grandParent) {
            return undefined;
        }
        if (grandParent.path.base !== CUSTOM_AGENTS_DIRECTORY) {
            return undefined;
        }
        if (!grandParent.parent.isEqual(scopeDirURI)) {
            return undefined;
        }
        return parent;
    }

    /**
     * Returns the prompt id of the custom agent with the given id, i.e. the id of its default prompt
     * and of its prompt variant set. It is derived from the id (the agent folder name) rather than the
     * name, so that renaming an agent keeps its prompt variants and the selected variant.
     */
    protected getCustomAgentPromptId(agentId: string): string {
        return `${agentId}_prompt`;
    }

    /**
     * Returns the fragment id under which a `.prompttemplate` file in an agent folder is registered:
     * the agent's prompt id for a prompt override, otherwise the filename stem. Returns undefined for
     * `prompt.prompttemplate` when the agent file is missing or invalid.
     * @param agentName The `name` from the agent file, used to recognize `<agentName>_prompt.prompttemplate`
     */
    protected getCustomAgentFolderFragmentId(agentFolderURI: URI, fileURI: URI, agentName: string | undefined): string | undefined {
        const stem = this.removePromptTemplateSuffix(fileURI.path.name);
        if (!this.isCustomAgentPromptOverrideStem(stem, agentName)) {
            return stem;
        }
        return agentName === undefined ? undefined : this.getCustomAgentPromptId(agentFolderURI.path.base);
    }

    /**
     * Processes an existing directory for template files
     * @param activeCustomizationsCopy Map to store active customizations
     * @param trackedTemplateURIsCopy Set to track URIs being monitored
     * @param allCustomizationsCopy Map to store all loaded customizations
     * @param dirURI URI of the directory to process
     * @param priority Priority level for customizations in this directory
     * @param customizationSource Source type of the customization
     */
    protected async processExistingTemplateDirectory(
        activeCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        trackedTemplateURIsCopy: Set<string>,
        allCustomizationsCopy: Map<string, PromptFragmentCustomization>,
        dirURI: URI,
        priority: number,
        customizationSource: CustomizationSource
    ): Promise<void> {
        const stat = await this.fileService.resolve(dirURI);
        if (stat.children === undefined) {
            return;
        }

        const parsedPromptFragments = new Set<string>();
        for (const file of stat.children) {
            if (!file.isFile) {
                continue;
            }
            const fileURI = file.resource;
            if (this.isPromptTemplateExtension(fileURI.path.ext)) {
                trackedTemplateURIsCopy.add(fileURI.toString());
                const fileContent = await this.fileService.read(fileURI);
                const parsed = this.parseTemplateWithMetadata(fileContent.value);
                const fragmentId = this.removePromptTemplateSuffix(file.name);
                this.addTemplate(activeCustomizationsCopy, fragmentId, parsed.template, fileURI.toString(), allCustomizationsCopy, priority, customizationSource, parsed.metadata);
                parsedPromptFragments.add(fragmentId);
            }
        }
        this.onDidChangePromptFragmentCustomizationEmitter.fire(Array.from(parsedPromptFragments));
        this.onDidChangeCustomAgentsEmitter.fire();
    }

    /**
     * Whether a changed resource path affects custom agents, i.e. it is (or is inside) an `agents/`
     * directory, or a legacy `customAgents.yml` (so that adding one is reported). Matches the `agents`
     * directory itself (e.g. when the whole folder is deleted), not only files within it, so
     * removing `agents/` triggers a reload.
     * @param path The string form of the changed resource URI
     */
    protected isCustomAgentChange(path: string): boolean {
        return path.endsWith(`/${LEGACY_CUSTOM_AGENTS_FILE_NAME}`)
            || path.includes(`/${CUSTOM_AGENTS_DIRECTORY}/`)
            || path.endsWith(`/${CUSTOM_AGENTS_DIRECTORY}`);
    }

    /**
     * Sets up file watching for a template directory (works for both existing and non-existing directories)
     * @param dirURI URI of the directory to watch
     * @param priority Priority level for customizations in this directory
     * @param customizationSource Source type of the customization
     * @param agentsOnly When true, only `agents/<id>/` prompt files are registered on add; loose
     * `*.prompttemplate` files in the scope root are ignored. Used for built-in agent scopes
     * (`.agents`) that must not become general prompt-template directories.
     */
    protected setupDirectoryWatcher(
        dirURI: URI,
        priority: number,
        customizationSource: CustomizationSource,
        agentsOnly = false
    ): void {
        this.toDispose.push(this.fileService.watch(dirURI, { recursive: true, excludes: [] }));
        this.toDispose.push(this.fileService.onDidFilesChange(event =>
            this.handleTemplateDirectoryChanges(event, dirURI, priority, customizationSource, agentsOnly)
        ));
    }

    /**
     * Applies the file changes in a watched template directory or custom-agent scope to the customizations.
     * @param dirURI URI of the watched directory
     * @param priority Priority level for customizations in this directory
     * @param customizationSource Source type of the customization
     * @param agentsOnly When true, only `agents/<id>/` prompt files are registered on add
     */
    protected async handleTemplateDirectoryChanges(
        event: FileChangesEvent,
        dirURI: URI,
        priority: number,
        customizationSource: CustomizationSource,
        agentsOnly = false
    ): Promise<void> {
        // Filter for changes within the watched directory
        if (!event.changes.some(change => change.resource.toString().startsWith(dirURI.toString()))) {
            return;
        }

        // Handle directory creation or deletion (when watching a previously non-existent directory)
        if (event.getAdded().some(addedFile => addedFile.resource.toString() === dirURI.toString()) ||
            event.getDeleted().some(deletedFile => deletedFile.resource.toString() === dirURI.toString())) {
            // Directory was created or deleted, restart the update process to handle the change
            await this.update();
            return;
        }

        if (event.changes.some(change => this.isCustomAgentChange(change.resource.toString()))) {
            this.onDidChangeCustomAgentsEmitter.fire();
        }

        // Track changes for batched notification
        const changedFragmentIds = new Set<string>();

        // Handle deleted templates
        for (const deletedFile of event.getDeleted()) {
            const uriString = deletedFile.resource.toString();
            if (this.trackedTemplateURIs.has(uriString)) {
                const removedFragmentId = this.removeCustomizationFromMaps(
                    uriString,
                    this.allCustomizations,
                    this.activeCustomizations,
                    this.trackedTemplateURIs
                );
                if (removedFragmentId) {
                    changedFragmentIds.add(removedFragmentId);
                }
            }
        }

        // Handle updated templates
        for (const updatedFile of event.getUpdated()) {
            const uriString = updatedFile.resource.toString();
            if (this.trackedTemplateURIs.has(uriString)) {
                const fileContent = await this.fileService.read(updatedFile.resource);
                const parsed = this.parseTemplateWithMetadata(fileContent.value);
                // Prefer the already-tracked fragment id over the filename stem so that
                // a prompt override in `<scope>/agents/<id>/` keeps mapping to `<id>_prompt`
                // instead of becoming a fragment named after the file.
                const fragmentId = this.allCustomizations.get(uriString)?.id
                    ?? this.removePromptTemplateSuffix(updatedFile.resource.path.name);
                this.addTemplate(
                    this.activeCustomizations,
                    fragmentId,
                    parsed.template,
                    uriString,
                    this.allCustomizations,
                    priority,
                    customizationSource,
                    parsed.metadata
                );
                changedFragmentIds.add(fragmentId);
            }
        }

        // Handle new templates
        for (const addedFile of event.getAdded()) {
            if (!this.isPromptTemplateExtension(addedFile.resource.path.ext)) {
                continue;
            }
            const isScopeRoot = !agentsOnly && addedFile.resource.parent.toString() === dirURI.toString();
            const agentFolderURI = this.matchesCustomAgentFolder(addedFile.resource, dirURI);
            if (!isScopeRoot && !agentFolderURI) {
                continue;
            }
            const uriString = addedFile.resource.toString();
            this.trackedTemplateURIs.add(uriString);
            const fileContent = await this.fileService.read(addedFile.resource);
            const parsed = this.parseTemplateWithMetadata(fileContent.value);
            let fragmentId: string | undefined;
            if (agentFolderURI) {
                const agentName = (await this.readCustomAgentFrontmatter(agentFolderURI))?.name;
                fragmentId = this.getCustomAgentFolderFragmentId(agentFolderURI, addedFile.resource, agentName);
            } else {
                fragmentId = this.removePromptTemplateSuffix(addedFile.resource.path.name);
            }
            if (!fragmentId) {
                continue;
            }
            this.addTemplate(
                this.activeCustomizations,
                fragmentId,
                parsed.template,
                uriString,
                this.allCustomizations,
                priority,
                customizationSource,
                parsed.metadata
            );
            changedFragmentIds.add(fragmentId);
        }

        // A changed agent file can change which of its folder's templates is the prompt override
        for (const change of event.changes) {
            const agentFolderURI = change.resource.path.base === CUSTOM_AGENT_FILE_NAME
                ? this.matchesCustomAgentFolder(change.resource, dirURI)
                : undefined;
            if (agentFolderURI) {
                for (const fragmentId of await this.reloadCustomAgentFolder(agentFolderURI, priority, customizationSource)) {
                    changedFragmentIds.add(fragmentId);
                }
            }
        }

        const changedFragmentIdsArray = Array.from(changedFragmentIds);
        if (changedFragmentIdsArray.length > 0) {
            this.onDidChangePromptFragmentCustomizationEmitter.fire(changedFragmentIdsArray);
        }
    }

    /**
     * Checks if the given file extension is registered as a prompt template extension
     * @param extension The file extension including the leading dot (e.g., '.prompttemplate')
     * @returns True if the extension is registered as a prompt template extension
     */
    protected isPromptTemplateExtension(extension: string): boolean {
        return this.templateExtensions.has(extension);
    }

    /**
     * Gets the list of additional template directories that are being watched.
     * @returns Array of directory paths
     */
    getAdditionalTemplateDirectories(): string[] {
        return Array.from(this.additionalTemplateDirs);
    }

    /**
     * Gets the list of file extensions that are considered prompt templates.
     * @returns Array of file extensions including the leading dot (e.g., '.prompttemplate')
     */
    getTemplateFileExtensions(): string[] {
        return Array.from(this.templateExtensions);
    }

    /**
     * Gets the list of specific template files that are being watched.
     * @returns Array of file paths
     */
    getTemplateFiles(): string[] {
        return Array.from(this.workspaceTemplateFiles);
    }

    /**
     * Updates multiple configuration properties at once, triggering only a single update process.
     * @param properties An object containing the properties to update
     * @returns Promise that resolves when the update is complete
     */
    async updateConfiguration(properties: PromptFragmentCustomizationProperties): Promise<void> {
        if (properties.directoryPaths !== undefined) {
            this.additionalTemplateDirs.clear();
            for (const path of properties.directoryPaths) {
                this.additionalTemplateDirs.add(path);
            }
        }

        if (properties.agentDirectoryPaths !== undefined) {
            this.customAgentDirs.clear();
            for (const path of properties.agentDirectoryPaths) {
                this.customAgentDirs.add(path);
            }
        }

        if (properties.extensions !== undefined) {
            this.templateExtensions.clear();
            for (const ext of properties.extensions) {
                this.templateExtensions.add(ext);
            }
            // Always include the default PROMPT_TEMPLATE_EXTENSION
            this.templateExtensions.add(PROMPT_TEMPLATE_EXTENSION);
        }

        if (properties.filePaths !== undefined) {
            this.workspaceTemplateFiles.clear();
            for (const path of properties.filePaths) {
                this.workspaceTemplateFiles.add(path);
            }
        }

        // Only run the update process once, no matter how many properties were changed
        await this.update();
    }

    /**
     * Gets the URI of the templates directory
     * @returns URI of the templates directory
     */
    protected async getTemplatesDirectoryURI(): Promise<URI> {
        const templatesFolder = this.preferences[PREFERENCE_NAME_PROMPT_TEMPLATES];
        if (templatesFolder && templatesFolder.trim().length > 0) {
            return URI.fromFilePath(templatesFolder);
        }
        const theiaConfigDir = await this.envVariablesServer.getConfigDirUri();
        return new URI(theiaConfigDir).resolve('prompt-templates');
    }

    /**
     * The additional (workspace) template directories as URIs, excluding any that resolves to the
     * same location as `excluding` (typically the global templates directory). A user can point
     * both the `promptTemplates` preference and a workspace template directory at the same path;
     * processing that scope twice would hide priority-1 customizations behind priority-2 copies
     * (see {@link update}) or list the same scope twice in the agent-location picker.
     */
    protected getDedupedAdditionalScopes(excluding: URI): URI[] {
        const result: URI[] = [];
        for (const dirPath of this.additionalTemplateDirs) {
            const dirURI = URI.fromFilePath(dirPath);
            if (!dirURI.isEqual(excluding)) {
                result.push(dirURI);
            }
        }
        return result;
    }

    /**
     * The deduplicated parent directories scanned for custom agents, in precedence order:
     * the built-in {@link customAgentDirs} (`.agents` then `.prompts`) first, so `.agents` is both
     * the discovery winner and the default creation target; then any configured
     * {@link additionalTemplateDirs} that may also hold agents; then the global templates directory.
     * Independent of the prompt-templates preference, mirroring how skills resolve their folders.
     */
    protected async getCustomAgentScopes(): Promise<URI[]> {
        const seen = new Set<string>();
        const scopes: URI[] = [];
        const add = (uri: URI): void => {
            const key = uri.toString();
            if (!seen.has(key)) {
                seen.add(key);
                scopes.push(uri);
            }
        };
        for (const dirPath of this.customAgentDirs) {
            add(URI.fromFilePath(dirPath));
        }
        for (const dirPath of this.additionalTemplateDirs) {
            add(URI.fromFilePath(dirPath));
        }
        add(await this.getTemplatesDirectoryURI());
        return scopes;
    }

    /**
     * Gets the URI for a specific template file
     * @param fragmentId The fragment ID
     * @returns URI for the template file
     */
    protected async getTemplateURI(fragmentId: string): Promise<URI> {
        return (await this.getTemplatesDirectoryURI()).resolve(`${fragmentId}${PROMPT_TEMPLATE_EXTENSION}`);
    }

    /**
     * Removes the prompt template extension from a filename
     * @param filename The filename with extension
     * @returns The filename without the extension
     */
    protected removePromptTemplateSuffix(filename: string): string {
        for (const ext of this.templateExtensions) {
            if (filename.endsWith(ext)) {
                return filename.slice(0, -ext.length);
            }
        }
        return filename;
    }

    // PromptFragmentCustomizationService interface implementation

    isPromptFragmentCustomized(id: string): boolean {
        return this.activeCustomizations.has(id);
    }

    getPromptFragmentCustomizationSources(id: string): PromptFragmentCustomizationSource[] {
        const activeSources = this.activeCustomizations.get(id)?.sourceUris ?? [];
        return Array.from(this.allCustomizations.values())
            .filter(entry => entry.id === id)
            .map(entry => ({
                uri: new URI(entry.sourceUri),
                template: entry.template,
                active: activeSources.includes(entry.sourceUri)
            }));
    }

    getActivePromptFragmentCustomization(id: string): CustomizedPromptFragment | undefined {
        const entry = this.activeCustomizations.get(id);
        if (!entry) {
            return undefined;
        }

        return {
            id: entry.id,
            template: entry.template,
            customizationId: entry.customizationId,
            priority: entry.priority,
            // Pass through fragment metadata
            name: entry.name,
            description: entry.description,
            isCommand: entry.isCommand,
            commandName: entry.commandName,
            commandDescription: entry.commandDescription,
            commandArgumentHint: entry.commandArgumentHint,
            commandAgents: entry.commandAgents,
        };
    }

    getAllCustomizations(id: string): CustomizedPromptFragment[] {
        const fragments: CustomizedPromptFragment[] = [];

        // Collect all customizations with matching ID
        this.allCustomizations.forEach(value => {
            if (value.id === id) {
                fragments.push({
                    id: value.id,
                    template: value.template,
                    customizationId: value.customizationId,
                    priority: value.priority,
                    // Pass through fragment metadata
                    name: value.name,
                    description: value.description,
                    isCommand: value.isCommand,
                    commandName: value.commandName,
                    commandDescription: value.commandDescription,
                    commandArgumentHint: value.commandArgumentHint,
                    commandAgents: value.commandAgents,
                });
            }
        });

        // Sort by priority (highest first)
        return fragments.sort((a, b) => b.priority - a.priority);
    }

    getCustomizedPromptFragmentIds(): string[] {
        return Array.from(this.activeCustomizations.keys());
    }

    async createPromptFragmentCustomization(id: string, defaultContent?: string): Promise<void> {
        await this.editTemplate(id, defaultContent);
    }

    async createBuiltInPromptFragmentCustomization(id: string, defaultContent?: string): Promise<void> {
        await this.createPromptFragmentCustomization(id, defaultContent);
    }

    async editPromptFragmentCustomization(id: string, customizationId: string): Promise<void> {
        // Find the customization with the given customization ID
        const customization = Array.from(this.allCustomizations.values()).find(t =>
            t.id === id && t.customizationId === customizationId
        );

        if (customization) {
            const uri = new URI(customization.sourceUri);
            const openHandler = await this.openerService.getOpener(uri);
            openHandler.open(uri);
        } else {
            // Fall back to editing by fragment ID if customization ID not found
            await this.editTemplate(id);
        }
    }

    /**
     * Edits a template by opening it in the editor, creating it if it doesn't exist
     * @param id The fragment ID
     * @param defaultContent Optional default content for new templates
     */
    protected async editTemplate(id: string, defaultContent?: string): Promise<void> {
        if (await this.openCustomAgentPrompt(id)) {
            return;
        }
        const editorUri = await this.getTemplateURI(id);
        if (await this.fileService.exists(editorUri)) {
            const openHandler = await this.openerService.getOpener(editorUri);
            openHandler.open(editorUri);
        } else {
            await this.openInMemoryTemplate(editorUri, defaultContent ?? '');
        }
    }

    /**
     * Opens an in-memory resource with the given content, without creating a file on disk.
     * The file is only created when the user saves in the editor.
     */
    protected async openInMemoryTemplate(templateUri: URI, defaultContent: string): Promise<void> {
        try {
            this.inMemoryResources.resolve(templateUri);
        } catch {
            const resource = this.inMemoryResources.add(templateUri, {
                contents: defaultContent,
                initiallyDirty: false,
                onSave: async (contents: string) => {
                    const dirUri = templateUri.parent;
                    if (!(await this.fileService.exists(dirUri))) {
                        await this.fileService.createFolder(dirUri);
                    }
                    await this.fileService.createFile(templateUri, BinaryBuffer.fromString(contents), { overwrite: true });
                    resource.dispose();
                }
            });
        }

        const openHandler = await this.openerService.getOpener(templateUri);
        openHandler.open(templateUri);
    }

    async removePromptFragmentCustomization(id: string, customizationId: string): Promise<void> {
        // Find the customization with the given customization ID
        const customization = Array.from(this.allCustomizations.values()).find(t =>
            t.id === id && t.customizationId === customizationId
        );

        if (customization) {
            const sourceUri = customization.sourceUri;

            // Delete the file if it exists
            const uri = new URI(sourceUri);
            if (await this.fileService.exists(uri)) {
                await this.fileService.delete(uri);
            }
        }
    }

    async removeAllPromptFragmentCustomizations(id: string): Promise<void> {
        // Get all customizations for this fragment ID
        const customizations = this.getAllCustomizations(id);

        if (customizations.length === 0) {
            return; // Nothing to reset
        }

        // Find and delete all customization files
        for (const customization of customizations) {
            const fragment = Array.from(this.allCustomizations.values()).find(t =>
                t.id === id && t.customizationId === customization.customizationId
            );

            if (fragment) {
                const sourceUri = fragment.sourceUri;
                // Delete the file if it exists
                const uri = new URI(sourceUri);
                if (await this.fileService.exists(uri)) {
                    await this.fileService.delete(uri);
                }
            }
        }
    }

    async resetToCustomization(id: string, customizationId: string): Promise<void> {
        const customization = Array.from(this.allCustomizations.values()).find(t =>
            t.id === id && t.customizationId === customizationId
        );

        if (customization) {
            // Get all customizations for this fragment ID
            const customizations = this.getAllCustomizations(id);

            if (customizations.length === 0) {
                return; // Nothing to reset
            }

            // Find the target customization
            const targetCustomization = customizations.find(c => c.customizationId === customizationId);
            if (!targetCustomization) {
                return; // Target customization not found
            }

            // Find and delete all higher-priority customization files
            for (const cust of customizations) {
                if (cust.priority > targetCustomization.priority) {
                    const fragmentToDelete = Array.from(this.allCustomizations.values()).find(t =>
                        t.id === cust.id && t.customizationId === cust.customizationId
                    );
                    if (fragmentToDelete) {
                        const sourceUri = fragmentToDelete.sourceUri;

                        // Delete the file if it exists
                        const uri = new URI(sourceUri);
                        if (await this.fileService.exists(uri)) {
                            await this.fileService.delete(uri);
                        }
                    }
                }
            }
        }
    }

    async getPromptFragmentCustomizationDescription(id: string, customizationId: string): Promise<string | undefined> {
        // Find the customization with the given customization ID
        const customization = Array.from(this.allCustomizations.values()).find(t =>
            t.id === id && t.customizationId === customizationId
        );

        if (customization) {
            return customization.sourceUri;
        }

        return undefined;
    }

    async getPromptFragmentCustomizationType(id: string, customizationId: string): Promise<string | undefined> {
        // Find the customization with the given customization ID
        const customization = Array.from(this.allCustomizations.values()).find(t =>
            t.id === id && t.customizationId === customizationId
        );

        if (customization) {
            return getCustomizationSourceString(customization.origin);
        }

        return undefined;
    }

    async editBuiltIn(id: string, defaultContent = ''): Promise<void> {
        // Find an existing built-in customization (those with priority 1)
        const builtInCustomization = Array.from(this.allCustomizations.values()).find(t =>
            t.id === id && t.priority === 1
        );

        if (builtInCustomization) {
            // Edit the existing built-in customization
            const uri = new URI(builtInCustomization.sourceUri);
            const openHandler = await this.openerService.getOpener(uri);
            openHandler.open(uri);
        } else if (!(await this.openCustomAgentPrompt(id))) {
            // Open the built-in content without creating a file on disk.
            // The file will only be created when the user saves.
            const templateUri = await this.getTemplateURI(id);
            await this.openInMemoryTemplate(templateUri, defaultContent);
        }
    }

    async resetBuiltInCustomization(id: string): Promise<void> {
        // Find a built-in customization (those with priority 1)
        const builtInCustomization = Array.from(this.allCustomizations.values()).find(t =>
            t.id === id && t.priority === 1
        );

        if (!builtInCustomization) {
            return; // No built-in customization found
        }

        const sourceUri = builtInCustomization.sourceUri;

        // Delete the file if it exists
        const uri = new URI(sourceUri);
        if (await this.fileService.exists(uri)) {
            await this.fileService.delete(uri);
        }
    }

    async editBuiltInPromptFragmentCustomization(id: string, defaultContent?: string): Promise<void> {
        return this.editBuiltIn(id, defaultContent);
    }

    /**
     * Gets the fragment ID from a URI
     * @param uri URI to check
     * @returns Fragment ID or undefined if not found
     */
    protected getFragmentIDFromURI(uri: URI): string | undefined {
        const id = this.removePromptTemplateSuffix(uri.path.name);
        if (this.activeCustomizations.has(id)) {
            return id;
        }
        return undefined;
    }

    /**
     * Implementation of the generic getPromptFragmentIDFromResource method in the interface
     * Accepts any resource identifier but only processes URIs
     * @param resourceId Resource to check
     * @returns Fragment ID or undefined if not found
     */
    getPromptFragmentIDFromResource(resourceId: unknown): string | undefined {
        // Check if the resource is a URI
        if (resourceId instanceof URI) {
            return this.getFragmentIDFromURI(resourceId);
        }
        return undefined;
    }

    async getCustomAgents(): Promise<CustomAgentDescription[]> {
        const agentsById = new Map<string, CustomAgentDescription>();
        // Process scopes in precedence order (`.agents`/`.prompts` first, global last). The map only
        // keeps the first agent seen per id, so earlier scopes win on conflicts.
        for (const scope of await this.getCustomAgentScopes()) {
            const found = await this.loadCustomAgentsFromAgentsDirectory(scope, agentsById);
            this.warnIfDeprecatedCustomAgentScope(scope, found);
            await this.warnIfLegacyCustomAgentsFile(scope);
        }
        const agents = Array.from(agentsById.values());
        this.warnAboutNameBasedPromptTemplates(agents);
        return agents;
    }

    /**
     * Logs a warning, once per file and session, for each `<name>_prompt*.prompttemplate` outside
     * an agent folder, e.g. in the global prompt-templates directory, that used to customize a custom
     * agent's prompt. Since the prompt id is derived from the agent id instead of its name, such a
     * file no longer applies when the name differs from the id.
     */
    protected warnAboutNameBasedPromptTemplates(agents: CustomAgentDescription[]): void {
        for (const agent of agents) {
            const legacyPromptId = `${agent.name}_prompt`;
            const promptId = this.getCustomAgentPromptId(agent.id);
            if (legacyPromptId === promptId) {
                continue;
            }
            for (const customization of this.allCustomizations.values()) {
                if (!customization.id.startsWith(legacyPromptId) || customization.id.startsWith(promptId)
                    || this.isInCustomAgentFolder(new URI(customization.sourceUri))
                    || this.warnedNameBasedPromptTemplates.has(customization.sourceUri)) {
                    continue;
                }
                this.warnedNameBasedPromptTemplates.add(customization.sourceUri);
                this.logger.warn(
                    `'${customization.sourceUri}' no longer applies to the custom agent '${agent.id}': its prompt id is now '${promptId}' ` +
                    `instead of '${legacyPromptId}'. To keep using it, move its content to '${CUSTOM_AGENTS_DIRECTORY}/${agent.id}/', ` +
                    `into the body of '${CUSTOM_AGENT_FILE_NAME}' or as a prompt variant.`
                );
            }
        }
    }

    /** Whether the given file lies directly in an `agents/<id>/` folder. */
    protected isInCustomAgentFolder(fileURI: URI): boolean {
        return fileURI.parent.parent.path.base === CUSTOM_AGENTS_DIRECTORY;
    }

    /**
     * Load custom agents from `<parentDirectory>/agents/<id>/agent.md`. Each immediate
     * subdirectory under `agents/` defines one custom agent: the folder name is the
     * agent id (single source of truth), the file's YAML frontmatter holds the metadata,
     * and the body is the prompt text. Folders without a readable `agent.md` are skipped.
     * @returns the number of agents found in the directory, including those whose id is already
     * taken by an earlier scope
     */
    protected async loadCustomAgentsFromAgentsDirectory(
        parentDirectory: URI,
        agentsById: Map<string, CustomAgentDescription>
    ): Promise<number> {
        const agentsDirURI = parentDirectory.resolve(CUSTOM_AGENTS_DIRECTORY);
        let directoryStat;
        try {
            directoryStat = await this.fileService.resolve(agentsDirURI);
        } catch {
            return 0;
        }
        if (!directoryStat.isDirectory || !directoryStat.children?.length) {
            return 0;
        }
        let found = 0;
        for (const child of directoryStat.children) {
            if (!child.isDirectory) {
                continue;
            }
            const agent = await this.readCustomAgentFile(child.resource);
            if (!agent) {
                continue;
            }
            found++;
            if (!agentsById.has(agent.id)) {
                agentsById.set(agent.id, agent);
            }
        }
        return found;
    }

    protected async readCustomAgentFile(agentFolderURI: URI): Promise<CustomAgentDescription | undefined> {
        const id = agentFolderURI.path.base;
        const fileURI = agentFolderURI.resolve(CUSTOM_AGENT_FILE_NAME);
        let content: string;
        try {
            content = (await this.fileService.read(fileURI, { encoding: 'utf-8' })).value;
        } catch {
            return undefined;
        }
        const { metadata, body } = parseFrontmatter<CustomAgentFrontmatter>(content, { isValid: CustomAgentFrontmatter.is });
        if (!metadata) {
            this.logger.debug(`Invalid or missing frontmatter in ${fileURI.toString()}`);
            return undefined;
        }
        if (metadata.id !== undefined && metadata.id !== id) {
            this.logger.debug(`Frontmatter id '${metadata.id}' in ${fileURI.toString()} does not match folder name '${id}'. Skipping.`);
            return undefined;
        }
        const promptVariants = await this.readCustomAgentPromptVariants(agentFolderURI, metadata.name);
        return {
            id,
            name: metadata.name,
            description: metadata.description,
            prompt: body,
            defaultLLM: metadata.defaultLLM,
            showInChat: metadata.showInChat,
            ...(promptVariants.length > 0 ? { promptVariants } : {})
        };
    }

    /**
     * Scan an agent folder for sibling `.prompttemplate` files; each becomes a variant
     * of the agent's prompt. Variant id = filename stem (e.g. `concise.prompttemplate`
     * yields a variant with id `concise`). Files inside subdirectories are ignored.
     *
     * Prompt overrides (`prompt.prompttemplate` and `<agentName>_prompt.prompttemplate`) are
     * excluded: they replace `agent.md`'s body rather than being extra variants, and are
     * registered by the prompt-fragment customization scan instead.
     * @param agentName The `name` of the agent, used to recognize `<agentName>_prompt.prompttemplate`
     */
    protected async readCustomAgentPromptVariants(agentFolderURI: URI, agentName?: string): Promise<CustomAgentPromptVariant[]> {
        let folderStat;
        try {
            folderStat = await this.fileService.resolve(agentFolderURI);
        } catch {
            return [];
        }
        if (!folderStat.children?.length) {
            return [];
        }
        const variants: CustomAgentPromptVariant[] = [];
        for (const child of folderStat.children) {
            if (!child.isFile) {
                continue;
            }
            if (!this.isPromptTemplateExtension(child.resource.path.ext)) {
                continue;
            }
            const variantId = this.removePromptTemplateSuffix(child.resource.path.name);
            if (this.isCustomAgentPromptOverrideStem(variantId, agentName)) {
                continue;
            }
            try {
                const variantContent = (await this.fileService.read(child.resource, { encoding: 'utf-8' })).value;
                const parsed = this.parseTemplateWithMetadata(variantContent);
                variants.push({ id: variantId, template: parsed.template });
            } catch (e) {
                this.logger.debug(`Failed to read prompt variant ${child.resource.toString()}: ${e?.message ?? e}`);
            }
        }
        // Stable order to keep equality checks deterministic between loads.
        variants.sort((a, b) => a.id.localeCompare(b.id));
        return variants;
    }

    /**
     * Logs a warning, once per file and session, when the given scope still holds a legacy
     * `customAgents.yml`. The format is no longer loaded; nothing is written.
     */
    protected async warnIfLegacyCustomAgentsFile(scope: URI): Promise<void> {
        const uri = scope.resolve(LEGACY_CUSTOM_AGENTS_FILE_NAME);
        const key = uri.toString();
        if (this.warnedLegacyCustomAgentsFiles.has(key)) {
            return;
        }
        // Record before awaiting so that concurrent loads don't both warn.
        this.warnedLegacyCustomAgentsFiles.add(key);
        if (!(await this.fileService.exists(uri))) {
            this.warnedLegacyCustomAgentsFiles.delete(key);
            return;
        }
        this.logger.warn(
            `Ignoring '${key}': the ${LEGACY_CUSTOM_AGENTS_FILE_NAME} format is no longer supported. ` +
            `Migrate it to '${CUSTOM_AGENTS_DIRECTORY}/<id>/${CUSTOM_AGENT_FILE_NAME}' with Theia 1.77 or earlier, or by hand.`
        );
    }

    /**
     * Whether the given scope is a built-in workspace scope whose `agents/` folder is deprecated
     * (see {@link DEPRECATED_CUSTOM_AGENT_WORKSPACE_DIRECTORY}).
     */
    protected isDeprecatedCustomAgentScope(scope: URI): boolean {
        if (scope.path.base !== DEPRECATED_CUSTOM_AGENT_WORKSPACE_DIRECTORY) {
            return false;
        }
        return Array.from(this.customAgentDirs).some(dirPath => URI.fromFilePath(dirPath).isEqual(scope));
    }

    /**
     * Logs a warning, once per scope and session, when the given scope is deprecated and holds
     * custom agents, saying they should be moved to `.agents/agents/`.
     * @param agentCount the number of agents found in the scope
     */
    protected warnIfDeprecatedCustomAgentScope(scope: URI, agentCount: number): void {
        if (agentCount === 0 || !this.isDeprecatedCustomAgentScope(scope)) {
            return;
        }
        const agentsDir = scope.resolve(CUSTOM_AGENTS_DIRECTORY).toString();
        if (this.warnedDeprecatedCustomAgentDirectories.has(agentsDir)) {
            return;
        }
        this.warnedDeprecatedCustomAgentDirectories.add(agentsDir);
        this.logger.warn(
            `Custom agents in '${agentsDir}' are deprecated and will no longer be loaded in Theia 1.79. ` +
            `Move each agent folder to '.agents/${CUSTOM_AGENTS_DIRECTORY}/' in the same workspace root.`
        );
    }

    /**
     * Returns the `agents/` directory of every scope in which new custom agents can be created,
     * existing or not. Deprecated scopes are left out. Scopes are returned in precedence order,
     * so the first entry is the default creation target.
     */
    async getCustomAgentsLocations(): Promise<CustomAgentsLocation[]> {
        const locations: CustomAgentsLocation[] = [];
        for (const parentDir of await this.getCustomAgentScopes()) {
            if (this.isDeprecatedCustomAgentScope(parentDir)) {
                continue;
            }
            const agentsDirURI = parentDir.resolve(CUSTOM_AGENTS_DIRECTORY);
            locations.push({ uri: agentsDirURI, exists: await this.fileService.exists(agentsDirURI) });
        }
        return locations;
    }

    async openCustomAgentFile(agentId: string): Promise<URI | undefined> {
        const agentFolder = await this.findCustomAgentFolder(id => id === agentId);
        if (!agentFolder) {
            return undefined;
        }
        const fileURI = agentFolder.resolve(CUSTOM_AGENT_FILE_NAME);
        await this.openFile(fileURI);
        return fileURI;
    }

    /**
     * Opens the file in effect for the default prompt of a custom agent: its prompt override
     * (`prompt.prompttemplate` or `<name>_prompt.prompttemplate` in the agent folder) if one exists,
     * otherwise its agent file. Never opens an in-memory template, so no new prompt override is created.
     * @param fragmentId The prompt fragment id to edit
     * @returns `true` if the fragment is the default prompt of a custom agent and a file was opened
     */
    protected async openCustomAgentPrompt(fragmentId: string): Promise<boolean> {
        let agentName: string | undefined;
        const agentFolder = await this.findCustomAgentFolder((id, metadata) => {
            agentName = metadata.name;
            return this.getCustomAgentPromptId(id) === fragmentId;
        });
        if (!agentFolder || agentName === undefined) {
            return false;
        }
        const [override] = await this.findCustomAgentPromptOverrides(agentFolder, agentName);
        await this.openFile(override ?? agentFolder.resolve(CUSTOM_AGENT_FILE_NAME));
        return true;
    }

    /**
     * Whether a `.prompttemplate` filename stem in the folder of the agent named `agentName` is a prompt
     * override, i.e. `prompt` or `<agentName>_prompt`.
     */
    protected isCustomAgentPromptOverrideStem(stem: string, agentName: string | undefined): boolean {
        return stem === CUSTOM_AGENT_DEFAULT_PROMPT_STEM || (agentName !== undefined && stem === `${agentName}_prompt`);
    }

    /**
     * Returns the prompt overrides in the folder of the agent named `agentName`, `prompt.prompttemplate` first.
     * The folder's files are listed and their stems compared, so that a name is never resolved as a path.
     */
    protected async findCustomAgentPromptOverrides(agentFolder: URI, agentName: string): Promise<URI[]> {
        let folderStat;
        try {
            folderStat = await this.fileService.resolve(agentFolder);
        } catch {
            return [];
        }
        const overrides = (folderStat.children ?? [])
            .filter(child => child.isFile && this.isPromptTemplateExtension(child.resource.path.ext)
                && this.isCustomAgentPromptOverrideStem(this.removePromptTemplateSuffix(child.resource.path.name), agentName))
            .map(child => child.resource);
        return overrides.sort((a, b) =>
            Number(b.path.name === CUSTOM_AGENT_DEFAULT_PROMPT_STEM) - Number(a.path.name === CUSTOM_AGENT_DEFAULT_PROMPT_STEM));
    }

    /**
     * Returns the agent folders that hold prompt overrides, grouped by scope in precedence order. Unlike
     * {@link findCustomAgentFolder}, agents shadowed by one with the same id in an earlier scope are included,
     * so that their overrides can be merged as well.
     */
    protected async findPendingCustomAgentPromptOverrides(): Promise<CustomAgentScopePromptOverrides[]> {
        const result: CustomAgentScopePromptOverrides[] = [];
        for (const scope of await this.getCustomAgentScopes()) {
            let agentsStat;
            try {
                agentsStat = await this.fileService.resolve(scope.resolve(CUSTOM_AGENTS_DIRECTORY));
            } catch {
                continue;
            }
            const agents: CustomAgentScopePromptOverrides['agents'] = [];
            for (const child of agentsStat.children ?? []) {
                if (!child.isDirectory) {
                    continue;
                }
                const metadata = await this.readCustomAgentFrontmatter(child.resource);
                const overrides = metadata ? await this.findCustomAgentPromptOverrides(child.resource, metadata.name) : [];
                if (overrides.length > 0) {
                    agents.push({ folder: child.resource, overrides });
                }
            }
            if (agents.length > 0) {
                result.push({ scope, agents });
            }
        }
        return result;
    }

    async hasPendingCustomAgentPromptOverrides(): Promise<boolean> {
        return (await this.findPendingCustomAgentPromptOverrides()).length > 0;
    }

    async mergeCustomAgentPromptOverrides(): Promise<CustomAgentPromptOverrideMergeReport[]> {
        const reports: CustomAgentPromptOverrideMergeReport[] = [];
        for (const { scope, agents } of await this.findPendingCustomAgentPromptOverrides()) {
            const report: CustomAgentPromptOverrideMergeReport = { scope, merged: 0, failed: 0 };
            for (const { folder, overrides } of agents) {
                if (await this.mergePromptOverrideIntoAgentFile(folder, overrides)) {
                    report.merged++;
                } else {
                    report.failed++;
                }
            }
            reports.push(report);
        }
        return reports;
    }

    /**
     * Replaces the body of the agent file in `agentFolder` with the template of its single prompt override, keeping
     * the agent file's header verbatim, then renames the override to `<filename>.bak`. Nothing is changed when the
     * agent has both overrides (both apply, so neither alone is the prompt in effect) or when the backup exists.
     * If the rename fails, the agent file is restored.
     * @returns `true` if the override was merged
     */
    protected async mergePromptOverrideIntoAgentFile(agentFolder: URI, overrides: URI[]): Promise<boolean> {
        const agentFileURI = agentFolder.resolve(CUSTOM_AGENT_FILE_NAME);
        if (overrides.length !== 1) {
            this.logger.warn(`Not merging the prompt overrides of '${agentFileURI.toString()}': ` +
                `${overrides.map(o => `'${o.path.base}'`).join(' and ')} both apply. Delete one of them and merge again.`);
            return false;
        }
        const [override] = overrides;
        const backup = override.withPath(override.path.toString() + CUSTOM_AGENT_PROMPT_OVERRIDE_BACKUP_SUFFIX);
        let originalContent: string | undefined;
        try {
            if (await this.fileService.exists(backup)) {
                throw new Error(`'${backup.toString()}' already exists`);
            }
            originalContent = (await this.fileService.read(agentFileURI, { encoding: 'utf-8' })).value;
            const { template } = this.parseTemplateWithMetadata((await this.fileService.read(override, { encoding: 'utf-8' })).value);
            // Write first, so that the agent runs the override's prompt throughout: from the override, then from agent.md.
            await this.fileService.writeFile(agentFileURI, BinaryBuffer.fromString(this.replaceCustomAgentFileBody(originalContent, template)));
            await this.fileService.move(override, backup, { overwrite: false });
            return true;
        } catch (e) {
            this.logger.warn(`Failed to merge the prompt override '${override.toString()}' into '${agentFileURI.toString()}': ${e?.message ?? e}`);
            if (originalContent !== undefined && await this.fileService.exists(override)) {
                await this.fileService.writeFile(agentFileURI, BinaryBuffer.fromString(originalContent)).catch(restoreError =>
                    this.logger.error(`Failed to restore '${agentFileURI.toString()}'`, restoreError));
            }
            return false;
        }
    }

    /**
     * Returns `agentFileContent` with its body replaced by `body`. The header, i.e. everything before the body as
     * parsed by `parseFrontmatter`, is kept verbatim, and the agent file's line endings are kept.
     */
    protected replaceCustomAgentFileBody(agentFileContent: string, body: string): string {
        const eol = agentFileContent.includes('\r\n') ? '\r\n' : '\n';
        const { body: oldBody } = parseFrontmatter<CustomAgentFrontmatter>(agentFileContent, { isValid: CustomAgentFrontmatter.is });
        const header = oldBody ? agentFileContent.slice(0, agentFileContent.lastIndexOf(oldBody)) : agentFileContent.trimEnd() + eol;
        const trimmedBody = body.trim().replace(/\r?\n/g, eol);
        return trimmedBody ? `${header}${trimmedBody}${eol}` : header;
    }

    /**
     * Returns the folder of the first custom agent in effect that satisfies `matches`. Scopes are visited in
     * precedence order, and an agent shadowed by one with the same id in an earlier scope is skipped, as in
     * {@link getCustomAgents}.
     */
    protected async findCustomAgentFolder(matches: (id: string, metadata: CustomAgentFrontmatter) => boolean): Promise<URI | undefined> {
        const seenIds = new Set<string>();
        for (const scope of await this.getCustomAgentScopes()) {
            let agentsStat;
            try {
                agentsStat = await this.fileService.resolve(scope.resolve(CUSTOM_AGENTS_DIRECTORY));
            } catch {
                continue;
            }
            for (const child of agentsStat.children ?? []) {
                const id = child.resource.path.base;
                if (!child.isDirectory || seenIds.has(id)) {
                    continue;
                }
                const metadata = await this.readCustomAgentFrontmatter(child.resource);
                if (!metadata) {
                    continue;
                }
                seenIds.add(id);
                if (matches(id, metadata)) {
                    return child.resource;
                }
            }
        }
        return undefined;
    }

    /**
     * Reads the header of the agent file in `agentFolderURI`. Returns `undefined` if the file is missing or
     * invalid, or if its `id` does not match the folder name, i.e. whenever {@link readCustomAgentFile} skips the agent.
     */
    protected async readCustomAgentFrontmatter(agentFolderURI: URI): Promise<CustomAgentFrontmatter | undefined> {
        try {
            const content = (await this.fileService.read(agentFolderURI.resolve(CUSTOM_AGENT_FILE_NAME), { encoding: 'utf-8' })).value;
            const { metadata } = parseFrontmatter<CustomAgentFrontmatter>(content, { isValid: CustomAgentFrontmatter.is });
            return metadata && (metadata.id === undefined || metadata.id === agentFolderURI.path.base) ? metadata : undefined;
        } catch {
            return undefined;
        }
    }

    /** Opens the given file with its preferred opener. */
    protected async openFile(uri: URI): Promise<void> {
        const openHandler = await this.openerService.getOpener(uri);
        await openHandler.open(uri);
    }

    /**
     * Creates `<parentDirectory>/agents/<id>/agent.md` from a `CustomAgentDescription` and opens it.
     * The agent id determines the folder name; the prompt body is written verbatim under the YAML frontmatter.
     */
    async createCustomAgentFile(parentDirectory: URI, agent: CustomAgentDescription): Promise<URI> {
        const fileURI = parentDirectory.resolve(CUSTOM_AGENTS_DIRECTORY).resolve(agent.id).resolve(CUSTOM_AGENT_FILE_NAME);
        const content = serializeCustomAgentFile(agent);
        if (!(await this.fileService.exists(fileURI))) {
            await this.fileService.createFile(fileURI, BinaryBuffer.fromString(content));
        } else {
            await this.fileService.writeFile(fileURI, BinaryBuffer.fromString(content));
        }
        const openHandler = await this.openerService.getOpener(fileURI);
        openHandler.open(fileURI);
        return fileURI;
    }
}

function serializeCustomAgentFile(agent: CustomAgentDescription): string {
    const metadata: Record<string, unknown> = {
        name: agent.name,
        description: agent.description,
        defaultLLM: agent.defaultLLM,
    };
    if (agent.showInChat !== undefined) {
        metadata.showInChat = agent.showInChat;
    }
    return serializeFrontmatter(metadata, agent.prompt);
}
