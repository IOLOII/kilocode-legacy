import type { QdrantCollectionInfo } from "@roo-code/types"

/**
 * Interface for managing Qdrant collections
 * Provides methods to list, select, and manage collections for code indexing
 */
export interface IQdrantCollectionManager {
	/**
	 * Get all available collections from the Qdrant server
	 * @returns Promise resolving to array of collection info
	 */
	getAvailableCollections(): Promise<QdrantCollectionInfo[]>

	/**
	 * Get the list of currently enabled collections for this workspace
	 * @returns Array of collection names that are enabled
	 */
	getEnabledCollections(): string[]

	/**
	 * Set the list of enabled collections for this workspace
	 * @param collections Array of collection names to enable
	 * @returns Promise that resolves when the configuration is saved
	 */
	setEnabledCollections(collections: string[]): Promise<void>

	/**
	 * Validate if a collection exists and is accessible
	 * @param name Collection name to validate
	 * @returns Promise resolving to boolean indicating if collection is valid
	 */
	validateCollection(name: string): Promise<boolean>

	/**
	 * Get the name of the current project's collection
	 * @returns The current project's collection name
	 */
	getCurrentProjectCollectionName(): string

	/**
	 * Get the workspace path mapping for a collection
	 * @param collectionName Name of the collection
	 * @returns The workspace path for the collection, or undefined if not found
	 */
	getCollectionWorkspacePath(collectionName: string): string | undefined

	/**
	 * Set the workspace path mapping for a collection
	 * @param collectionName Name of the collection
	 * @param workspacePath The workspace path to associate with the collection
	 * @returns Promise that resolves when the configuration is saved
	 */
	setCollectionWorkspacePath(collectionName: string, workspacePath: string): Promise<void>

	/**
	 * Get all collection workspace path mappings
	 * @returns Record of collection names to workspace paths
	 */
	getAllCollectionWorkspacePaths(): Record<string, string>

	/**
	 * Check and update the current project's collection workspace path
	 * This should be called during initialization to ensure the current collection's path is recorded
	 * @param currentWorkspacePath The current workspace path
	 * @returns Promise that resolves when the check is complete
	 */
	checkAndUpdateCurrentCollectionPath(currentWorkspacePath: string): Promise<void>
}
