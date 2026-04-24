import * as vscode from "vscode"
import { ContextProxy } from "../../core/config/ContextProxy"
import { VectorStoreSearchResult } from "./interfaces"
import { IVectorStore } from "./interfaces/vector-store"
import { IndexingState } from "./interfaces/manager"
import { CodeIndexConfigManager } from "./config-manager"
import { CodeIndexStateManager } from "./state-manager"
import { CodeIndexServiceFactory } from "./service-factory"
import { CodeIndexSearchService } from "./search-service"
import { CodeIndexOrchestrator } from "./orchestrator"
import { CacheManager } from "./cache-manager"
import { QdrantCollectionManager } from "./collection-manager"
import { RooIgnoreController } from "../../core/ignore/RooIgnoreController"
import fs from "fs/promises"
import ignore from "ignore"
import path from "path"
import { TelemetryService } from "@roo-code/telemetry"
import { TelemetryEventName } from "@roo-code/types"
import { t } from "../../i18n"

export class CodeIndexManager {
	// --- Singleton Implementation ---
	private static instances = new Map<string, CodeIndexManager>() // Map workspace path to instance

	// Specialized class instances
	private _configManager: CodeIndexConfigManager | undefined
	private readonly _stateManager: CodeIndexStateManager
	private _serviceFactory: CodeIndexServiceFactory | undefined
	private _orchestrator: CodeIndexOrchestrator | undefined
	private _searchService: CodeIndexSearchService | undefined
	private _cacheManager: CacheManager | undefined
	private _collectionManager: QdrantCollectionManager | undefined

	// Flag to prevent race conditions during error recovery
	private _isRecoveringFromError = false

	public static getInstance(context: vscode.ExtensionContext, workspacePath?: string): CodeIndexManager | undefined {
		// If workspacePath is not provided, try to get it from the active editor or first workspace folder
		if (!workspacePath) {
			const activeEditor = vscode.window.activeTextEditor
			if (activeEditor) {
				const workspaceFolder = vscode.workspace.getWorkspaceFolder(activeEditor.document.uri)
				workspacePath = workspaceFolder?.uri.fsPath
			}

			if (!workspacePath) {
				const workspaceFolders = vscode.workspace.workspaceFolders
				if (!workspaceFolders || workspaceFolders.length === 0) {
					return undefined
				}
				// Use the first workspace folder as fallback
				workspacePath = workspaceFolders[0].uri.fsPath
			}
		}

		if (!CodeIndexManager.instances.has(workspacePath)) {
			CodeIndexManager.instances.set(workspacePath, new CodeIndexManager(workspacePath, context))
		}
		return CodeIndexManager.instances.get(workspacePath)!
	}

	public static disposeAll(): void {
		for (const instance of CodeIndexManager.instances.values()) {
			instance.dispose()
		}
		CodeIndexManager.instances.clear()
	}

	public readonly workspacePath: string // kilocode_change
	private readonly context: vscode.ExtensionContext

	// Private constructor for singleton pattern
	private constructor(workspacePath: string, context: vscode.ExtensionContext) {
		this.workspacePath = workspacePath
		this.context = context
		this._stateManager = new CodeIndexStateManager()
	}

	// --- Public API ---

	public get onProgressUpdate() {
		return this._stateManager.onProgressUpdate
	}

	private assertInitialized() {
		if (!this._configManager || !this._orchestrator || !this._searchService || !this._cacheManager) {
			throw new Error("CodeIndexManager not initialized. Call initialize() first.")
		}
	}

	public get state(): IndexingState {
		if (!this.isFeatureEnabled) {
			return "Standby"
		}
		this.assertInitialized()
		return this._orchestrator!.state
	}

	public get isFeatureEnabled(): boolean {
		return this._configManager?.isFeatureEnabled ?? false
	}

	public get isFeatureConfigured(): boolean {
		return this._configManager?.isFeatureConfigured ?? false
	}

	public get isInitialized(): boolean {
		try {
			this.assertInitialized()
			return true
		} catch (error) {
			return false
		}
	}

