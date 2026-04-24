// npx vitest src/components/chat/kilocode/__tests__/CollectionSelectorSection.spec.tsx

import { render, screen, fireEvent, waitFor } from "@/utils/test-utils"

import { CollectionSelectorSection } from "../CollectionSelectorSection"

// Mock vscode utility
const mockPostMessage = vi.fn()
vi.mock("@src/utils/vscode", () => ({
	vscode: {
		postMessage: (...args: any[]) => mockPostMessage(...args),
	},
}))

// Mock CollectionSelector component
vi.mock("@/components/settings/CollectionSelector", () => ({
	CollectionSelector: ({ availableCollections, enabledCollections, onChange, disabled }: any) => (
		<div data-testid="collection-selector">
			<div data-testid="available-collections">{availableCollections.length} collections</div>
			<div data-testid="enabled-collections">{enabledCollections.length} enabled</div>
			<button
				data-testid="toggle-collection-btn"
				onClick={() => {
					// Toggle collection-2
					if (enabledCollections.includes("collection-2")) {
						onChange(enabledCollections.filter((c: string) => c !== "collection-2"))
					} else {
						onChange([...enabledCollections, "collection-2"])
					}
				}}
				disabled={disabled}>
				Toggle Collection 2
			</button>
		</div>
	),
}))

// Mock translation
vi.mock("@/i18n/TranslationContext", () => ({
	useAppTranslation: () => ({
		t: (key: string, options?: any) => {
			const defaultValue = options?.defaultValue || key
			if (options && typeof options === "object") {
				return defaultValue.replace(/\{\{(\w+)\}\}/g, (match: string, p1: string) => options[p1] || match)
			}
			return defaultValue
		},
	}),
}))

describe("CollectionSelectorSection", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("renders and requests collections on mount", () => {
		render(<CollectionSelectorSection />)

		// Should send message to request collections
		expect(mockPostMessage).toHaveBeenCalledWith({
			type: "getAvailableCollections",
		})
	})

	it("sends message to update enabled collections when selection changes", async () => {
		const { container } = render(<CollectionSelectorSection />)

		// Simulate receiving available collections from extension
		const messageEvent = new MessageEvent("message", {
			data: {
				type: "availableCollections",
				collections: [
					{ name: "collection-1", pointsCount: 100, vectorSize: 384, isCurrentProject: true },
					{ name: "collection-2", pointsCount: 200, vectorSize: 384, isCurrentProject: false },
				],
				enabledCollections: ["collection-1"],
			},
		})
		window.dispatchEvent(messageEvent)

		// Wait for the CollectionSelector to be rendered (after loading state)
		await waitFor(() => {
			expect(screen.getByTestId("collection-selector")).toBeInTheDocument()
		})

		const toggleBtn = screen.getByTestId("toggle-collection-btn")
		fireEvent.click(toggleBtn)

		await waitFor(() => {
			expect(mockPostMessage).toHaveBeenCalledWith({
				type: "updateEnabledCollections",
				collections: ["collection-1", "collection-2"],
			})
		})
	})
})
