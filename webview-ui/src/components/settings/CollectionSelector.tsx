import React from "react"
import { useAppTranslation } from "@/i18n/TranslationContext"
import { Checkbox } from "@/components/ui"
import { cn } from "@/lib/utils"
import { Database, Check, AlertCircle } from "lucide-react"
import type { QdrantCollectionInfo } from "@roo-code/types"

interface CollectionSelectorProps {
	/** Available collections from Qdrant server */
	availableCollections: QdrantCollectionInfo[]
	/** Currently enabled collection names */
	enabledCollections: string[]
	/** Callback when enabled collections change */
	onChange: (enabledCollections: string[]) => void
	/** Whether the selector is disabled */
	disabled?: boolean
	/** Optional className for styling */
	className?: string
}

/**
 * Component for selecting which Qdrant collections to include in code search.
 * Displays a list of available collections with checkboxes, highlighting the current project's collection.
 */
export const CollectionSelector: React.FC<CollectionSelectorProps> = ({
	availableCollections,
	enabledCollections,
	onChange,
	disabled = false,
	className,
}) => {
	const { t } = useAppTranslation()

	const handleToggleCollection = (collectionName: string) => {
		if (disabled) return

		const newEnabledCollections = enabledCollections.includes(collectionName)
			? enabledCollections.filter((name) => name !== collectionName)
			: [...enabledCollections, collectionName]

		onChange(newEnabledCollections)
	}

	const handleToggleAll = () => {
		if (disabled) return

		const allSelected = availableCollections.every((col) => enabledCollections.includes(col.name))

		if (allSelected) {
			// Deselect all except current project
			const currentProject = availableCollections.find((col) => col.isCurrentProject)
			onChange(currentProject ? [currentProject.name] : [])
		} else {
			// Select all
			onChange(availableCollections.map((col) => col.name))
		}
	}

	const allSelected =
		availableCollections.length > 0 && availableCollections.every((col) => enabledCollections.includes(col.name))
	const _someSelected = availableCollections.some((col) => enabledCollections.includes(col.name)) && !allSelected // kilocode_change - for future indeterminate state

	if (availableCollections.length === 0) {
		return (
			<div className={cn("flex flex-col gap-2", className)}>
				<div className="flex items-center gap-2 text-vscode-descriptionForeground">
					<AlertCircle className="w-4 h-4" />
					<span className="text-sm">
						{t("settings:codebaseIndex.noCollectionsAvailable", {
							defaultValue: "No collections available",
						})}
					</span>
				</div>
			</div>
		)
	}

	return (
		<div className={cn("flex flex-col gap-3", className)}>
			{/* Header with select all */}
			<div className="flex items-center justify-between">
				<div className="flex items-center gap-2">
					<Database className="w-4 h-4 text-vscode-foreground" />
					<span className="text-sm font-medium text-vscode-foreground">
						{t("settings:codebaseIndex.availableCollections", { defaultValue: "Available Collections" })}
					</span>
				</div>
				<button
					onClick={handleToggleAll}
					disabled={disabled}
					className={cn(
						"text-xs px-2 py-1 rounded",
						"text-vscode-foreground hover:bg-vscode-button-hoverBackground",
						"disabled:opacity-50 disabled:cursor-not-allowed",
						"transition-colors",
					)}>
					{allSelected
						? t("settings:codebaseIndex.deselectAll", { defaultValue: "Deselect All" })
						: t("settings:codebaseIndex.selectAll", { defaultValue: "Select All" })}
				</button>
			</div>

			{/* Collection list */}
			<div className="flex flex-col gap-1 max-h-60 overflow-y-auto border border-vscode-panel-border rounded p-2">
				{availableCollections.map((collection) => {
					const isEnabled = enabledCollections.includes(collection.name)
					const isCurrentProject = collection.isCurrentProject

					return (
						<div
							key={collection.name}
							className={cn(
								"flex items-center gap-3 p-2 rounded cursor-pointer",
								"hover:bg-vscode-list-hoverBackground",
								"transition-colors",
								disabled && "opacity-50 cursor-not-allowed",
								isCurrentProject && "bg-vscode-list-activeSelectionBackground/30",
							)}
							onClick={() => handleToggleCollection(collection.name)}>
							<Checkbox
								checked={isEnabled}
								onCheckedChange={() => handleToggleCollection(collection.name)}
								disabled={disabled}
								className="shrink-0"
							/>
							<div className="flex flex-col gap-0.5 flex-1 min-w-0">
								<div className="flex items-center gap-2">
									<span
										className={cn(
											"text-sm truncate",
											isEnabled
												? "text-vscode-foreground font-medium"
												: "text-vscode-descriptionForeground",
										)}>
										{collection.name}
									</span>
									{isCurrentProject && (
										<span
											className={cn(
												"text-xs px-1.5 py-0.5 rounded-full",
												"bg-vscode-badge-background text-vscode-badge-foreground",
											)}>
											{t("settings:codebaseIndex.currentProject", {
												defaultValue: "Current Project",
											})}
										</span>
									)}
								</div>
								<div className="flex items-center gap-3 text-xs text-vscode-descriptionForeground">
									<span>
										{t("settings:codebaseIndex.pointsCount", {
											count: collection.pointsCount,
											defaultValue: "{{count}} points",
										})}
									</span>
									<span>•</span>
									<span>
										{t("settings:codebaseIndex.vectorSize", {
											size: collection.vectorSize,
											defaultValue: "{{size}}d",
										})}
									</span>
									{collection.status && collection.status !== "green" && (
										<>
											<span>•</span>
											<span className="text-vscode-errorForeground">{collection.status}</span>
										</>
									)}
								</div>
							</div>
							{isEnabled && <Check className="w-4 h-4 text-vscode-foreground shrink-0" />}
						</div>
					)
				})}
			</div>

			{/* Summary */}
			<div className="text-xs text-vscode-descriptionForeground">
				{t("settings:codebaseIndex.selectedCollectionsSummary", {
					selected: enabledCollections.length,
					total: availableCollections.length,
					defaultValue: "{{selected}} of {{total}} collections selected",
				})}
			</div>
		</div>
	)
}