	/**
	 * Initializes the manager with configuration and dependent services.
	 * Must be called before using any other methods.
	 * @returns Object indicating if a restart is needed
	 */
	public async initialize(contextProxy: ContextProxy): Promise<{ requiresRestart: boolean }> {
		//@ts-ignore
		console.debug(
			"[CodeIndexManager] get context globalstate codeindexcollectionpathmapping:",
			contextProxy.originalContext.globalState.get("codeIndexCollectionPathMappings"),
		)
		// 1. ConfigManager Initialization and Configuration Loading
		if (!this._configManager) {
			this._configManager = new CodeIndexConfigManager(contextProxy)
		}

		// Load configuration once to get current state and restart requirements
		const { requiresRestart } = await this._configManager.loadConfiguration()

		// 2. Check if feature is enabled
		if (!this.isFeatureEnabled) {
			if (this._orchestrator) {
				this._orchestrator.stopWatcher()
			}
			return { requiresRestart }
		}

		// 3. Check if workspace is available
		const workspacePath = this.workspacePath
		if (!workspacePath) {
			this._stateManager.setSystemState("Standby", "No workspace folder open")
			return { requiresRestart }
		}

		// 4. CacheManager Initialization
		if (!this._cacheManager) {
			this._cacheManager = new CacheManager(this.context, this.workspacePath)
			await this._cacheManager.initialize()
		}

		// 4. Determine if Core Services Need Recreation
		const needsServiceRecreation = !this._serviceFactory || requiresRestart

		if (needsServiceRecreation) {
			// kilocode_change start: add additional logging
			try {
				await this._recreateServices()
			} catch (error) {
				// Log the error and set error state
				console.error("[CodeIndexManager] Failed to recreate services:", error)
				this._stateManager.setSystemState(
					"Error",
					`Failed to initialize: ${error instanceof Error ? error.message : String(error)}`,
				)
				// Re-throw to prevent further initialization
				throw error
			}
			// kilocode_change end
		}

		// 5. Handle Indexing Start/Restart
		// The enhanced vectorStore.initialize() in startIndexing() now handles dimension changes automatically
		// by detecting incompatible collections and recreating them, so we rely on that for dimension changes
		const shouldStartOrRestartIndexing =
			requiresRestart ||
			(needsServiceRecreation && (!this._orchestrator || this._orchestrator.state !== "Indexing"))

		if (shouldStartOrRestartIndexing) {
			this._orchestrator?.startIndexing() // This method is async, but we don't await it here
		}

		// kilocode_change start: Ensure path mapping for current workspace collection
		// This handles the case when the extension reloads and the current collection already exists
		// but doesn't have a path mapping stored (e.g., first time using multi-collection feature)
		await this._ensureCurrentWorkspacePathMapping()

		// Debug: Log all collection path mappings from global state
		const allPathMappings = this._configManager?.getAllCollectionWorkspacePaths(this.context) || {}
		console.log("[CodeIndexManager] ========== COLLECTION PATH MAPPINGS ==========")
		console.log("[CodeIndexManager] Total mappings:", Object.keys(allPathMappings).length)
		Object.entries(allPathMappings).forEach(([collection, path]) => {
			console.log(`[CodeIndexManager]   ${collection} -> ${path}`)
		})
		console.log("[CodeIndexManager] ==============================================")
		// kilocode_change end

		return { requiresRestart }
	}

	/**
	 * Reconnects to the vector store without a full re-scan.
	 * This is useful when the initial connection failed but we want to retry
	 * without clearing the existing index data.
	 */
	public async reconnect(): Promise<void> {
		if (!this.isFeatureEnabled) {
			return
		}

		// Check if we're in error state - reconnect is only valid from error state
		const currentStatus = this.getCurrentStatus()
		if (currentStatus.systemStatus !== "Error") {
			console.warn("[CodeIndexManager] Reconnect is only valid from Error state")
			return
		}

		// kilocode_change start: Ensure services are initialized before reconnecting
		if (!this._orchestrator) {
			console.warn("[CodeIndexManager] Cannot reconnect: orchestrator not initialized.")
			this._stateManager.setSystemState("Error", t("embeddings:orchestrator.indexingRequiresInitialization"))
			return
		}
		// kilocode_change end

		this.assertInitialized()
		await this._orchestrator!.reconnect()
	}

