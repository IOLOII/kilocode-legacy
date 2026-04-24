import { QdrantClient, Schemas } from "@qdrant/js-client-rest"
import { createHash } from "crypto"
import * as path from "path"
import { v5 as uuidv5 } from "uuid"
import * as vscode from "vscode"
import { IVectorStore } from "../interfaces/vector-store"
import { Payload, VectorStoreSearchResult } from "../interfaces"
import { DEFAULT_MAX_SEARCH_RESULTS, DEFAULT_SEARCH_MIN_SCORE, QDRANT_CODE_BLOCK_NAMESPACE } from "../constants"
import { t } from "../../../i18n"

/**
 * Qdrant implementation of the vector store interface
 */
export class QdrantVectorStore implements IVectorStore {
	private readonly vectorSize!: number
	private readonly DISTANCE_METRIC = "Cosine"

	private client: QdrantClient
	private readonly collectionName: string
	private readonly qdrantUrl: string = "http://localhost:6333"
	private readonly workspacePath: string

	/**
	 * Creates a new Qdrant vector store
	 * @param workspacePath Path to the workspace
	 * @param url Optional URL to the Qdrant server
	 */
	constructor(workspacePath: string, url: string, vectorSize: number, apiKey?: string) {
		// Parse the URL to determine the appropriate QdrantClient configuration
		const parsedUrl = this.parseQdrantUrl(url)

		// Store the resolved URL for our property
		this.qdrantUrl = parsedUrl
		this.workspacePath = workspacePath

		try {
			const urlObj = new URL(parsedUrl)

			// Always use host-based configuration with explicit ports to avoid QdrantClient defaults
			let port: number
			let useHttps: boolean

			if (urlObj.port) {
				// Explicit port specified - use it and determine protocol
				port = Number(urlObj.port)
				useHttps = urlObj.protocol === "https:"
			} else {
				// No explicit port - use protocol defaults
				if (urlObj.protocol === "https:") {
					port = 443
					useHttps = true
				} else {
					// http: or other protocols default to port 80
					port = 80
					useHttps = false
				}
			}

			this.client = new QdrantClient({
				host: urlObj.hostname,
				https: useHttps,
				port: port,
				prefix: urlObj.pathname === "/" ? undefined : urlObj.pathname.replace(/\/+$/, ""),
				apiKey,
				headers: {
					"User-Agent": "Kilo-Code",
				},
			})
		} catch (urlError) {
			// If URL parsing fails, fall back to URL-based config
			// Note: This fallback won't correctly handle prefixes, but it's a last resort for malformed URLs.
			this.client = new QdrantClient({
				url: parsedUrl,
				apiKey,
				headers: {
					"User-Agent": "Kilo-Code",
				},
			})
		}

		// Generate collection name from workspace path
		// Format: ws-<project-name>-<hash-last-4-chars>
		// Example: ws-kilocode-legacy-05ee
		this.vectorSize = vectorSize
		this.collectionName = this.generateCollectionName(workspacePath)
	}

	/**
	 * Generates a collection name from workspace path
	 * Format: ws-<project-name>-<hash-last-4-chars>
	 * Example: /Users/ioloii/Desktop/repos/kilocode-legacy -> ws-kilocode-legacy-05ee
	 * @param workspacePath Path to the workspace
	 * @returns Collection name
	 */
	private generateCollectionName(workspacePath: string): string {
		const hash = createHash("sha256").update(workspacePath).digest("hex")
		const hashSuffix = hash.substring(hash.length - 4)

		// Extract project name from workspace path
		const projectName = path
			.basename(workspacePath)
			// Sanitize project name: replace non-alphanumeric characters with hyphens
			.replace(/[^a-zA-Z0-9]/g, "-")
			// Remove consecutive hyphens
			.replace(/-+/g, "-")
			// Remove leading/trailing hyphens
			.replace(/^-|-$/g, "")
			// Convert to lowercase
			.toLowerCase()

		return `ws-${projectName}-${hashSuffix}`
	}

	/**
	 * Generates the old-style collection name for migration purposes
	 * Format: ws-<hash-first-16-chars>
	 * @param workspacePath Path to the workspace
	 * @returns Old-style collection name
	 */
	private generateOldCollectionName(workspacePath: string): string {
		const hash = createHash("sha256").update(workspacePath).digest("hex")
		return `ws-${hash.substring(0, 16)}`
	}

