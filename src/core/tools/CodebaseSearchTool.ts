import * as vscode from "vscode"
import path from "path"

import { Task } from "../task/Task"
import { CodeIndexManager } from "../../services/code-index/manager"
import { getWorkspacePath } from "../../utils/path"
import { formatResponse } from "../prompts/responses"
import { VectorStoreSearchResult } from "../../services/code-index/interfaces"
import { BaseTool, ToolCallbacks } from "./BaseTool"
import type {
	PushToolResult, // kilocode_change
	ToolUse,
} from "../../shared/tools"
import { ManagedIndexer } from "../../services/code-index/managed/ManagedIndexer" // kilocode_change
import { t } from "../../i18n"

interface CodebaseSearchParams {
	query: string
	path?: string
}

export class CodebaseSearchTool extends BaseTool<"codebase_search"> {
	readonly name = "codebase_search" as const

	parseLegacy(params: Partial<Record<string, string>>): CodebaseSearchParams {
		let query = params.query
		let directoryPrefix = params.path

		if (directoryPrefix) {
			directoryPrefix = path.normalize(directoryPrefix)
		}

		return {
			query: query || "",
			path: directoryPrefix,
		}
	}

	async execute(params: CodebaseSearchParams, task: Task, callbacks: ToolCallbacks): Promise<void> {
		const { askApproval, handleError, pushToolResult, toolProtocol } = callbacks
		let { query, path: directoryPrefix } = params // kilocode_change: const=>let

		const workspacePath = task.cwd && task.cwd.trim() !== "" ? task.cwd : getWorkspacePath()

		if (!workspacePath) {
			await handleError("codebase_search", new Error("Could not determine workspace path."))
			return
		}

		if (!query) {
			task.consecutiveMistakeCount++
			task.didToolFailInCurrentTurn = true
			pushToolResult(await task.sayAndCreateMissingParamError("codebase_search", "query"))
			return
		}

		// kilocode_change start
		// we don't always get relative path here
		if (directoryPrefix && path.isAbsolute(directoryPrefix)) {
			directoryPrefix = path.relative(workspacePath, directoryPrefix)
		}
		// kilocode_change end

		const sharedMessageProps = {
			tool: "codebaseSearch",
			query: query,
			path: directoryPrefix,
			isOutsideWorkspace: false,
		}

		const didApprove = await askApproval("tool", JSON.stringify(sharedMessageProps))
		if (!didApprove) {
			pushToolResult(formatResponse.toolDenied())
			return
		}

		task.consecutiveMistakeCount = 0

		// kilode_change start - First try mnaaged indexing
		if (await tryManagedSearch(task, pushToolResult, query, directoryPrefix)) {
			return
		}
		// kilode_change end - First try mnaaged indexing

		try {
			// kilocode_change start - Show notification when CodeIndex is being used
			vscode.window.showInformationMessage(t("embeddings:codebaseSearch.searchingWithCodeIndex", { query }), "OK")
			// kilocode_change end
			const context = task.providerRef.deref()?.context
			if (!context) {
				throw new Error("Extension context is not available.")
			}

			const manager = CodeIndexManager.getInstance(context)

			if (!manager) {
				throw new Error("CodeIndexManager is not available.")
			}

			if (!manager.isFeatureEnabled) {
				throw new Error("Code Indexing is disabled in the settings.")
			}
			if (!manager.isFeatureConfigured) {
				throw new Error("Code Indexing is not configured (Missing OpenAI Key or Qdrant URL).")
			}

			// kilocode_change start
			const status = manager.getCurrentStatus()
			if (status.systemStatus !== "Indexed") {
				const defaultStatusMessage = (() => {
					switch (status.systemStatus) {
						case "Indexing":
							return "Code indexing is still running"
						case "Standby":
							return "Code indexing has not started"
						case "Error":
							return "Code indexing is in an error state"
						default:
							return "Code indexing is not ready"
					}
				})()

				const normalizedMessage =
					status.message && status.message.trim() !== "" ? status.message.trim() : defaultStatusMessage
				const unit =
					status.currentItemUnit && status.currentItemUnit.trim() !== "" ? status.currentItemUnit : "items"
				const progress =
					status.totalItems > 0 ? `${status.processedItems}/${status.totalItems} ${unit}` : undefined
				const messageWithoutTrailingPeriod = normalizedMessage.endsWith(".")
					? normalizedMessage.slice(0, -1)
					: normalizedMessage
				const friendlyMessage = progress
					? `${messageWithoutTrailingPeriod} (Progress: ${progress}).`
					: `${messageWithoutTrailingPeriod}.`

				const payload = {
					tool: "codebaseSearch",
					content: {
						query,
						results: [] as VectorStoreSearchResult[],
						status: {
							systemStatus: status.systemStatus,
							message: normalizedMessage,
							processedItems: status.processedItems,
							totalItems: status.totalItems,
							currentItemUnit: status.currentItemUnit,
						},
					},
				}

				await task.say("codebase_search_result", JSON.stringify(payload))
				pushToolResult(
					formatResponse.toolError(
						`${friendlyMessage} Semantic search is unavailable until indexing completes. Please try again later.`,
					),
				)
				return
			}
			// kilocode_change end

			// kilocode_change start: Use multi-collection search with debug logging
			console.log(`[CodebaseSearchTool] Starting search for query: "${query}"`)
			console.log(`[CodebaseSearchTool] Directory prefix: ${directoryPrefix || "(none)"}`)
			console.log(`[CodebaseSearchTool] Using multi-collection search`)

			const searchResults: VectorStoreSearchResult[] = await manager.searchMultipleCollections(
				context,
				query,
				directoryPrefix,
			)

			console.log(`[CodebaseSearchTool] Search completed, found ${searchResults.length} results`)
			if (searchResults.length > 0) {
				console.log(
					`[CodebaseSearchTool] First result score: ${searchResults[0].score}, file: ${searchResults[0].payload?.filePath || "N/A"}`,
				)
			}
			// kilocode_change end

			if (!searchResults || searchResults.length === 0) {
				pushToolResult(`No relevant code snippets found for the query: "${query}"`)
				return
			}

			const jsonResult = {
				query,
				results: [],
			} as {
				query: string
				results: Array<{
					filePath: string
					displayPath?: string // kilocode_change: relative path for display
					score: number
					startLine: number
					endLine: number
					codeChunk: string
				}>
			}

			searchResults.forEach((result) => {
				if (!result.payload) return
				if (!("filePath" in result.payload)) return

				// kilocode_change start - Handle multi-collection path resolution
				// For multi-collection search, the filePath should be an absolute path
				// We need to ensure we're using the absolute path for the filePath field
				// and provide relative path as displayPath for UI purposes
				let absolutePath = result.payload.filePath
				let displayPath: string

				// Check if this result has collection metadata from multi-collection search
				const collectionBasePath = (result.payload as any)._collectionBasePath as string | undefined
				const originalRelativePath = (result.payload as any)._originalRelativePath as string | undefined

				if (collectionBasePath && originalRelativePath) {
					// This is from multi-collection search
					// Ensure absolutePath is truly absolute (it should already be from search-service)
					if (!path.isAbsolute(absolutePath)) {
						absolutePath = path.resolve(collectionBasePath, originalRelativePath)
					}
					// Use the original relative path for display purposes
					displayPath = originalRelativePath
					console.log(
						`[CodebaseSearchTool] Multi-collection result: absolute="${absolutePath}", display="${displayPath}"`,
					)
				} else {
					// Fall back to standard path handling
					if (!path.isAbsolute(absolutePath)) {
						absolutePath = path.resolve(workspacePath, absolutePath)
					}
					displayPath = vscode.workspace.asRelativePath(absolutePath, false)
					console.log(
						`[CodebaseSearchTool] Standard result: absolute="${absolutePath}", display="${displayPath}"`,
					)
				}
				// kilocode_change end

				jsonResult.results.push({
					filePath: absolutePath, // Return absolute path for proper file access
					displayPath: displayPath, // Return relative path for display purposes
					score: result.score,
					startLine: result.payload.startLine,
					endLine: result.payload.endLine,
					codeChunk: result.payload.codeChunk.trim(),
				})
			})

			const payload = { tool: "codebaseSearch", content: jsonResult }
			await task.say("codebase_search_result", JSON.stringify(payload))

			const output = `Query: ${query}
Results:

${jsonResult.results
	.map(
		(result) => `File path: ${result.displayPath || result.filePath}
Score: ${result.score}
Lines: ${result.startLine}-${result.endLine}
${result.codeChunk ? `Code Chunk: ${result.codeChunk}\n` : ""}`, // kilocode_change - don't include code chunk managed indexing
	)
	.join("\n")}`

			pushToolResult(output)
		} catch (error: any) {
			await handleError("codebase_search", error)
		}
	}