	/**
	 * Initiates the indexing process (initial scan and starts watcher).
	 * Automatically recovers from error state if needed before starting.
	 *
	 * @important This method should NEVER be awaited as it starts a long-running background process.
	 * The indexing will continue asynchronously and progress will be reported through events.
	 */
	public async startIndexing(): Promise<void> {
		if (!this.isFeatureEnabled) {
			return
		}

		// Check if we're in error state and recover if needed
		const currentStatus = this.getCurrentStatus()
		if (currentStatus.systemStatus === "Error") {
			await this.recoverFromError()

			// After recovery, we need to reinitialize since recoverFromError clears all services
			// This will be handled by the caller (webviewMessageHandler) checking isInitialized
			return
		}

		// kilocode_change start: Ensure services are initialized before starting indexing
		// If orchestrator is not initialized, we cannot start indexing
		if (!this._orchestrator) {
			console.warn(
				"[CodeIndexManager] Cannot start indexing: orchestrator not initialized. Call initialize() first.",
			)
			this._stateManager.setSystemState("Error", t("embeddings:orchestrator.indexingRequiresInitialization"))
			return
		}
		// kilocode_change end

		this.assertInitialized()
		await this._orchestrator!.startIndexing()
	}

	/**
	 * Stops the file watcher and potentially cleans up resources.
	 */
	public stopWatcher(): void {
		if (!this.isFeatureEnabled) {
			return
		}
		if (this._orchestrator) {
			this._orchestrator.stopWatcher()
		}
	}

	// kilocode_change start
	/**
	 * Cancel any active indexing activity immediately.
	 */
	public cancelIndexing(): void {
		if (!this.isFeatureEnabled) {
			return
		}
		if (this._orchestrator) {
			this._orchestrator.cancelIndexing()
		}
	}

	/**
	 * Updates the batch segment threshold for indexing operations
	 * @param newThreshold New batch segment threshold value
	 */
	public updateBatchSegmentThreshold(newThreshold: number): void {
		if (this._orchestrator) {
			this._orchestrator.updateBatchSegmentThreshold(newThreshold)
		}
	}
	// kilocode_change end

	/**
	 * Recovers from error state by clearing the error and resetting internal state.
	 * This allows the manager to be re-initialized after a recoverable error.
	 *
	 * This method clears all service instances (configManager, serviceFactory, orchestrator, searchService)
	 * to force a complete re-initialization on the next operation. This ensures a clean slate
	 * after recovering from errors such as network failures or configuration issues.
	 *
	 * @remarks
	 * - Safe to call even when not in error state (idempotent)
	 * - Does not restart indexing automatically - call initialize() after recovery
	 * - Service instances will be recreated on next initialize() call
	 * - Prevents race conditions from multiple concurrent recovery attempts
	 */
	public async recoverFromError(): Promise<void> {
		// Prevent race conditions from multiple rapid recovery attempts
		if (this._isRecoveringFromError) {
			return
		}

		this._isRecoveringFromError = true
		try {
			// Clear error state
			this._stateManager.setSystemState("Standby", "")
		} catch (error) {
			// Log error but continue with recovery - clearing service instances is more important
			console.error("Failed to clear error state during recovery:", error)
		} finally {
			// Force re-initialization by clearing service instances
			// This ensures a clean slate even if state update failed
			this._configManager = undefined
			this._serviceFactory = undefined
			this._orchestrator = undefined
			this._searchService = undefined

			// Reset the flag after recovery is complete
			this._isRecoveringFromError = false
		}
	}

	/**
	 * Cleans up the manager instance.
	 */
	public dispose(): void {
		if (this._orchestrator) {
			this.stopWatcher()
		}
		this._stateManager.dispose()
	}

	/**
	 * Clears all index data by stopping the watcher, clearing the Qdrant collection,
	 * and deleting the cache file.
	 */
	public async clearIndexData(): Promise<void> {
		if (!this.isFeatureEnabled) {
			return
		}
		this.assertInitialized()
		await this._orchestrator!.clearIndexData()
		await this._cacheManager!.clearCacheFile()
	}

	// kilocode_change start
	public clearErrorState(): void {
		this._stateManager.setSystemState("Standby", "")
	}
	// kilocode_change end

	// --- Private Helpers ---

	public getCurrentStatus() {
		const status = this._stateManager.getCurrentStatus()
		return {
			...status,
			workspacePath: this.workspacePath,
		}
	}

	public async searchIndex(query: string, directoryPrefix?: string): Promise<VectorStoreSearchResult[]> {
		if (!this.isFeatureEnabled) {
			return []
		}
		this.assertInitialized()
		return this._searchService!.searchIndex(query, directoryPrefix)
	}

