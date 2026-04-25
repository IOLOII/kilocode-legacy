// npx vitest src/components/settings/__tests__/CollectionSelector.spec.tsx

import { render, screen, fireEvent } from "@/utils/test-utils"

import { CollectionSelector } from "../CollectionSelector"
import type { QdrantCollectionInfo } from "@roo-code/types"

// Mock the UI components
vi.mock("@/components/ui", () => ({
	Checkbox: ({ checked, onCheckedChange, disabled }: any) => (
		<input
			type="checkbox"
			checked={checked}
			onChange={(e) => onCheckedChange?.(e.target.checked)}
			disabled={disabled}
			data-testid="collection-checkbox"
		/>
	),
}))

// Mock lucide-react icons
vi.mock("lucide-react", () => ({
	Database: () => <span data-testid="database-icon">Database</span>,
	Check: () => <span data-testid="check-icon">Check</span>,
	AlertCircle: () => <span data-testid="alert-icon">Alert</span>,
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

const mockCollections: QdrantCollectionInfo[] = [
	{ name: "collection-1", pointsCount: 100, vectorSize: 384, isCurrentProject: true, status: "green" },
	{ name: "collection-2", pointsCount: 200, vectorSize: 384, isCurrentProject: false, status: "green" },
	{ name: "collection-3", pointsCount: 50, vectorSize: 384, isCurrentProject: false, status: "yellow" },
]

describe("CollectionSelector", () => {
	const defaultProps = {
		availableCollections: mockCollections,
		enabledCollections: ["collection-1"],
		onChange: vi.fn(),
		disabled: false,
	}

	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("renders with collections list", () => {
		render(<CollectionSelector {...defaultProps} />)

		expect(screen.getByText("Available Collections")).toBeInTheDocument()
		expect(screen.getByText("collection-1")).toBeInTheDocument()
		expect(screen.getByText("collection-2")).toBeInTheDocument()
		expect(screen.getByText("collection-3")).toBeInTheDocument()
	})

	it("renders empty state when no collections", () => {
		render(<CollectionSelector {...defaultProps} availableCollections={[]} />)

		expect(screen.getByText("No collections available")).toBeInTheDocument()
	})

	it("calls onChange when collection is toggled", () => {
		render(<CollectionSelector {...defaultProps} />)

		// Find the checkbox for collection-2 and click it
		const checkboxes = screen.getAllByTestId("collection-checkbox")
		// checkboxes[0] is for collection-1 (already selected), checkboxes[1] is for collection-2
		fireEvent.click(checkboxes[1])

		expect(defaultProps.onChange).toHaveBeenCalledWith(["collection-1", "collection-2"])
	})

	it("calls onChange when collection is deselected", () => {
		render(<CollectionSelector {...defaultProps} enabledCollections={["collection-1", "collection-2"]} />)

		const checkboxes = screen.getAllByTestId("collection-checkbox")
		// checkboxes[0] is for collection-1, click to deselect
		fireEvent.click(checkboxes[0])

		expect(defaultProps.onChange).toHaveBeenCalledWith(["collection-2"])
	})

	it("disables checkboxes when disabled prop is true", () => {
		render(<CollectionSelector {...defaultProps} disabled={true} />)

		const checkboxes = screen.getAllByTestId("collection-checkbox")
		expect(checkboxes[0]).toBeDisabled()
	})

	it("renders current project badge", () => {
		render(<CollectionSelector {...defaultProps} />)

		expect(screen.getByText("Current Project")).toBeInTheDocument()
	})

	it("renders select all button", () => {
		render(<CollectionSelector {...defaultProps} />)

		expect(screen.getByText("Select All")).toBeInTheDocument()
	})

	it("selects all collections when select all is clicked", () => {
		render(<CollectionSelector {...defaultProps} />)

		const selectAllButton = screen.getByText("Select All")
		fireEvent.click(selectAllButton)

		expect(defaultProps.onChange).toHaveBeenCalledWith(["collection-1", "collection-2", "collection-3"])
	})

	it("deselects all collections when deselect all is clicked", () => {
		render(
			<CollectionSelector
				{...defaultProps}
				enabledCollections={["collection-1", "collection-2", "collection-3"]}
			/>,
		)

		const deselectAllButton = screen.getByText("Deselect All")
		fireEvent.click(deselectAllButton)

		// Should keep only the current project collection
		expect(defaultProps.onChange).toHaveBeenCalledWith(["collection-1"])
	})

	it("shows collection summary", () => {
		render(<CollectionSelector {...defaultProps} />)

		expect(screen.getByText("1 of 3 collections selected")).toBeInTheDocument()
	})
})