	override async handlePartial(task: Task, block: ToolUse<"codebase_search">): Promise<void> {
		const query: string | undefined = block.params.query
		const directoryPrefix: string | undefined = block.params.path

		const sharedMessageProps = {
			tool: "codebaseSearch",
			query: query,
			path: directoryPrefix,
			isOutsideWorkspace: false,
		}

		await task.ask("tool", JSON.stringify(sharedMessageProps), block.partial).catch(() => {})
	}
}

export const codebaseSearchTool = new CodebaseSearchTool()

// kilocode_change start - Add managed search block
async function tryManagedSearch(
	cline: Task,
	pushToolResult: PushToolResult,
	query: string,
	directoryPrefix?: string,
): Promise<boolean> {
	try {
		const managed = ManagedIndexer.getInstance()
		console.log("[CodebaseSearchTool] ManagedIndexer instance obtained, checking if enabled...")
		console.log("[CodebaseSearchTool] ManagedIndexer.isEnabled() =", managed.isEnabled())
		console.log("[CodebaseSearchTool] ManagedIndexer.isActive =", managed.isActive)
		if (!managed.isEnabled()) {
			console.log("[CodebaseSearchTool] Managed search is NOT enabled, falling back to local CodeIndex")
			return false
		}
		console.log("[CodebaseSearchTool] Managed search IS enabled, using cloud API...")
		const searchResults = await managed.search(query, directoryPrefix)
		// 3. Format and push results
		if (!searchResults || searchResults.length === 0) {
			pushToolResult(`No relevant code snippets found for the query: "${query}"`) // Use simple string for no results
			return true
		}

		const jsonResult = {
			query,
			results: [],
		} as {
			query: string
			results: Array<{
				filePath: string
				displayPath?: string // kilocode_change: relative path for display
				score: number
				startLine: number
				endLine: number
				codeChunk: string
			}>
		}

		searchResults.forEach((result) => {
			if (!result.payload) return
			if (!("filePath" in result.payload)) return

			// Use absolute path instead of relative path for multi-collection support
			// The filePath from ManagedIndexer should already be absolute
			const filePath = result.payload.filePath

			jsonResult.results.push({
				filePath: filePath,
				score: result.score,
				startLine: result.payload.startLine,
				endLine: result.payload.endLine,
				codeChunk: result.payload.codeChunk.trim(),
			})
		})

		// Send results to UI
		const payload = { tool: "codebaseSearch", content: jsonResult }
		await cline.say("codebase_search_result", JSON.stringify(payload))

		// Push results to AI
		const output = `Query: ${query}
Results:

${jsonResult.results
	.map(
		(result) => `File path: ${result.filePath}
Score: ${result.score}
Lines: ${result.startLine}-${result.endLine}
${result.codeChunk ? `Code Chunk: ${result.codeChunk}\n` : ""}`,
	)
	.join("\n")}`

		pushToolResult(output)
		return true
	} catch (e) {
		console.log(`[codebaseSearchTool]: Managed search failed with error: ${e}`)
		return false
	}
}
// kilocode_change end - Add managed search block