	// kilocode_change start: Multi-collection search support
	/**
	 * Searches multiple collections and merges results.
	 * This method supports searching across multiple Qdrant collections.
	 * @param context VSCode extension context for accessing workspace configuration
	 * @param query The search query
	 * @param directoryPrefix Optional directory path to filter results by
	 * @returns Array of search results from all enabled collections
	 */
	public async searchMultipleCollections(
		context: vscode.ExtensionContext,
		query: string,
		directoryPrefix?: string,
	): Promise<VectorStoreSearchResult[]> {
		if (!this.isFeatureEnabled) {
			console.log("[CodeIndexManager] Feature is disabled, returning empty results")
			return []
		}
		this.assertInitialized()

		// Get the current workspace collection name from vector store (always included)
		const vectorStore = this._searchService?.getVectorStore?.()
		const workspaceCollection =
			vectorStore && "getCollectionName" in vectorStore ? (vectorStore as any).getCollectionName() : undefined
		console.log(`[CodeIndexManager] Current workspace collection: ${workspaceCollection}`)

		// Get additional enabled collections from config
		const additionalCollections = this._configManager?.getEnabledCollections(context) || []
		console.log(`[CodeIndexManager] Additional enabled collections:`, additionalCollections)

		// Combine: workspace collection + additional collections
		// Use Set to avoid duplicates if workspace collection is also in additional collections
		const allCollections = [...new Set([workspaceCollection, ...additionalCollections])].filter(Boolean) as string[]
		console.log(`[CodeIndexManager] Combined collections to search:`, allCollections)

		if (allCollections.length === 0) {
			console.log("[CodeIndexManager] No collections available, falling back to single collection search")
			return this._searchService!.searchIndex(query, directoryPrefix)
		}

		// Get collection path mappings for resolving absolute paths
		const pathMappings = this._configManager?.getAllCollectionWorkspacePaths(context) || {}
		console.log(`[CodeIndexManager] Collection path mappings:`, pathMappings)

		// Always use multi-collection search to ensure we search all relevant collections
		// This includes the current workspace collection plus any additional selected collections
		console.log(
			`[CodeIndexManager] Performing multi-collection search across ${allCollections.length} collection(s): ${allCollections.join(", ")}`,
		)
		return this._searchService!.searchMultipleCollections(
			context,
			query,
			allCollections,
			directoryPrefix,
			pathMappings,
		)
	}
	// kilocode_change end