	/**
	 * Parses and normalizes Qdrant server URLs to handle various input formats
	 * @param url Raw URL input from user
	 * @returns Properly formatted URL for QdrantClient
	 */
	private parseQdrantUrl(url: string | undefined): string {
		// Handle undefined/null/empty cases
		if (!url || url.trim() === "") {
			return "http://localhost:6333"
		}

		const trimmedUrl = url.trim()

		// Check if it starts with a protocol
		if (!trimmedUrl.startsWith("http://") && !trimmedUrl.startsWith("https://") && !trimmedUrl.includes("://")) {
			// No protocol - treat as hostname
			return this.parseHostname(trimmedUrl)
		}

		try {
			// Attempt to parse as complete URL - return as-is, let constructor handle ports
			const parsedUrl = new URL(trimmedUrl)
			return trimmedUrl
		} catch {
			// Failed to parse as URL - treat as hostname
			return this.parseHostname(trimmedUrl)
		}
	}

	/**
	 * Handles hostname-only inputs
	 * @param hostname Raw hostname input
	 * @returns Properly formatted URL with http:// prefix
	 */
	private parseHostname(hostname: string): string {
		if (hostname.includes(":")) {
			// Has port - add http:// prefix if missing
			return hostname.startsWith("http") ? hostname : `http://${hostname}`
		} else {
			// No port - add http:// prefix without port (let constructor handle port assignment)
			return `http://${hostname}`
		}
	}

	private async getCollectionInfo(): Promise<Schemas["CollectionInfo"] | null> {
		try {
			const collectionInfo = await this.client.getCollection(this.collectionName)
			return collectionInfo
		} catch (error: unknown) {
			if (error instanceof Error) {
				console.warn(
					`[QdrantVectorStore] Warning during getCollectionInfo for "${this.collectionName}". Collection may not exist or another error occurred:`,
					error.message,
				)
			}
			return null
		}
	}

	/**
	 * Initializes the vector store
	 * @returns Promise resolving to boolean indicating if a new collection was created
	 */
	async initialize(): Promise<boolean> {
		let created = false
		try {
			// Check if new-style collection exists
			let collectionInfo = await this.getCollectionInfo()

			// If new collection doesn't exist, check for old-style collection and migrate
			if (collectionInfo === null) {
				const oldCollectionName = this.generateOldCollectionName(this.workspacePath)
				try {
					const oldCollectionInfo = await this.client.getCollection(oldCollectionName)
					if (oldCollectionInfo) {
						console.log(
							`[QdrantVectorStore] Found old collection "${oldCollectionName}", migrating to "${this.collectionName}"...`,
						)
						await this.migrateCollection(oldCollectionName, this.collectionName)
						collectionInfo = await this.getCollectionInfo()
						console.log(
							`[QdrantVectorStore] Successfully migrated collection from "${oldCollectionName}" to "${this.collectionName}"`,
						)
					}
				} catch {
					// Old collection doesn't exist, continue to create new one
				}
			}

			if (collectionInfo === null) {
				// Collection info not retrieved (assume not found or inaccessible), create it
				await this.client.createCollection(this.collectionName, {
					vectors: {
						size: this.vectorSize,
						distance: this.DISTANCE_METRIC,
						on_disk: true,
					},
					hnsw_config: {
						m: 64,
						ef_construct: 512,
						on_disk: true,
					},
				})
				created = true
			} else {
				// Collection exists, check vector size
				const vectorsConfig = collectionInfo.config?.params?.vectors
				let existingVectorSize: number

				if (typeof vectorsConfig === "number") {
					existingVectorSize = vectorsConfig
				} else if (
					vectorsConfig &&
					typeof vectorsConfig === "object" &&
					"size" in vectorsConfig &&
					typeof vectorsConfig.size === "number"
				) {
					existingVectorSize = vectorsConfig.size
				} else {
					existingVectorSize = 0 // Fallback for unknown configuration
				}

				if (existingVectorSize === this.vectorSize) {
					created = false // Exists and correct
				} else {
					// Exists but wrong vector size, recreate with enhanced error handling
					created = await this._recreateCollectionWithNewDimension(existingVectorSize)
				}
			}

			// Create payload indexes
			await this._createPayloadIndexes()
			return created
		} catch (error: any) {
			const errorMessage = error?.message || error
			console.error(
				`[QdrantVectorStore] Failed to initialize Qdrant collection "${this.collectionName}":`,
				errorMessage,
			)

			// If this is already a vector dimension mismatch error (identified by cause), re-throw it as-is
			if (error instanceof Error && error.cause !== undefined) {
				throw error
			}

			// Otherwise, provide a more user-friendly error message that includes the original error
			throw new Error(
				t("embeddings:vectorStore.qdrantConnectionFailed", { qdrantUrl: this.qdrantUrl, errorMessage }),
			)
		}
	}

