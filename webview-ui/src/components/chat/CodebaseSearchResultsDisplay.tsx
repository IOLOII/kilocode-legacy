import React, { useState } from "react"
import CodebaseSearchResult from "./CodebaseSearchResult"
import { Trans, useTranslation } from "react-i18next"
import { AlertTriangle } from "lucide-react"

interface CodebaseSearchResultsDisplayProps {
	results: Array<{
		filePath: string
		displayPath?: string // kilocode_change: relative path for display
		score: number
		startLine: number
		endLine: number
		codeChunk: string
	}>
	status?: {
		systemStatus: string
		message: string
		processedItems: number
		totalItems: number
		currentItemUnit: string
	}
}

const CodebaseSearchResultsDisplay: React.FC<CodebaseSearchResultsDisplayProps> = ({ results, status }) => {
	const [codebaseSearchResultsExpanded, setCodebaseSearchResultsExpanded] = useState(false)
	const { t } = useTranslation("chat")

	// Check if search failed due to service not being ready
	const isServiceNotReady = status && status.systemStatus !== "Indexed"

	return (
		<div className="flex flex-col -mt-4 gap-1">
			<div
				onClick={() => setCodebaseSearchResultsExpanded(!codebaseSearchResultsExpanded)}
				className="cursor-pointer flex items-center justify-between px-2 py-2 border bg-[var(--vscode-editor-background)] border-[var(--vscode-editorGroup-border)]">
				<span>
					<Trans
						i18nKey="chat:codebaseSearch.didSearch"
						count={results.length}
						values={{ count: results.length }}
					/>
				</span>
				<span className={`codicon codicon-chevron-${codebaseSearchResultsExpanded ? "up" : "down"}`}></span>
			</div>

			{/* Show warning when service is not ready */}
			{isServiceNotReady && (
				<div className="flex items-center gap-2 px-2 py-2 bg-[var(--vscode-inputValidation-warningBackground)] border border-[var(--vscode-inputValidation-warningBorder)] text-[var(--vscode-inputValidation-warningForeground)]">
					<AlertTriangle className="size-4 flex-shrink-0" />
					<span className="text-sm">
						{t("chat:codebaseSearch.serviceNotReady", { message: status.message })}
					</span>
				</div>
			)}

			{codebaseSearchResultsExpanded && (
				<div className="flex flex-col gap-1">
					{results.map((result, idx) => (
						<CodebaseSearchResult
							key={idx}
							filePath={result.filePath}
							displayPath={result.displayPath || result.filePath} // kilocode_change: use displayPath for UI
							score={result.score}
							startLine={result.startLine}
							endLine={result.endLine}
							language="plaintext"
							snippet={result.codeChunk}
						/>
					))}
				</div>
			)}
		</div>
	)
}

export default CodebaseSearchResultsDisplay
