import * as vscode from 'vscode';
import {
	SNAPSHOT_VERSION,
	type EditorLayoutTree,
	type SnapshotGroup,
	type SnapshotPayload,
	type SnapshotTab,
	type TextTab,
	type ViewStateJson,
} from '../core/model';
import { countLayoutLeaves, isEditorLayoutTree } from '../core/serialize';
import type { SnapshotSettings } from '../core/settings';
import { makeResourceRef } from './resources';

function toPositionJson(position: vscode.Position): { line: number; character: number } {
	return { line: position.line, character: position.character };
}

function buildViewState(editor: vscode.TextEditor): ViewStateJson {
	const primary = editor.selection;
	// The last selection is the primary one in the VS Code API; keep that convention.
	const ordered = [...editor.selections.filter((selection) => !selection.isEqual(primary)), primary];
	const visibleTop = editor.visibleRanges.length > 0 ? editor.visibleRanges[0].start : new vscode.Position(0, 0);
	return {
		selections: ordered.map((selection) => ({
			start: toPositionJson(selection.start),
			end: toPositionJson(selection.end),
		})),
		visibleTop: toPositionJson(visibleTop),
	};
}

function tabFlags(tab: vscode.Tab): { pinned: boolean; preview: boolean } {
	return { pinned: tab.isPinned, preview: tab.isPreview };
}

function buildTab(
	tab: vscode.Tab,
	settings: SnapshotSettings,
	folders: readonly vscode.WorkspaceFolder[],
	visibleEditors: vscode.TextEditor[],
): SnapshotTab | undefined {
	const input = tab.input;
	const flags = tabFlags(tab);

	if (input instanceof vscode.TabInputText) {
		const resource = makeResourceRef(input.uri, folders);
		if (!resource) {
			return undefined;
		}
		const result: TextTab = { kind: 'text', resource, ...flags };
		if (settings.captureViewState && tab.isActive) {
			const key = input.uri.toString();
			const index = visibleEditors.findIndex((editor) => editor.document.uri.toString() === key);
			if (index >= 0) {
				const [editor] = visibleEditors.splice(index, 1);
				result.viewState = buildViewState(editor);
			}
		}
		return result;
	}

	if (input instanceof vscode.TabInputTextDiff) {
		if (!settings.captureTabsDiff) {
			return undefined;
		}
		const original = makeResourceRef(input.original, folders);
		const modified = makeResourceRef(input.modified, folders);
		if (!original || !modified) {
			return undefined;
		}
		return { kind: 'diff', original, modified, label: tab.label, ...flags };
	}

	if (input instanceof vscode.TabInputNotebookDiff) {
		if (!settings.captureTabsNotebook) {
			return undefined;
		}
		const original = makeResourceRef(input.original, folders);
		const modified = makeResourceRef(input.modified, folders);
		if (!original || !modified) {
			return undefined;
		}
		return { kind: 'diff', original, modified, label: tab.label, notebook: true, ...flags };
	}

	if (input instanceof vscode.TabInputNotebook) {
		if (!settings.captureTabsNotebook) {
			return undefined;
		}
		const resource = makeResourceRef(input.uri, folders);
		if (!resource) {
			return undefined;
		}
		return { kind: 'notebook', resource, ...flags };
	}

	if (input instanceof vscode.TabInputCustom) {
		if (!settings.captureTabsCustom) {
			return undefined;
		}
		const resource = makeResourceRef(input.uri, folders);
		if (!resource) {
			return undefined;
		}
		return { kind: 'custom', resource, viewType: input.viewType, ...flags };
	}

	// Webviews, terminal tabs in the editor area and unknown inputs cannot be restored.
	return undefined;
}

async function captureLayout(): Promise<EditorLayoutTree | undefined> {
	try {
		const layout = await vscode.commands.executeCommand<unknown>('vscode.getEditorLayout');
		return isEditorLayoutTree(layout) ? layout : undefined;
	} catch {
		// Internal command unavailable (future VS Code version): fall back to viewColumn-only restore.
		return undefined;
	}
}

/** Captures the current window's editor area into a snapshot payload. */
export async function capturePayload(settings: SnapshotSettings): Promise<SnapshotPayload> {
	const folders = vscode.workspace.workspaceFolders ?? [];
	const visibleEditors = [...vscode.window.visibleTextEditors];
	const groups = [...vscode.window.tabGroups.all].sort((a, b) => a.viewColumn - b.viewColumn);

	const resultGroups: SnapshotGroup[] = [];
	let activeGroup = -1;

	groups.forEach((group, groupIndex) => {
		if (group.isActive) {
			activeGroup = groupIndex;
		}
		const tabs: SnapshotTab[] = [];
		let activeTab = -1;
		for (const tab of group.tabs) {
			const built = buildTab(tab, settings, folders, visibleEditors);
			if (!built) {
				continue;
			}
			if (tab.isActive) {
				activeTab = tabs.length;
			}
			tabs.push(built);
		}
		resultGroups.push({ tabs, activeTab });
	});

	if (activeGroup < 0 && resultGroups.length > 0) {
		activeGroup = 0;
	}

	const payload: SnapshotPayload = {
		version: SNAPSHOT_VERSION,
		activeGroup: resultGroups.length === 0 ? -1 : activeGroup,
		groups: resultGroups,
	};

	if (settings.captureLayoutGeometry) {
		const layout = await captureLayout();
		if (layout && countLayoutLeaves(layout) === resultGroups.length) {
			payload.layout = layout;
		}
	}

	return payload;
}
