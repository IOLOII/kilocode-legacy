import * as vscode from "vscode"
import { QdrantClient } from "@qdrant/js-client-rest"
import type { QdrantCollectionInfo, CollectionSelectionConfig } from "@roo-code/types"
import type { IQdrantCollectionManager } from "./interfaces/collection-manager"

/**
 * Workspace state key for storing enabled collections configuration
 */
const ENABLED_COLLECTIONS_KEY = "codeIndexEnabledCollections"

/**
 * Workspace state key for storing collection to workspace path mappings
 */
const COLLECTION_PATH_MAPPINGS_KEY = "codeIndexCollectionPathMappings"

/**
 * Manages Qdrant collections for code indexing
 * Handles listing collections, managing selection, and workspace-specific configuration
 */
export class QdrantCollectionManager implements IQdrantCollectionManager {
	private readonly client: QdrantClient
	private readonly context: vscode.ExtensionContext
	private readonly currentCollectionName: string

	/**
	 * Creates a new QdrantCollectionManager
	 * @param client Qdrant client instance
	 * @param context VSCode extension context for workspace state
	 * @param currentCollectionName The current project's collection name
	 */
	constructor(client: QdrantClient, context: vscode.ExtensionContext, currentCollectionName: string) {
		this.client = client
		this.context = context
		this.currentCollectionName = currentCollectionName
	}