	/**
	 * Migrates a collection from old name to new name
	 * This creates a new collection with the same configuration and copies all data
	 * @param oldName Old collection name
	 * @param newName New collection name
	 */
	private async migrateCollection(oldName: string, newName: string): Promise<void> {
		await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: `Migrating Qdrant collection "${oldName}" → "${newName}"`,
				cancellable: false,
			},
			async (progress) => {
				try {
					progress.report({ message: "Getting collection info...", increment: 0 })

					// Get old collection info
					const oldCollectionInfo = await this.client.getCollection(oldName)
					const vectorsConfig = oldCollectionInfo.config?.params?.vectors

					let vectorSize: number
					if (typeof vectorsConfig === "number") {
						vectorSize = vectorsConfig
					} else if (
						vectorsConfig &&
						typeof vectorsConfig === "object" &&
						"size" in vectorsConfig &&
						typeof vectorsConfig.size === "number"
					) {
						vectorSize = vectorsConfig.size
					} else {
						vectorSize = this.vectorSize
					}

					progress.report({ message: "Creating new collection...", increment: 10 })

					// Create new collection with same configuration
					await this.client.createCollection(newName, {
						vectors: {
							size: vectorSize,
							distance: this.DISTANCE_METRIC,
							on_disk: true,
						},
						hnsw_config: {
							m: 64,
							ef_construct: 512,
							on_disk: true,
						},
					})

					// Copy all points from old collection to new collection
					// Use scroll to get all points
					let offset: string | number | undefined = undefined
					const batchSize = 100
					let totalMigrated = 0

					progress.report({ message: "Copying data...", increment: 20 })

					while (true) {
						const scrollResult = await this.client.scroll(oldName, {
							limit: batchSize,
							offset,
							with_payload: true,
							with_vector: true,
						})

						if (scrollResult.points.length === 0) {
							break
						}

						// Upsert points to new collection
						await this.client.upsert(newName, {
							points: scrollResult.points.map((point) => ({
								id: point.id,
								vector: point.vector as number[],
								payload: point.payload,
							})),
							wait: true,
						})

						totalMigrated += scrollResult.points.length
						progress.report({ message: `Copied ${totalMigrated} points...` })

						if (!scrollResult.next_page_offset) {
							break
						}
						offset = scrollResult.next_page_offset as string | number | undefined
					}

					progress.report({ message: "Creating indexes...", increment: 60 })

					// Create payload indexes in new collection
					try {
						await this.client.createPayloadIndex(newName, {
							field_name: "type",
							field_schema: "keyword",
						})
					} catch {
						// Index may already exist, ignore
					}

					for (let i = 0; i <= 4; i++) {
						try {
							await this.client.createPayloadIndex(newName, {
								field_name: `pathSegments.${i}`,
								field_schema: "keyword",
							})
						} catch {
							// Index may already exist, ignore
						}
					}

					progress.report({ message: "Cleaning up old collection...", increment: 90 })

					// Delete old collection after successful migration
					await this.client.deleteCollection(oldName)

					progress.report({ message: "Migration complete!", increment: 100 })
				} catch (error) {
					console.error(
						`[QdrantVectorStore] Failed to migrate collection from "${oldName}" to "${newName}":`,
						error,
					)
					throw error
				}
			},
		)
	}

	/**
	 * Recreates the collection with a new vector dimension, handling failures gracefully.
	 * @param existingVectorSize The current vector size of the existing collection
	 * @returns Promise resolving to boolean indicating if a new collection was created
	 */
	private async _recreateCollectionWithNewDimension(existingVectorSize: number): Promise<boolean> {
		console.warn(
			`[QdrantVectorStore] Collection ${this.collectionName} exists with vector size ${existingVectorSize}, but expected ${this.vectorSize}. Recreating collection.`,
		)

		let deletionSucceeded = false
		let recreationAttempted = false

		try {
			// Step 1: Attempt to delete the existing collection
			console.log(`[QdrantVectorStore] Deleting existing collection ${this.collectionName}...`)
			await this.client.deleteCollection(this.collectionName)
			deletionSucceeded = true
			console.log(`[QdrantVectorStore] Successfully deleted collection ${this.collectionName}`)

			// Step 2: Wait a brief moment to ensure deletion is processed
			await new Promise((resolve) => setTimeout(resolve, 100))

			// Step 3: Verify the collection is actually deleted
			const verificationInfo = await this.getCollectionInfo()
			if (verificationInfo !== null) {
				throw new Error("Collection still exists after deletion attempt")
			}

			// Step 4: Create the new collection with correct dimensions
			console.log(
				`[QdrantVectorStore] Creating new collection ${this.collectionName} with vector size ${this.vectorSize}...`,
			)
			recreationAttempted = true
			await this.client.createCollection(this.collectionName, {
				vectors: {
					size: this.vectorSize,
					distance: this.DISTANCE_METRIC,
					on_disk: true,
				},
				hnsw_config: {
					m: 64,
					ef_construct: 512,
					on_disk: true,
				},
			})
			console.log(`[QdrantVectorStore] Successfully created new collection ${this.collectionName}`)
			return true
		} catch (recreationError) {
			const errorMessage = recreationError instanceof Error ? recreationError.message : String(recreationError)

			// Provide detailed error context based on what stage failed
			let contextualErrorMessage: string
			if (!deletionSucceeded) {
				contextualErrorMessage = `Failed to delete existing collection with vector size ${existingVectorSize}. ${errorMessage}`
			} else if (!recreationAttempted) {
				contextualErrorMessage = `Deleted existing collection but failed verification step. ${errorMessage}`
			} else {
				contextualErrorMessage = `Deleted existing collection but failed to create new collection with vector size ${this.vectorSize}. ${errorMessage}`
			}

			console.error(
				`[QdrantVectorStore] CRITICAL: Failed to recreate collection ${this.collectionName} for dimension change (${existingVectorSize} -> ${this.vectorSize}). ${contextualErrorMessage}`,
			)

			// Create a comprehensive error message for the user
			const dimensionMismatchError = new Error(
				t("embeddings:vectorStore.vectorDimensionMismatch", {
					errorMessage: contextualErrorMessage,
				}),
			)

			// Preserve the original error context
			dimensionMismatchError.cause = recreationError
			throw dimensionMismatchError
		}
	}

	/**
	 * Creates payload indexes for the collection, handling errors gracefully.
	 */
	private async _createPayloadIndexes(): Promise<void> {
		// Create index for the 'type' field to enable metadata filtering
		try {
			await this.client.createPayloadIndex(this.collectionName, {
				field_name: "type",
				field_schema: "keyword",
			})
		} catch (indexError: any) {
			const errorMessage = (indexError?.message || "").toLowerCase()
			if (!errorMessage.includes("already exists")) {
				console.warn(
					`[QdrantVectorStore] Could not create payload index for type on ${this.collectionName}. Details:`,
					indexError?.message || indexError,
				)
			}
		}

		// Create indexes for pathSegments fields
		for (let i = 0; i <= 4; i++) {
			try {
				await this.client.createPayloadIndex(this.collectionName, {
					field_name: `pathSegments.${i}`,
					field_schema: "keyword",
				})
			} catch (indexError: any) {
				const errorMessage = (indexError?.message || "").toLowerCase()
				if (!errorMessage.includes("already exists")) {
					console.warn(
						`[QdrantVectorStore] Could not create payload index for pathSegments.${i} on ${this.collectionName}. Details:`,
						indexError?.message || indexError,
					)
				}
			}
		}
	}

	/**
	 * Upserts points into the vector store
	 * @param points Array of points to upsert
	 */
	async upsertPoints(
		points: Array<{
			id: string
			vector: number[]
			payload: Record<string, any>
		}>,
	): Promise<void> {
		try {
			const processedPoints = points.map((point) => {
				if (point.payload?.filePath) {
					const segments = point.payload.filePath.split(path.sep).filter(Boolean)
					const pathSegments = segments.reduce(
						(acc: Record<string, string>, segment: string, index: number) => {
							acc[index.toString()] = segment
							return acc
						},
						{},
					)
					// kilocode_change start - Store workspace path for multi-collection support
					return {
						...point,
						payload: {
							...point.payload,
							pathSegments,
							_workspacePath: this.workspacePath,
						},
					}
					// kilocode_change end
				}
				return point
			})

			await this.client.upsert(this.collectionName, {
				points: processedPoints,
				wait: true,
			})
		} catch (error) {
			console.error("Failed to upsert points:", error)
			throw error
		}
	}

	/**
	 * Checks if a payload is valid
	 * @param payload Payload to check
	 * @returns Boolean indicating if the payload is valid
	 */
	private isPayloadValid(payload: Record<string, unknown> | null | undefined): payload is Payload {
		if (!payload) {
			return false
		}
		const validKeys = ["filePath", "codeChunk", "startLine", "endLine"]
		const hasValidKeys = validKeys.every((key) => key in payload)
		return hasValidKeys
	}

	/**
	 * Searches for similar vectors
	 * @param queryVector Vector to search for
	 * @param directoryPrefix Optional directory prefix to filter results
	 * @param minScore Optional minimum score threshold
	 * @param maxResults Optional maximum number of results to return
	 * @returns Promise resolving to search results
	 */
	async search(
		queryVector: number[],
		directoryPrefix?: string,
		minScore?: number,
		maxResults?: number,
	): Promise<VectorStoreSearchResult[]> {
		try {
			let filter:
				| {
						must: Array<{ key: string; match: { value: string } }>
						must_not?: Array<{ key: string; match: { value: string } }>
				  }
				| undefined = undefined

			if (directoryPrefix) {
				// Check if the path represents current directory
				const normalizedPrefix = path.posix.normalize(directoryPrefix.replace(/\\/g, "/"))
				// Note: path.posix.normalize("") returns ".", and normalize("./") returns "./"
				if (normalizedPrefix === "." || normalizedPrefix === "./") {
					// Don't create a filter - search entire workspace
					filter = undefined
				} else {
					// Remove leading "./" from paths like "./src" to normalize them
					const cleanedPrefix = path.posix.normalize(
						normalizedPrefix.startsWith("./") ? normalizedPrefix.slice(2) : normalizedPrefix,
					)
					const segments = cleanedPrefix.split("/").filter(Boolean)
					if (segments.length > 0) {
						filter = {
							must: segments.map((segment, index) => ({
								key: `pathSegments.${index}`,
								match: { value: segment },
							})),
						}
					}
				}
			}

			// Always exclude metadata points at query-time to avoid wasting top-k
			const metadataExclusion = {
				must_not: [{ key: "type", match: { value: "metadata" } }],
			}

			const mergedFilter = filter
				? { ...filter, must_not: [...(filter.must_not || []), ...metadataExclusion.must_not] }
				: metadataExclusion

			const searchRequest = {
				query: queryVector,
				filter: mergedFilter,
				score_threshold: minScore ?? DEFAULT_SEARCH_MIN_SCORE,
				limit: maxResults ?? DEFAULT_MAX_SEARCH_RESULTS,
				params: {
					hnsw_ef: 128,
					exact: false,
				},
				with_payload: {
					include: ["filePath", "codeChunk", "startLine", "endLine", "pathSegments"],
				},
			}

			const operationResult = await this.client.query(this.collectionName, searchRequest)
			const filteredPoints = operationResult.points.filter((p) => this.isPayloadValid(p.payload))

			return filteredPoints as VectorStoreSearchResult[]
		} catch (error) {
			console.error("Failed to search points:", error)
			throw error
		}
	}

	/**
	 * Deletes points by file path
	 * @param filePath Path of the file to delete points for
	 */
	async deletePointsByFilePath(filePath: string): Promise<void> {
		return this.deletePointsByMultipleFilePaths([filePath])
	}

	async deletePointsByMultipleFilePaths(filePaths: string[]): Promise<void> {
		if (filePaths.length === 0) {
			return
		}

		try {
			// First check if the collection exists
			const collectionExists = await this.collectionExists()
			if (!collectionExists) {
				console.warn(
					`[QdrantVectorStore] Skipping deletion - collection "${this.collectionName}" does not exist`,
				)
				return
			}

			const workspaceRoot = this.workspacePath

			// Build filters using pathSegments to match the indexed fields
			const filters = filePaths.map((filePath) => {
				// IMPORTANT: Use the relative path to match what's stored in upsertPoints
				// upsertPoints stores the relative filePath, not the absolute path
				const relativePath = path.isAbsolute(filePath) ? path.relative(workspaceRoot, filePath) : filePath

				// Normalize the relative path
				const normalizedRelativePath = path.normalize(relativePath)

				// Split the path into segments like we do in upsertPoints
				const segments = normalizedRelativePath.split(path.sep).filter(Boolean)

				// Create a filter that matches all segments of the path
				// This ensures we only delete points that match the exact file path
				const mustConditions = segments.map((segment, index) => ({
					key: `pathSegments.${index}`,
					match: { value: segment },
				}))

				return { must: mustConditions }
			})

			// Use 'should' to match any of the file paths (OR condition)
			const filter = filters.length === 1 ? filters[0] : { should: filters }

			await this.client.delete(this.collectionName, {
				filter,
				wait: true,
			})
		} catch (error: any) {
			// Extract more detailed error information
			const errorMessage = error?.message || String(error)
			const errorStatus = error?.status || error?.response?.status || error?.statusCode
			const errorDetails = error?.response?.data || error?.data || ""

			console.error(`[QdrantVectorStore] Failed to delete points by file paths:`, {
				error: errorMessage,
				status: errorStatus,
				details: errorDetails,
				collection: this.collectionName,
				fileCount: filePaths.length,
				// Include first few file paths for debugging (avoid logging too many)
				samplePaths: filePaths.slice(0, 3),
			})
		}
	}

	/**
	 * Deletes the entire collection.
	 */
	async deleteCollection(): Promise<void> {
		try {
			// Check if collection exists before attempting deletion to avoid errors
			if (await this.collectionExists()) {
				await this.client.deleteCollection(this.collectionName)
			}
		} catch (error) {
			console.error(`[QdrantVectorStore] Failed to delete collection ${this.collectionName}:`, error)
			throw error // Re-throw to allow calling code to handle it
		}
	}

	/**
	 * Clears all points from the collection
	 */
	async clearCollection(): Promise<void> {
		try {
			await this.client.delete(this.collectionName, {
				filter: {
					must: [],
				},
				wait: true,
			})
		} catch (error) {
			console.error("Failed to clear collection:", error)
			throw error
		}
	}

	/**
	 * Checks if the collection exists
	 * @returns Promise resolving to boolean indicating if the collection exists
	 */
	async collectionExists(): Promise<boolean> {
		const collectionInfo = await this.getCollectionInfo()
		return collectionInfo !== null
	}

	/**
	 * Checks if the collection exists and has indexed points
	 * @returns Promise resolving to boolean indicating if the collection exists and has points
	 */
	async hasIndexedData(): Promise<boolean> {
		try {
			const collectionInfo = await this.getCollectionInfo()
			if (!collectionInfo) {
				return false
			}
			// Check if the collection has any points indexed
			const pointsCount = collectionInfo.points_count ?? 0
			if (pointsCount === 0) {
				return false
			}

			// Check if the indexing completion marker exists
			// Use a deterministic UUID generated from a constant string
			const metadataId = uuidv5("__indexing_metadata__", QDRANT_CODE_BLOCK_NAMESPACE)
			const metadataPoints = await this.client.retrieve(this.collectionName, {
				ids: [metadataId],
			})

			// If marker exists, use it to determine completion status
			if (metadataPoints.length > 0) {
				return metadataPoints[0].payload?.indexing_complete === true
			}

			// Backward compatibility: No marker exists (old index or pre-marker version)
			// Fall back to old logic - assume complete if collection has points
			console.log(
				"[QdrantVectorStore] No indexing metadata marker found. Using backward compatibility mode (checking points_count > 0).",
			)
			return pointsCount > 0
		} catch (error) {
			console.warn("[QdrantVectorStore] Failed to check if collection has data:", error)
			return false
		}
	}

	/**
	 * Marks the indexing process as complete by storing metadata
	 * Should be called after a successful full workspace scan or incremental scan
	 */
	async markIndexingComplete(): Promise<void> {
		try {
			// Create a metadata point with a deterministic UUID to mark indexing as complete
			// Use uuidv5 to generate a consistent UUID from a constant string
			const metadataId = uuidv5("__indexing_metadata__", QDRANT_CODE_BLOCK_NAMESPACE)

			await this.client.upsert(this.collectionName, {
				points: [
					{
						id: metadataId,
						vector: new Array(this.vectorSize).fill(0),
						payload: {
							type: "metadata",
							indexing_complete: true,
							completed_at: Date.now(),
						},
					},
				],
				wait: true,
			})
			console.log("[QdrantVectorStore] Marked indexing as complete")
		} catch (error) {
			console.error("[QdrantVectorStore] Failed to mark indexing as complete:", error)
			throw error
		}
	}

	/**
	 * Marks the indexing process as incomplete by storing metadata
	 * Should be called at the start of indexing to indicate work in progress
	 */
	async markIndexingIncomplete(): Promise<void> {
		try {
			// Create a metadata point with a deterministic UUID to mark indexing as incomplete
			// Use uuidv5 to generate a consistent UUID from a constant string
			const metadataId = uuidv5("__indexing_metadata__", QDRANT_CODE_BLOCK_NAMESPACE)

			await this.client.upsert(this.collectionName, {
				points: [
					{
						id: metadataId,
						vector: new Array(this.vectorSize).fill(0),
						payload: {
							type: "metadata",
							indexing_complete: false,
							started_at: Date.now(),
						},
					},
				],
				wait: true,
			})
			console.log("[QdrantVectorStore] Marked indexing as incomplete (in progress)")
		} catch (error) {
			console.error("[QdrantVectorStore] Failed to mark indexing as incomplete:", error)
			throw error
		}
	}

	/**
	 * Searches multiple collections and merges results
	 * @param queryVector Vector to search for
	 * @param collectionNames Array of collection names to search
	 * @param directoryPrefix Optional directory prefix to filter results
	 * @param minScore Optional minimum score threshold
	 * @param maxResults Optional maximum number of results to return
	 * @returns Promise resolving to merged search results from all collections
	 */
	async searchMultipleCollections(
		queryVector: number[],
		collectionNames: string[],
		directoryPrefix?: string,
		minScore?: number,
		maxResults?: number,
		collectionPathMappings?: Record<string, string>,
	): Promise<VectorStoreSearchResult[]> {
		console.log(
			`[QdrantVectorStore] searchMultipleCollections called with ${collectionNames.length} collections: [${collectionNames.join(", ")}]`,
		)
		console.log(
			`[QdrantVectorStore] Search params - minScore: ${minScore}, maxResults: ${maxResults}, directoryPrefix: ${directoryPrefix || "(none)"}`,
		)

		if (!collectionNames || collectionNames.length === 0) {
			console.warn("[QdrantVectorStore] No collections specified for search")
			return []
		}

		const effectiveMaxResults = maxResults ?? DEFAULT_MAX_SEARCH_RESULTS
		const effectiveMinScore = minScore ?? DEFAULT_SEARCH_MIN_SCORE
		console.log(
			`[QdrantVectorStore] Effective params - minScore: ${effectiveMinScore}, maxResults: ${effectiveMaxResults}`,
		)

		// Search all collections in parallel
		const searchPromises = collectionNames.map(async (collectionName) => {
			try {
				console.log(`[QdrantVectorStore] Checking if collection "${collectionName}" exists...`)
				// Check if collection exists before searching
				const exists = await this.collectionExistsByName(collectionName)
				if (!exists) {
					console.warn(`[QdrantVectorStore] Collection "${collectionName}" does not exist, skipping`)
					return []
				}
				console.log(`[QdrantVectorStore] Collection "${collectionName}" exists, searching...`)

				// Perform search on this collection
				const results = await this.searchCollection(
					collectionName,
					queryVector,
					directoryPrefix,
					effectiveMinScore,
					effectiveMaxResults,
				)
				console.log(`[QdrantVectorStore] Collection "${collectionName}" returned ${results.length} results`)

				// Get the base path for this collection
				const collectionBasePath = collectionPathMappings?.[collectionName]
				console.log(
					`[QdrantVectorStore] Collection "${collectionName}" base path: ${collectionBasePath || "(not provided)"}`,
				)

				// Add collection name and path info to each result for tracking
				return results.map((result) => {
					const originalFilePath = result.payload?.filePath
					console.log(`[QdrantVectorStore] Processing result - original filePath: "${originalFilePath}"`)

					return {
						...result,
						_collectionName: collectionName,
						_collectionBasePath: collectionBasePath,
						_originalRelativePath: originalFilePath, // Store the original path from Qdrant
					}
				})
			} catch (error) {
				console.warn(`[QdrantVectorStore] Search failed for collection "${collectionName}":`, error)
				return []
			}
		})

		// Wait for all searches to complete
		const allResults = await Promise.all(searchPromises)

		// Flatten and sort by score (descending)
		const mergedResults = allResults
			.flat()
			.sort((a, b) => b.score - a.score)
			.slice(0, effectiveMaxResults)

		console.log(
			`[QdrantVectorStore] Multi-collection search completed: ${collectionNames.length} collections, ${mergedResults.length} results`,
		)
		if (mergedResults.length > 0) {
			console.log(
				`[QdrantVectorStore] Top result - score: ${mergedResults[0].score}, file: ${mergedResults[0].payload?.filePath || "N/A"}`,
			)
		}

		return mergedResults
	}

	/**
	 * Checks if a collection exists by name
	 * @param collectionName Name of the collection to check
	 * @returns Promise resolving to boolean indicating if collection exists
	 */
	private async collectionExistsByName(collectionName: string): Promise<boolean> {
		try {
			await this.client.getCollection(collectionName)
			return true
		} catch {
			return false
		}
	}

	/**
	 * Searches a specific collection
	 * @param collectionName Name of the collection to search
	 * @param queryVector Vector to search for
	 * @param directoryPrefix Optional directory prefix to filter results
	 * @param minScore Minimum score threshold
	 * @param maxResults Maximum number of results to return
	 * @returns Promise resolving to search results
	 */
	private async searchCollection(
		collectionName: string,
		queryVector: number[],
		directoryPrefix?: string,
		minScore: number = DEFAULT_SEARCH_MIN_SCORE,
		maxResults: number = DEFAULT_MAX_SEARCH_RESULTS,
	): Promise<VectorStoreSearchResult[]> {
		let filter:
			| {
					must: Array<{ key: string; match: { value: string } }>
					must_not?: Array<{ key: string; match: { value: string } }>
			  }
			| undefined = undefined

		if (directoryPrefix) {
			// Check if the path represents current directory
			const normalizedPrefix = path.posix.normalize(directoryPrefix.replace(/\\/g, "/"))
			// Note: path.posix.normalize("") returns ".", and normalize("./") returns "./"
			if (normalizedPrefix === "." || normalizedPrefix === "./") {
				// Don't create a filter - search entire workspace
				filter = undefined
			} else {
				// Remove leading "./" from paths like "./src" to normalize them
				const cleanedPrefix = path.posix.normalize(
					normalizedPrefix.startsWith("./") ? normalizedPrefix.slice(2) : normalizedPrefix,
				)
				const segments = cleanedPrefix.split("/").filter(Boolean)
				if (segments.length > 0) {
					filter = {
						must: segments.map((segment, index) => ({
							key: `pathSegments.${index}`,
							match: { value: segment },
						})),
					}
				}
			}
		}

		// Always exclude metadata points at query-time to avoid wasting top-k
		const metadataExclusion = {
			must_not: [{ key: "type", match: { value: "metadata" } }],
		}

		const mergedFilter = filter
			? { ...filter, must_not: [...(filter.must_not || []), ...metadataExclusion.must_not] }
			: metadataExclusion

		const searchRequest = {
			query: queryVector,
			filter: mergedFilter,
			score_threshold: minScore,
			limit: maxResults,
			params: {
				hnsw_ef: 128,
				exact: false,
			},
			with_payload: {
				include: ["filePath", "codeChunk", "startLine", "endLine", "pathSegments"],
			},
		}

		const operationResult = await this.client.query(collectionName, searchRequest)
		const filteredPoints = operationResult.points.filter((p) => this.isPayloadValid(p.payload))

		return filteredPoints as VectorStoreSearchResult[]
	}

	/**
	 * Gets the Qdrant client instance
	 * @returns The Qdrant client
	 */
	getClient(): QdrantClient {
		return this.client
	}

	/**
	 * Gets the current collection name
	 * @returns The current project's collection name
	 */
	getCollectionName(): string {
		return this.collectionName
	}
}
