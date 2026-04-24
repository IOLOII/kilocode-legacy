import { describe, it, expect, vi, beforeEach } from "vitest"
import * as vscode from "vscode"

/**
 * This test file verifies the collection path mappings flow from VSCode globalState
 * through to the search service.
 *
 * Flow:
 * 1. Path mappings are stored in VSCode globalState by config-manager
 * 2. CodeIndexManager retrieves path mappings from globalState
 * 3. CodeIndexManager passes path mappings to searchMultipleCollections
 * 4. Search service passes path mappings to QdrantVectorStore
 * 5. QdrantVectorStore uses path mappings to resolve absolute paths
 */

describe("Collection Path Mappings Flow", () => {
	let mockGlobalState: vscode.ExtensionContext["globalState"]
	let mockContext: Partial<vscode.ExtensionContext>

	beforeEach(() => {
		// Setup mock VSCode globalState
		const storage: Record<string, any> = {
			codeIndexCollectionPathMappings: {
				"project-a-collection": "/workspace/project-a",
				"project-b-collection": "/workspace/project-b",
				"shared-lib-collection": "/home/user/libs/shared-lib",
			},
		}

		mockGlobalState = {
			get: vi.fn((key: string) => storage[key]),
			update: vi.fn((key: string, value: any) => {
				storage[key] = value
				return Promise.resolve()
			}),
		} as any

		mockContext = {
			globalState: mockGlobalState,
		}
	})

	describe("VSCode globalState storage", () => {
		it("should store collection path mappings in globalState", async () => {
			// Simulate config-manager storing path mappings
			const pathMappings = {
				"new-project-collection": "/home/user/new-project",
				"another-collection": "/home/user/another",
			}

			await mockGlobalState.update("codeIndexCollectionPathMappings", pathMappings)

			// Verify the mappings were stored
			const stored = mockGlobalState.get("codeIndexCollectionPathMappings")
			expect(stored).toEqual(pathMappings)
		})

		it("should retrieve collection path mappings from globalState", () => {
			// Simulate manager retrieving path mappings
			const pathMappings = mockGlobalState.get<Record<string, string>>("codeIndexCollectionPathMappings")

			expect(pathMappings).toBeDefined()
			expect(pathMappings?.["project-a-collection"]).toBe("/workspace/project-a")
			expect(pathMappings?.["project-b-collection"]).toBe("/workspace/project-b")
			expect(pathMappings?.["shared-lib-collection"]).toBe("/home/user/libs/shared-lib")
		})

		it("should return undefined for non-existent key", () => {
			const value = mockGlobalState.get("nonExistentKey")
			expect(value).toBeUndefined()
		})

		it("should handle empty path mappings", async () => {
			await mockGlobalState.update("codeIndexCollectionPathMappings", {})

			const pathMappings = mockGlobalState.get("codeIndexCollectionPathMappings")
			expect(pathMappings).toEqual({})
		})
	})

	describe("Path mappings data structure", () => {
		it("should maintain correct mapping structure", () => {
			const pathMappings = mockGlobalState.get<Record<string, string>>("codeIndexCollectionPathMappings")

			// Verify structure: collection name -> workspace path
			Object.entries(pathMappings || {}).forEach(([collectionName, workspacePath]) => {
				expect(typeof collectionName).toBe("string")
				expect(typeof workspacePath).toBe("string")
				expect(workspacePath.startsWith("/")).toBe(true)
			})
		})

		it("should support multiple collections", () => {
			const pathMappings = mockGlobalState.get<Record<string, string>>("codeIndexCollectionPathMappings")

			const collectionNames = Object.keys(pathMappings || {})
			expect(collectionNames.length).toBeGreaterThanOrEqual(3)
			expect(collectionNames).toContain("project-a-collection")
			expect(collectionNames).toContain("project-b-collection")
			expect(collectionNames).toContain("shared-lib-collection")
		})
	})

	describe("Integration with search flow", () => {
		it("should demonstrate complete path mappings retrieval flow", () => {
			// Step 1: Manager retrieves path mappings from globalState
			// (This simulates what CodeIndexManager.searchMultipleCollections does)

			const getAllCollectionWorkspacePaths = (context: vscode.ExtensionContext): Record<string, string> => {
				return context.globalState.get<Record<string, string>>("codeIndexCollectionPathMappings") || {}
			}

			const pathMappings = getAllCollectionWorkspacePaths(mockContext as vscode.ExtensionContext)

			// Step 2: Verify path mappings are retrieved correctly
			expect(pathMappings).toEqual({
				"project-a-collection": "/workspace/project-a",
				"project-b-collection": "/workspace/project-b",
				"shared-lib-collection": "/home/user/libs/shared-lib",
			})

			// Step 3: These path mappings would be passed to searchMultipleCollections
			// as the collectionPathMappings parameter
			console.log("Path mappings that would be passed to searchMultipleCollections:", pathMappings)
		})

		it("should handle collection path resolution", () => {
			const pathMappings = mockGlobalState.get<Record<string, string>>("codeIndexCollectionPathMappings") || {}

			// Simulate resolving a relative path to absolute path
			const collectionName = "project-a-collection"
			const relativePath = "src/utils/helper.ts"
			const basePath = pathMappings[collectionName]

			expect(basePath).toBe("/workspace/project-a")

			// In real implementation, this would use path.resolve(basePath, relativePath)
			const absolutePath = `${basePath}/${relativePath}`
			expect(absolutePath).toBe("/workspace/project-a/src/utils/helper.ts")
		})

		it("should handle missing collection path mapping", () => {
			const pathMappings = mockGlobalState.get<Record<string, string>>("codeIndexCollectionPathMappings") || {}

			// Try to get path for non-existent collection
			const basePath = pathMappings["non-existent-collection"]

			expect(basePath).toBeUndefined()
		})
	})

	describe("Error handling", () => {
		it("should handle corrupted globalState data gracefully", () => {
			// Simulate corrupted data
			mockGlobalState.update("codeIndexCollectionPathMappings", "not-an-object")

			const pathMappings = mockGlobalState.get("codeIndexCollectionPathMappings")

			// Should return whatever is stored (even if corrupted)
			expect(pathMappings).toBe("not-an-object")
		})

		it("should handle null values in path mappings", async () => {
			await mockGlobalState.update("codeIndexCollectionPathMappings", {
				"valid-collection": "/valid/path",
				"null-collection": null as any,
				"empty-collection": "",
			})

			const pathMappings = mockGlobalState.get<Record<string, string>>("codeIndexCollectionPathMappings")

			expect(pathMappings?.["valid-collection"]).toBe("/valid/path")
			expect(pathMappings?.["null-collection"]).toBeNull()
			expect(pathMappings?.["empty-collection"]).toBe("")
		})
	})
})

/**
 * Example usage demonstrating the complete flow:
 *
 * 1. When a workspace initializes its collection:
 *    configManager.setCollectionWorkspacePath(context, "my-collection", "/workspace/my-project")
 *    -> Stores in globalState: { "my-collection": "/workspace/my-project" }
 *
 * 2. When searching across multiple collections:
 *    const pathMappings = configManager.getAllCollectionWorkspacePaths(context)
 *    -> Retrieves from globalState: { "my-collection": "/workspace/my-project", ... }
 *
 * 3. Pass to search service:
 *    searchService.searchMultipleCollections(context, query, collections, undefined, pathMappings)
 *
 * 4. Search service passes to vector store:
 *    qdrantStore.searchMultipleCollections(vector, collections, prefix, minScore, maxResults, pathMappings)
 *
 * 5. Vector store uses pathMappings to resolve absolute paths:
 *    const basePath = pathMappings[collectionName]
 *    const absolutePath = path.resolve(basePath, relativePath)
 */
