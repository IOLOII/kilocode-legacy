import React, { useState, useEffect } from "react"
import { useAppTranslation } from "@/i18n/TranslationContext"
import { CollectionSelector } from "@/components/settings/CollectionSelector"
import { vscode } from "@/utils/vscode"
import type { QdrantCollectionInfo } from "@roo-code/types"
import { Button } from "@/components/ui"
import { Database } from "lucide-react"

/**
 * Section component for managing Qdrant collections selection
 * This component handles fetching available collections and managing enabled collections
 */
export const CollectionSelectorSection: React.FC = () => {
	const { t } = useAppTranslation()
	const [availableCollections, setAvailableCollections] = useState<QdrantCollectionInfo[]>([])
	const [enabledCollections, setEnabledCollections] = useState<string[]>([])
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<string | null>(null)

	// Fetch available collections when component mounts
	useEffect(() => {
		fetchCollections()
	}, [])

	// Listen for messages from extension
	useEffect(() => {
		const handleMessage = (event: MessageEvent) => {
			if (event.data.type === "availableCollections") {
				setAvailableCollections(event.data.collections || [])
				setEnabledCollections(event.data.enabledCollections || [])
				setIsLoading(false)
				setError(null)
			} else if (event.data.type === "availableCollectionsError") {
				setError(event.data.error || t("settings:codebaseIndex.fetchCollectionsError"))
				setIsLoading(false)
			} else if (event.data.type === "enabledCollectionsUpdated") {
				// Confirmation that collections were updated
				console.log("Enabled collections updated:", event.data.collections)
			}
		}

		window.addEventListener("message", handleMessage)
		return () => window.removeEventListener("message", handleMessage)
	}, [t])

	const fetchCollections = () => {
		setIsLoading(true)
		setError(null)
		vscode.postMessage({ type: "getAvailableCollections" })
	}

	const handleEnabledCollectionsChange = (collections: string[]) => {
		setEnabledCollections(collections)
		// Send update to extension
		vscode.postMessage({
			type: "updateEnabledCollections",
			collections,
		})
	}

	if (isLoading && availableCollections.length === 0) {
		return (
			<div className="flex items-center gap-2 text-vscode-descriptionForeground p-4">
				<div className="animate-spin w-4 h-4 border-2 border-vscode-foreground border-t-transparent rounded-full" />
				<span>{t("settings:codebaseIndex.loadingCollections")}</span>
			</div>
		)
	}

	if (error) {
		return (
			<div className="flex flex-col gap-2 p-4">
				<div className="text-vscode-errorForeground">{error}</div>
				<Button onClick={fetchCollections} variant="secondary" size="sm">
					{t("settings:codebaseIndex.retry")}
				</Button>
			</div>
		)
	}

	return (
		<div className="space-y-4">
			<div className="flex items-center justify-between">
				<div className="flex items-center gap-2">
					<Database className="w-5 h-5 text-vscode-foreground" />
					<h3 className="text-lg font-medium text-vscode-foreground">
						{t("settings:codebaseIndex.collectionSelectionTitle")}
					</h3>
				</div>
				<Button onClick={fetchCollections} variant="ghost" size="sm" disabled={isLoading}>
					{isLoading ? t("settings:codebaseIndex.refreshing") : t("settings:codebaseIndex.refresh")}
				</Button>
			</div>

			<p className="text-sm text-vscode-descriptionForeground">
				{t("settings:codebaseIndex.collectionSelectionDescription")}
			</p>

			<CollectionSelector
				availableCollections={availableCollections}
				enabledCollections={enabledCollections}
				onChange={handleEnabledCollectionsChange}
				disabled={isLoading}
			/>
		</div>
	)
}
