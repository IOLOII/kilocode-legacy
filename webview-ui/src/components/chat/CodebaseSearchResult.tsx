import React from "react"
import { useTranslation } from "react-i18next"
import { vscode } from "@src/utils/vscode"
import { StandardTooltip } from "@/components/ui"

interface CodebaseSearchResultProps {
	filePath: string
	displayPath?: string // kilocode_change: relative path for display
	score: number
	startLine: number
	endLine: number
	snippet: string
	language: string
}

const CodebaseSearchResult: React.FC<CodebaseSearchResultProps> = ({
	filePath,
	displayPath,
	score,
	startLine,
	endLine,
}) => {
	// kilocode_change: Use displayPath for rendering, filePath for opening file
	const pathToDisplay = displayPath || filePath
	const { t } = useTranslation("chat")

	const handleClick = () => {
		console.log(filePath)
		// kilocode_change: Handle both absolute and relative paths
		// If filePath is already absolute (starts with / on Unix or drive letter on Windows),
		// use it directly. Otherwise, prepend "./" for relative paths.
		const isAbsolutePath = filePath.startsWith("/") || /^[a-zA-Z]:\\/.test(filePath)
		const pathToOpen = isAbsolutePath ? filePath : "./" + filePath
		vscode.postMessage({
			type: "openFile",
			text: pathToOpen,
			values: {
				line: startLine,
			},
		})
	}

	return (
		<StandardTooltip content={t("codebaseSearch.resultTooltip", { score: score.toFixed(3) })}>
			<div
				onClick={handleClick}
				className="p-2 border border-[var(--vscode-editorGroup-border)] cursor-pointer hover:bg-secondary hover:text-white">
				<div className="flex gap-2 items-center overflow-hidden">
					<span className="text-primary-300 whitespace-nowrap flex-shrink-0">
						{pathToDisplay.split("/").at(-1)}:
						{startLine === endLine ? startLine : `${startLine}-${endLine}`}
					</span>
					<span className="text-gray-500 truncate min-w-0 flex-1">
						{pathToDisplay.split("/").slice(0, -1).join("/")}
					</span>
					<span className="text-xs text-vscode-descriptionForeground whitespace-nowrap ml-auto opacity-60">
						{score.toFixed(3)}
					</span>
				</div>
			</div>
		</StandardTooltip>
	)
}

export default CodebaseSearchResult