	/**
	 * Private helper method to recreate services with current configuration.
	 * Used by both initialize() and handleSettingsChange().
	 */
	private async _recreateServices(): Promise<void> {
		// Stop watcher if it exists
		if (this._orchestrator) {
			this.stopWatcher()
		}
		// Clear existing services to ensure clean state
		this._orchestrator = undefined
		this._searchService = undefined

		// (Re)Initialize service factory
		this._serviceFactory = new CodeIndexServiceFactory(
			this._configManager!,
			this.workspacePath,
			this._cacheManager!,
		)

		const ignoreInstance = ignore()
		const workspacePath = this.workspacePath

		if (!workspacePath) {
			this._stateManager.setSystemState("Standby", "")
			return
		}

		// Create .gitignore instance
		const ignorePath = path.join(workspacePath, ".gitignore")
		try {
			const content = await fs.readFile(ignorePath, "utf8")
			ignoreInstance.add(content)
			ignoreInstance.add(".gitignore")
		} catch (error) {
			// Should never happen: reading file failed even though it exists
			console.error("Unexpected error loading .gitignore:", error)
			TelemetryService.instance.captureEvent(TelemetryEventName.CODE_INDEX_ERROR, {
				error: error instanceof Error ? error.message : String(error),
				stack: error instanceof Error ? error.stack : undefined,
				location: "_recreateServices",
			})
		}

		// Create RooIgnoreController instance
		const rooIgnoreController = new RooIgnoreController(workspacePath)
		await rooIgnoreController.initialize()

		// (Re)Create shared service instances
		const { embedder, vectorStore, scanner, fileWatcher } = this._serviceFactory.createServices(
			this.context,
			this._cacheManager!,
			ignoreInstance,
			rooIgnoreController,
		)

		// kilocode_change start: Handle Kilo org mode (no embedder/vector store validation needed)
		const isKiloOrgMode = this._configManager!.isKiloOrgMode

		if (!isKiloOrgMode) {
			// Only validate the embedder if it matches the currently configured provider
			const config = this._configManager!.getConfig()
			const shouldValidate = embedder && embedder.embedderInfo.name === config.embedderProvider

			if (shouldValidate) {
				const validationResult = await this._serviceFactory.validateEmbedder(embedder)
				if (!validationResult.valid) {
					const errorMessage = validationResult.error || "Embedder configuration validation failed"
					this._stateManager.setSystemState("Error", errorMessage)
					throw new Error(errorMessage)
				}
			}
		}
		// kilocode_change end

		// (Re)Initialize orchestrator
		this._orchestrator = new CodeIndexOrchestrator(
			this._configManager!,
			this._stateManager,
			this.workspacePath,
			this._cacheManager!,
			vectorStore,
			scanner,
			fileWatcher,
		)

		// kilocode_change start: Always create search service (it handles both local and Kilo org mode)
		// In Kilo org mode, embedder and vectorStore ill be null, but search service handles this
		this._searchService = new CodeIndexSearchService(
			this._configManager!,
			this._stateManager,
			embedder,
			vectorStore,
		)
		// kilocode_change end

		// kilocode_change start: Initialize collection manager for multi-collection support
		// This is needed to fetch available collections and infer their paths
		if (!this._collectionManager && vectorStore && "getClient" in vectorStore) {
			const qdrantClient = (vectorStore as any).getClient()
			if (qdrantClient) {
				this._collectionManager = new QdrantCollectionManager(
					qdrantClient,
					this.context,
					(vectorStore as any).getCollectionName?.() || this.workspacePath,
				)
			}
		}
		// kilocode_change end

		// Clear any error state after successful recwreation
		this._stateManager.setSystemState("Standby", "")
	}

	/**
	 * Handle code index settings changes.
	 * This method should be called when code index settings are updated
	 * to ensure the CodeIndexConfigManager picks up the new configuration.
	 * If the configuration changes require a restart, the service will be restarted.
	 */
	public async handleSettingsChange(): Promise<void> {
		if (this._configManager) {
			const { requiresRestart } = await this._configManager.loadConfiguration()

			const isFeatureEnabled = this.isFeatureEnabled
			const isFeatureConfigured = this.isFeatureConfigured

			// If feature is disabled, stop the service
			if (!isFeatureEnabled) {
				// Stop the orchestrator if it exists
				if (this._orchestrator) {
					this._orchestrator.stopWatcher()
				}
				// Set state to indicate service is disabled
				this._stateManager.setSystemState("Standby", "Code indexing is disabled")
				return
			}

			if (requiresRestart && isFeatureEnabled && isFeatureConfigured) {
				try {
					// Ensure cacheManager is initialized before recreating services
					if (!this._cacheManager) {
						this._cacheManager = new CacheManager(this.context, this.workspacePath)
						await this._cacheManager.initialize()
					}

					// Recreate services with new configuration
					await this._recreateServices()
				} catch (error) {
					// Error state already set in _recreateServices
					console.error("Failed to recreate services:", error)
					TelemetryService.instance.captureEvent(TelemetryEventName.CODE_INDEX_ERROR, {
						error: error instanceof Error ? error.message : String(error),
						stack: error instanceof Error ? error.stack : undefined,
						location: "handleSettingsChange",
					})
					// Re-throw the error so the caller knows validation failed
					throw error
				}
			}
		}
	}

	// kilocode_change start: Multi-collection support
	/**
	 * Gets the config manager instance
	 * @returns The config manager or undefined if not initialized
	 */
	public getConfigManager(): CodeIndexConfigManager | undefined {
		return this._configManager
	}

	/**
	 * Gets the vector store instance from the search service
	 * @returns The vector store or undefined if not initialized
	 */
	public getVectorStore(): IVectorStore | undefined {
		// Access the vector store from the service factory if services are created
		if (this._serviceFactory) {
			// The vector store is created by the service factory and used by search service
			// We need to access it through the search service or recreate it
			return this._searchService?.getVectorStore?.()
		}
		return undefined
	}

