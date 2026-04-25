import { describe, it, expect, vi, beforeEach } from "vitest"
import * as vscode from "vscode"

/**
 * This test verifies that globalState is shared across workspaces
 *
 * Expected behavior:
 * 1. Workspace A sets codeIndexCollectionPathMappings = { "collection-a": "/path/a" }
 * 2. Workspace B sets codeIndexCollectionPathMappings = { "collection-b": "/path/b" }
 * 3. Workspace C should see codeIndexCollectionPathMappings = { "collection-a": "/path/a", "collection-b": "/path/b" }
 */

describe("globalState cross-workspace sharing", () => {
	// Simulate a shared globalState across all workspaces
	let sharedGlobalState: Map<string, any>

	beforeEach(() => {
		// Reset shared state before each test
		sharedGlobalState = new Map()
	})

	function createMockContext(workspaceName: string): vscode.ExtensionContext {
		return {
			globalState: {
				get: <T>(key: string): T | undefined => {
					const value = sharedGlobalState.get(key)
					console.log(`[${workspaceName}] globalState.get("${key}") =>`, value)
					return value
				},
				update: async (key: string, value: any): Promise<void> => {
					console.log(`[${workspaceName}] globalState.update("${key}",`, value, `)`)
					// Merge with existing value if it's an object
					const existing = sharedGlobalState.get(key)
					if (existing && typeof existing === "object" && value && typeof value === "object") {
						sharedGlobalState.set(key, { ...existing, ...value })
					} else {
						sharedGlobalState.set(key, value)
					}
				},
			} as any,
			workspaceState: {} as any,
			extensionUri: {} as any,
			extensionPath: `/workspace/${workspaceName}`,
		} as vscode.ExtensionContext
	}

	describe("current implementation behavior", () => {
		it("should demonstrate the current bug - each workspace overwrites the entire object", async () => {
			// Simulate Workspace A setting its path mapping
			const contextA = createMockContext("WorkspaceA")
			const mappingsA = { "collection-a": "/path/to/workspace-a" }

			// Current implementation: directly sets the value (overwrites everything)
			await contextA.globalState.update("codeIndexCollectionPathMappings", mappingsA)

			// Verify Workspace A can read its mapping
			const readA = contextA.globalState.get<Record<string, string>>("codeIndexCollectionPathMappings")
			expect(readA).toEqual({ "collection-a": "/path/to/workspace-a" })

			// Simulate Workspace B setting its path mapping
			const contextB = createMockContext("WorkspaceB")
			const mappingsB = { "collection-b": "/path/to/workspace-b" }

			// Current implementation: directly sets the value (overwrites everything)
			await contextB.globalState.update("codeIndexCollectionPathMappings", mappingsB)

			// Verify Workspace B can read its mapping
			const readB = contextB.globalState.get<Record<string, string>>("codeIndexCollectionPathMappings")
			expect(readB).toEqual({ "collection-b": "/path/to/workspace-b" })

			// Now Workspace A reads again - it should see BOTH mappings, but it only sees B
			const readAAgain = contextA.globalState.get<Record<string, string>>("codeIndexCollectionPathMappings")
			console.log("Workspace A reads again:", readAAgain)

			// This is the BUG: Workspace A only sees collection-b, not collection-a
			// Expected: { "collection-a": "/path/to/workspace-a", "collection-b": "/path/to/workspace-b" }
			// Actual: { "collection-b": "/path/to/workspace-b" }
			expect(readAAgain).toEqual({ "collection-b": "/path/to/workspace-b" }) // BUG!
		})
	})

	describe("correct implementation behavior", () => {
		it("should merge path mappings from different workspaces", async () => {
			// Simulate the CORRECT implementation that merges mappings
			const contextA = createMockContext("WorkspaceA")
			const contextB = createMockContext("WorkspaceB")
			const contextC = createMockContext("WorkspaceC")

			// Helper function that correctly merges mappings
			async function setCollectionWorkspacePath(
				context: vscode.ExtensionContext,
				collectionName: string,
				workspacePath: string,
			): Promise<void> {
				const existing =
					context.globalState.get<Record<string, string>>("codeIndexCollectionPathMappings") || {}
				const updated = { ...existing, [collectionName]: workspacePath }
				await context.globalState.update("codeIndexCollectionPathMappings", updated)
			}

			// Workspace A sets its mapping
			await setCollectionWorkspacePath(contextA, "collection-a", "/path/to/workspace-a")

			// Workspace B sets its mapping
			await setCollectionWorkspacePath(contextB, "collection-b", "/path/to/workspace-b")

			// Workspace C sets its mapping
			await setCollectionWorkspacePath(contextC, "collection-c", "/path/to/workspace-c")

			// All workspaces should see ALL mappings
			const expectedMappings = {
				"collection-a": "/path/to/workspace-a",
				"collection-b": "/path/to/workspace-b",
				"collection-c": "/path/to/workspace-c",
			}

			expect(contextA.globalState.get("codeIndexCollectionPathMappings")).toEqual(expectedMappings)
			expect(contextB.globalState.get("codeIndexCollectionPathMappings")).toEqual(expectedMappings)
			expect(contextC.globalState.get("codeIndexCollectionPathMappings")).toEqual(expectedMappings)
		})
	})

	describe("real VSCode globalState behavior", () => {
		it("should document how real VSCode globalState works", () => {
			// In real VSCode:
			// 1. globalState is backed by a SQLite database
			// 2. It's shared across all windows/workspaces for the same extension
			// 3. update() replaces the entire value for a key
			// 4. There's no automatic merging
			// The issue is that our current implementation does:
			//   const mappings = { [collectionName]: workspacePath }
			//   await context.globalState.update("codeIndexCollectionPathMappings", mappings)
			//
			// This REPLACES the entire object, not merges!
			// The correct implementation should be:
			//   const existing = context.globalState.get("codeIndexCollectionPathMappings") || {}
			//   const updated = { ...existing, [collectionName]: workspacePath }
			//   await context.globalState.update("codeIndexCollectionPathMappings", updated)
		})
	})
})
