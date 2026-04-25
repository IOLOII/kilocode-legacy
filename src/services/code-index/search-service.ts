import * as vscode from "vscode"
import * as path from "path"
import { VectorStoreSearchResult } from "./interfaces"
import { IEmbedder } from "./interfaces/embedder"
import { IVectorStore } from "./interfaces/vector-store"
import { CodeIndexConfigManager } from "./config-manager"
import { CodeIndexStateManager } from "./state-manager"
import { TelemetryService } from "@roo-code/telemetry"
import { TelemetryEventName } from "@roo-code/types"
import { QdrantVectorStore } from "./vector-store/qdrant-client"

/**
 * Service responsible for searching the code index.
 */
export class CodeIndexSearchService {
	constructor(
		private readonly configManager: CodeIndexConfigManager,
		private readonly stateManager: CodeIndexStateManager,
		private readonly embedder: IEmbedder,
		private readonly vectorStore: IVectorStore,
	) {}

	/**
	 * Searches the code index for relevant content.
	 * @param query The search query
	 * @param limit Maximum number of results to return
	 * @param directoryPrefix Optional directory path to filter results by
	 * @returns Array of search results
	 * @throws Error if the service is not properly configured or ready
	 */
	public async searchIndex(query: string, directoryPrefix?: string): Promise<VectorStoreSearchResult[]> {
		if (!this.configManager.isFeatureEnabled || !this.configManager.isFeatureConfigured) {
			throw new Error("Code index feature is disabled or not configured.")
		}

		const minScore = this.configManager.currentSearchMinScore
		const maxResults = this.configManager.currentSearchMaxResults

		const currentState = this.stateManager.getCurrentStatus().systemStatus
		if (currentState !== "Indexed" && currentState !== "Indexing") {
			// Allow search during Indexing too
			throw new Error(`Code index is not ready for search. Current state: ${currentState}`)
		}

		try {
			// Generate embedding for query
			const embeddingResponse = await this.embedder.createEmbeddings([query])
			const vector = embeddingResponse?.embeddings[0]
			if (!vector) {
				throw new Error("Failed to generate embedding for query.")
			}

			// Handle directory prefix
			let normalizedPrefix: string | undefined = undefined
			if (directoryPrefix) {
				normalizedPrefix = path.normalize(directoryPrefix)
			}

			// Perform search
			const results = await this.vectorStore.search(vector, normalizedPrefix, minScore, maxResults)
			return results
		} catch (error) {
			console.error("[CodeIndexSearchService] Error during search:", error)
			this.stateManager.setSystemState("Error", `Search failed: ${(error as Error).message}`)

			// Capture telemetry for the error
			TelemetryService.instance.captureEvent(TelemetryEventName.CODE_INDEX_ERROR, {
				error: (error as Error).message,
				stack: (error as Error).stack,
				location: "searchIndex",
			})

			throw error // Re-throw the error after setting state
		}
	}