	/**
	 * Get all available collections from the Qdrant server
	 * @returns Promise resolving to array of collection info
	 */
	async getAvailableCollections(): Promise<QdrantCollectionInfo[]> {
		try {
			const response = await this.client.getCollections()
			const collections = response.collections || []

			// Get detailed info for each collection
			const collectionInfos: QdrantCollectionInfo[] = await Promise.all(
				collections.map(async (collection) => {
					const name = collection.name
					let pointsCount = 0
					let vectorSize = 0
					let status = "unknown"

					try {
						const info = await this.client.getCollection(name)
						pointsCount = info.points_count ?? 0
						status = info.status ?? "unknown"

						// Extract vector size from config
						const vectorsConfig = info.config?.params?.vectors
						if (typeof vectorsConfig === "number") {
							vectorSize = vectorsConfig
						} else if (
							vectorsConfig &&
							typeof vectorsConfig === "object" &&
							"size" in vectorsConfig &&
							typeof vectorsConfig.size === "number"
						) {
							vectorSize = vectorsConfig.size
						}
					} catch (error) {
						console.warn(`[QdrantCollectionManager] Failed to get info for collection ${name}:`, error)
					}

					return {
						name,
						pointsCount,
						vectorSize,
						isCurrentProject: name === this.currentCollectionName,
						status,
					}
				}),
			)

			// Sort: current project first, then by name
			return collectionInfos.sort((a, b) => {
				if (a.isCurrentProject && !b.isCurrentProject) return -1
				if (!a.isCurrentProject && b.isCurrentProject) return 1
				return a.name.localeCompare(b.name)
			})
		} catch (error) {
			console.error("[QdrantCollectionManager] Failed to get collections:", error)
			throw new Error(
				`Failed to get collections from Qdrant: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
	}

	/**
	 * Get the list of currently enabled collections for this workspace
	 * If no configuration exists, returns the current project's collection as default
	 * @returns Array of collection names that are enabled
	 */
	getEnabledCollections(): string[] {
		try {
			const config = this.context.workspaceState.get<CollectionSelectionConfig>(ENABLED_COLLECTIONS_KEY)

			if (config && Array.isArray(config.enabledCollections) && config.enabledCollections.length > 0) {
				return config.enabledCollections
			}

			// Default: only current project's collection
			return [this.currentCollectionName]
		} catch (error) {
			console.warn("[QdrantCollectionManager] Failed to get enabled collections:", error)
			return [this.currentCollectionName]
		}
	}

	/**
	 * Set the list of enabled collections for this workspace
	 * @param collections Array of collection names to enable
	 * @returns Promise that resolves when the configuration is saved
	 */
	async setEnabledCollections(collections: string[]): Promise<void> {
		try {
			const config: CollectionSelectionConfig = {
				enabledCollections: collections,
				lastUpdated: Date.now(),
			}
			await this.context.workspaceState.update(ENABLED_COLLECTIONS_KEY, config)
			console.log(`[QdrantCollectionManager] Updated enabled collections:`, collections)
		} catch (error) {
			console.error("[QdrantCollectionManager] Failed to set enabled collections:", error)
			throw new Error(
				`Failed to save collection configuration: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
	}

	/**
	 * Validate if a collection exists and is accessible
	 * @param name Collection name to validate
	 * @returns Promise resolving to boolean indicating if collection is valid
	 */
	async validateCollection(name: string): Promise<boolean> {
		try {
			await this.client.getCollection(name)
			return true
		} catch {
			return false
		}
	}

	/**
	 * Get the name of the current project's collection
	 * @returns The current project's collection name
	 */
	getCurrentProjectCollectionName(): string {
		return this.currentCollectionName
	}

	/**
	 * Validate and clean up enabled collections
	 * Removes any collections that no longer exist
	 * @returns Promise resolving to the cleaned list of enabled collections
	 */
	async validateAndCleanupEnabledCollections(): Promise<string[]> {
		const enabledCollections = this.getEnabledCollections()
		const validationResults = await Promise.all(
			enabledCollections.map(async (name) => ({
				name,
				valid: await this.validateCollection(name),
			})),
		)

		const validCollections = validationResults.filter((r) => r.valid).map((r) => r.name)

		// If some collections were removed, update the configuration
		if (validCollections.length !== enabledCollections.length) {
			const removedCollections = enabledCollections.filter((name) => !validCollections.includes(name))
			console.log(`[QdrantCollectionManager] Removed invalid collections:`, removedCollections)

			// Ensure at least the current project collection is included
			if (!validCollections.includes(this.currentCollectionName)) {
				validCollections.unshift(this.currentCollectionName)
			}

			await this.setEnabledCollections(validCollections)
		}

		return validCollections
	}

	/**
	 * Get the workspace path mapping for a collection
	 * @param collectionName Name of the collection
	 * @returns The workspace path for the collection, or undefined if not found
	 */
	getCollectionWorkspacePath(collectionName: string): string | undefined {
		try {
			const mappings = this.context.globalState.get<Record<string, string>>(COLLECTION_PATH_MAPPINGS_KEY) || {}
			return mappings[collectionName]
		} catch (error) {
			console.warn(
				`[QdrantCollectionManager] Failed to get workspace path for collection ${collectionName}:`,
				error,
			)
			return undefined
		}
	}

	/**
	 * Set the workspace path mapping for a collection
	 * @param collectionName Name of the collection
	 * @param workspacePath The workspace path to associate with the collection
	 */
	async setCollectionWorkspacePath(collectionName: string, workspacePath: string): Promise<void> {
		try {
			const mappings = this.context.globalState.get<Record<string, string>>(COLLECTION_PATH_MAPPINGS_KEY) || {}
			mappings[collectionName] = workspacePath
			await this.context.globalState.update(COLLECTION_PATH_MAPPINGS_KEY, mappings)
			console.log(
				`[QdrantCollectionManager] Updated workspace path for collection ${collectionName}: ${workspacePath}`,
			)
		} catch (error) {
			console.error(
				`[QdrantCollectionManager] Failed to set workspace path for collection ${collectionName}:`,
				error,
			)
			throw new Error(
				`Failed to save collection workspace path: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
	}

	/**
	 * Get all collection workspace path mappings
	 * @returns Record of collection names to workspace paths
	 */
	getAllCollectionWorkspacePaths(): Record<string, string> {
		try {
			return this.context.globalState.get<Record<string, string>>(COLLECTION_PATH_MAPPINGS_KEY) || {}
		} catch (error) {
			console.warn("[QdrantCollectionManager] Failed to get all workspace path mappings:", error)
			return {}
		}
	}

	/**
	 * Check and update the current project's collection workspace path
	 * This should be called during initialization to ensure the current collection's path is recorded
	 * @param currentWorkspacePath The current workspace path
	 */
	async checkAndUpdateCurrentCollectionPath(currentWorkspacePath: string): Promise<void> {
		const existingPath = this.getCollectionWorkspacePath(this.currentCollectionName)
		if (!existingPath) {
			console.log(
				`[QdrantCollectionManager] Recording workspace path for current collection ${this.currentCollectionName}: ${currentWorkspacePath}`,
			)
			await this.setCollectionWorkspacePath(this.currentCollectionName, currentWorkspacePath)
		} else {
			console.log(
				`[QdrantCollectionManager] Collection ${this.currentCollectionName} already has workspace path recorded: ${existingPath}`,
			)
		}
	}
}