	/**
	 * Ensures path mapping exists for the current workspace's collection.
	 * This is called during initialization to handle the case when:
	 * 1. The extension reloads (e.g., VS Code restart)
	 * 2. The collection already exists but doesn't have a path mapping stored
	 * 3. First time using multi-collection feature with existing collections
	 *
	 * This method checks the current workspace collection and sets its path mapping
	 * to the current workspace path if no mapping exists.
	 */
	private async _ensureCurrentWorkspacePathMapping(): Promise<void> {
		try {
			// Only proceed if feature is enabled and we have required services
			if (!this.isFeatureEnabled || !this._configManager) {
				return
			}

			// Get the current workspace collection name
			const vectorStore = this._searchService?.getVectorStore?.()
			const currentCollectionName =
				vectorStore && "getCollectionName" in vectorStore ? (vectorStore as any).getCollectionName() : undefined

			if (!currentCollectionName) {
				console.log("[CodeIndexManager] No current collection name available, skipping path mapping")
				return
			}

			// Check if this collection already has a path mapping
			const existingPath = this._configManager.getCollectionWorkspacePath(this.context, currentCollectionName)
			if (existingPath) {
				console.log(
					`[CodeIndexManager] Collection ${currentCollectionName} already has path mapping: ${existingPath}`,
				)
				return
			}

			// No path mapping exists, set it to the current workspace path
			console.log(
				`[CodeIndexManager] Setting path mapping for collection ${currentCollectionName} to current workspace: ${this.workspacePath}`,
			)
			await this._configManager.setCollectionWorkspacePath(
				this.context,
				currentCollectionName,
				this.workspacePath,
			)
			console.log(`[CodeIndexManager] Successfully set path mapping for collection ${currentCollectionName}`)
		} catch (error) {
			// Log but don't throw - this is a best-effort operation
			console.warn("[CodeIndexManager] Failed to ensure path mapping for current workspace collection:", error)
		}
	}

	/**
	 * Infers the workspace path for a collection by querying its data
	 * @param collectionName Name of the collection
	 * @returns The inferred workspace path or undefined
	 * @deprecated This method is no longer used. Path mappings should be set when the workspace is opened.
	 */
	public async inferCollectionWorkspacePath(collectionName: string): Promise<string | undefined> {
		try {
			// Get a sample point from the collection to extract workspace path
			const vectorStore = this._searchService?.getVectorStore?.()
			if (!vectorStore || !("client" in vectorStore)) {
				console.log(`[CodeIndexManager] Cannot infer path: vectorStore not available or no client`)
				return undefined
			}

			const client = (vectorStore as any).client
			if (!client) {
				console.log(`[CodeIndexManager] Cannot infer path: client is null`)
				return undefined
			}

			// Scroll to get a sample point
			console.log(`[CodeIndexManager] Scrolling collection ${collectionName} to get sample point...`)
			const scrollResult = await client.scroll(collectionName, {
				limit: 1,
				with_payload: true,
				with_vector: false,
			})

			if (scrollResult.points.length === 0) {
				console.log(`[CodeIndexManager] No points found in collection ${collectionName}`)
				return undefined
			}

			const point = scrollResult.points[0]
			console.log(
				`[CodeIndexManager] Got point from collection ${collectionName}:`,
				JSON.stringify(point.payload, null, 2),
			)

			// Try to get _workspacePath from payload
			const workspacePath = point.payload?._workspacePath as string | undefined
			if (workspacePath) {
				console.log(`[CodeIndexManager] Found _workspacePath in collection ${collectionName}: ${workspacePath}`)
				return workspacePath
			}

			// Fallback: try to infer from filePath
			const filePath = point.payload?.filePath as string | undefined
			if (filePath) {
				// If filePath contains the collection name pattern, try to extract workspace path
				// This is a best-effort approach for old collections without _workspacePath
				console.log(`[CodeIndexManager] No _workspacePath found, but found filePath: ${filePath}`)

				// For now, we can't reliably infer the workspace path from filePath alone
				// because the filePath in the payload is relative to the workspace
				console.log(`[CodeIndexManager] Cannot reliably infer workspace path from filePath for old collection`)
			}

			console.log(`[CodeIndexManager] No _workspacePath found in collection ${collectionName} payload`)
			return undefined
		} catch (error) {
			console.warn(`[CodeIndexManager] Failed to infer workspace path for collection ${collectionName}:`, error)
			return undefined
		}
	}
	// kilocode_change end
}