	/**
	 * Searches multiple collections and merges results.
	 * This method supports searching across multiple Qdrant collections.
	 * @param context VSCode extension context for accessing workspace configuration
	 * @param query The search query
	 * @param collectionNames Array of collection names to search
	 * @param directoryPrefix Optional directory path to filter results by
	 * @param collectionPathMappings Optional mapping of collection names to their workspace paths
	 * @returns Array of search results from all collections with resolved absolute paths
	 * @throws Error if the service is not properly configured or ready
	 */
	public async searchMultipleCollections(
		context: vscode.ExtensionContext,
		query: string,
		collectionNames: string[],
		directoryPrefix?: string,
		collectionPathMappings?: Record<string, string>,
	): Promise<VectorStoreSearchResult[]> {
		console.log(
			`[CodeIndexSearchService] searchMultipleCollections called with query: "${query}", collections: [${collectionNames.join(", ")}]`,
		)
		console.log(`[CodeIndexSearchService] Collection path mappings:`, collectionPathMappings)

		if (!this.configManager.isFeatureEnabled || !this.configManager.isFeatureConfigured) {
			console.log(
				`[CodeIndexSearchService] Feature not enabled or configured. Enabled: ${this.configManager.isFeatureEnabled}, Configured: ${this.configManager.isFeatureConfigured}`,
			)
			throw new Error("Code index feature is disabled or not configured.")
		}

		if (!collectionNames || collectionNames.length === 0) {
			console.log("[CodeIndexSearchService] No collections specified for search")
			throw new Error("No collections specified for search.")
		}

		// Check if vectorStore supports multi-collection search
		if (!(this.vectorStore instanceof QdrantVectorStore)) {
			// Fall back to single collection search if not Qdrant
			console.warn(
				"[CodeIndexSearchService] Vector store does not support multi-collection search, using single collection",
			)
			return this.searchIndex(query, directoryPrefix)
		}

		const minScore = this.configManager.currentSearchMinScore
		const maxResults = this.configManager.currentSearchMaxResults
		console.log(`[CodeIndexSearchService] Search config - minScore: ${minScore}, maxResults: ${maxResults}`)

		const currentState = this.stateManager.getCurrentStatus().systemStatus
		console.log(`[CodeIndexSearchService] Current state: ${currentState}`)
		if (currentState !== "Indexed" && currentState !== "Indexing") {
			throw new Error(`Code index is not ready for search. Current state: ${currentState}`)
		}

		try {
			// Generate embedding for query
			console.log("[CodeIndexSearchService] Generating embedding for query...")
			const embeddingResponse = await this.embedder.createEmbeddings([query])
			const vector = embeddingResponse?.embeddings[0]
			if (!vector) {
				throw new Error("Failed to generate embedding for query.")
			}
			console.log(`[CodeIndexSearchService] Embedding generated, vector length: ${vector.length}`)

			// Handle directory prefix
			let normalizedPrefix: string | undefined = undefined
			if (directoryPrefix) {
				normalizedPrefix = path.normalize(directoryPrefix)
				console.log(`[CodeIndexSearchService] Normalized directory prefix: ${normalizedPrefix}`)
			}

			// Perform multi-collection search
			console.log(`[CodeIndexSearchService] Calling QdrantVectorStore.searchMultipleCollections...`)
			console.log(
				`[CodeIndexSearchService] Passing collectionPathMappings:`,
				JSON.stringify(collectionPathMappings, null, 2),
			)
			const qdrantStore = this.vectorStore as QdrantVectorStore
			const results = await qdrantStore.searchMultipleCollections(
				vector,
				collectionNames,
				normalizedPrefix,
				minScore,
				maxResults,
				collectionPathMappings,
			)

			// Resolve absolute paths for results from all collections
			console.log(`[CodeIndexSearchService] Resolving paths for ${results.length} results...`)

			const resolvedResults = results.map((result, index) => {
				const originalFilePath = result.payload?.filePath
				const collectionName = (result as any)._collectionName as string | undefined
				const collectionBasePath = (result as any)._collectionBasePath as string | undefined
				const originalRelativePath = (result as any)._originalRelativePath as string | undefined

				console.log(
					`[CodeIndexSearchService] Result ${index}: collection="${collectionName}", basePath="${collectionBasePath}", originalPath="${originalRelativePath}"`,
				)

				if (collectionBasePath && originalRelativePath && originalFilePath) {
					// Resolve the relative path to absolute path
					const absolutePath = path.resolve(collectionBasePath, originalRelativePath)
					console.log(
						`[CodeIndexSearchService] Result ${index}: Resolved "${originalRelativePath}" -> "${absolutePath}"`,
					)

					// Build new payload with absolute path and metadata
					const originalPayload = result.payload!
					return {
						...result,
						payload: {
							filePath: absolutePath,
							codeChunk: originalPayload.codeChunk,
							startLine: originalPayload.startLine,
							endLine: originalPayload.endLine,
							_originalRelativePath: originalRelativePath,
							_collectionBasePath: collectionBasePath,
							_collectionName: collectionName,
							// Preserve any additional fields
							...Object.fromEntries(
								Object.entries(originalPayload).filter(
									([key]) => !["filePath", "codeChunk", "startLine", "endLine"].includes(key),
								),
							),
						},
					}
				} else {
					console.log(`[CodeIndexSearchService] Result ${index}: Missing metadata, returning as-is`)
				}
				return result
			})

			console.log(`[CodeIndexSearchService] Path resolution complete. Sample results:`)
			resolvedResults.slice(0, 3).forEach((r, i) => {
				console.log(`[CodeIndexSearchService]   Result ${i}: filePath = "${r.payload?.filePath}"`)
			})

			console.log(
				`[CodeIndexSearchService] Multi-collection search completed: ${collectionNames.length} collections, ${resolvedResults.length} results`,
			)

			return resolvedResults
		} catch (error) {
			console.error("[CodeIndexSearchService] Error during multi-collection search:", error)
			this.stateManager.setSystemState("Error", `Multi-collection search failed: ${(error as Error).message}`)

			// Capture telemetry for the error
			TelemetryService.instance.captureEvent(TelemetryEventName.CODE_INDEX_ERROR, {
				error: (error as Error).message,
				stack: (error as Error).stack,
				location: "searchMultipleCollections",
			})

			throw error
		}
	}

	/**
	 * Gets the vector store instance
	 * @returns The vector store or undefined if not available
	 */
	public getVectorStore(): IVectorStore | undefined {
		return this.vectorStore
	}
}
