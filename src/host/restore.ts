import * as vscode from 'vscode';
import type { PositionJson, ResourceRef, SnapshotFile, SnapshotTab, ViewStateJson } from '../core/model';
import { countLayoutLeaves, isEditorLayoutTree } from '../core/serialize';
import type { SnapshotSettings } from '../core/settings';
import { isRelativeRef, resolveResourceRef } from './resources';

export interface SkippedTab {
	label: string;
	reason: string;
}

export interface RestoreResult {
	status: 'loaded' | 'cancelled' | 'failed';
	/** Number of tabs opened (including diff/notebook/custom editors). */
	opened: number;
	skipped: SkippedTab[];
	message?: string;
}

type ResolvedTab =
	| { kind: 'text'; uri: vscode.Uri }
	| { kind: 'diff'; original: vscode.Uri; modified: vscode.Uri; label?: string; notebook?: boolean }
	| { kind: 'notebook'; uri: vscode.Uri }
	| { kind: 'custom'; uri: vscode.Uri; viewType: string };

interface PlannedTab {
	label: string;
	source: SnapshotTab;
	resolved: ResolvedTab;
}

interface PlannedGroup {
	tabs: PlannedTab[];
	activeTab: number;
}

interface Plan {
	groups: PlannedGroup[];
	activeGroup: number;
}

interface OpenOptions {
	viewColumn: vscode.ViewColumn;
	preserveFocus: boolean;
	preview: boolean;
}

type OpenOutcome = { ok: true; editor?: vscode.TextEditor } | { ok: false; error: string };

function describeResource(ref: ResourceRef): string {
	if (typeof ref.folder === 'string' && typeof ref.path === 'string') {
		return `${ref.folder}/${ref.path}`;
	}
	return typeof ref.uri === 'string' ? ref.uri : '未知资源';
}

function describeTab(tab: SnapshotTab): string {
	switch (tab.kind) {
		case 'text':
		case 'notebook':
			return describeResource(tab.resource);
		case 'custom':
			return `${describeResource(tab.resource)} (${tab.viewType})`;
		case 'diff':
			return tab.label || `${describeResource(tab.modified)} ↔ ${describeResource(tab.original)}`;
	}
}

async function resolveForRestore(ref: ResourceRef, folders: readonly vscode.WorkspaceFolder[]): Promise<vscode.Uri | undefined> {
	const uri = resolveResourceRef(ref, folders);
	if (!uri) {
		return undefined;
	}
	const relative = isRelativeRef(ref);
	const fileLike = uri.scheme === 'file' || uri.scheme === 'vscode-remote';
	if (relative || fileLike) {
		try {
			await vscode.workspace.fs.stat(uri);
		} catch {
			return undefined;
		}
	}
	return uri;
}

async function planTab(
	tab: SnapshotTab,
	settings: SnapshotSettings,
	folders: readonly vscode.WorkspaceFolder[],
	skipped: SkippedTab[],
): Promise<PlannedTab | undefined> {
	const label = describeTab(tab);
	const skip = (reason: string): undefined => {
		skipped.push({ label, reason });
		return undefined;
	};

	switch (tab.kind) {
		case 'text': {
			const uri = await resolveForRestore(tab.resource, folders);
			if (!uri) {
				return skip('文件不存在或无法解析');
			}
			return { label, source: tab, resolved: { kind: 'text', uri } };
		}
		case 'diff': {
			if (tab.notebook && !settings.captureTabsNotebook) {
				return skip('已在设置中禁用 notebook 标签页');
			}
			if (!tab.notebook && !settings.captureTabsDiff) {
				return skip('已在设置中禁用 diff 标签页');
			}
			const original = await resolveForRestore(tab.original, folders);
			if (!original) {
				return skip('diff 原始侧不存在或无法解析');
			}
			const modified = await resolveForRestore(tab.modified, folders);
			if (!modified) {
				return skip('diff 修改侧不存在或无法解析');
			}
			return {
				label,
				source: tab,
				resolved: { kind: 'diff', original, modified, label: tab.label, notebook: tab.notebook },
			};
		}
		case 'notebook': {
			if (!settings.captureTabsNotebook) {
				return skip('已在设置中禁用 notebook 标签页');
			}
			const uri = await resolveForRestore(tab.resource, folders);
			if (!uri) {
				return skip('文件不存在或无法解析');
			}
			return { label, source: tab, resolved: { kind: 'notebook', uri } };
		}
		case 'custom': {
			if (!settings.captureTabsCustom) {
				return skip('已在设置中禁用自定义编辑器标签页');
			}
			const uri = await resolveForRestore(tab.resource, folders);
			if (!uri) {
				return skip('文件不存在或无法解析');
			}
			return { label, source: tab, resolved: { kind: 'custom', uri, viewType: tab.viewType } };
		}
	}
}

async function planSnapshot(
	file: SnapshotFile,
	settings: SnapshotSettings,
	folders: readonly vscode.WorkspaceFolder[],
	skipped: SkippedTab[],
): Promise<Plan> {
	const groups: PlannedGroup[] = [];
	for (const group of file.groups) {
		const tabs: PlannedTab[] = [];
		let activeTab = -1;
		for (let index = 0; index < group.tabs.length; index++) {
			const planned = await planTab(group.tabs[index], settings, folders, skipped);
			if (!planned) {
				continue;
			}
			if (index === group.activeTab) {
				activeTab = tabs.length;
			}
			tabs.push(planned);
		}
		groups.push({ tabs, activeTab });
	}
	return { groups, activeGroup: file.activeGroup };
}

async function openPlanned(planned: PlannedTab, options: OpenOptions): Promise<OpenOutcome> {
	const resolved = planned.resolved;
	try {
		switch (resolved.kind) {
			case 'text': {
				const document = await vscode.workspace.openTextDocument(resolved.uri);
				const editor = await vscode.window.showTextDocument(document, {
					viewColumn: options.viewColumn,
					preserveFocus: options.preserveFocus,
					preview: options.preview,
				});
				return { ok: true, editor };
			}
			case 'diff': {
				await vscode.commands.executeCommand('vscode.diff', resolved.original, resolved.modified, resolved.label, {
					viewColumn: options.viewColumn,
					preserveFocus: options.preserveFocus,
					preview: options.preview,
				});
				return { ok: true };
			}
			case 'notebook': {
				const document = await vscode.workspace.openNotebookDocument(resolved.uri);
				await vscode.window.showNotebookDocument(document, {
					viewColumn: options.viewColumn,
					preserveFocus: options.preserveFocus,
					preview: options.preview,
				});
				return { ok: true };
			}
			case 'custom': {
				await vscode.commands.executeCommand('vscode.openWith', resolved.uri, resolved.viewType, {
					viewColumn: options.viewColumn,
					preserveFocus: options.preserveFocus,
					preview: options.preview,
				});
				return { ok: true };
			}
		}
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

function clampPosition(document: vscode.TextDocument, position: PositionJson): vscode.Position {
	const rawLine = Number.isFinite(position.line) ? Math.floor(position.line) : 0;
	const line = Math.min(Math.max(0, rawLine), Math.max(0, document.lineCount - 1));
	const lineLength = document.lineCount > 0 ? document.lineAt(line).text.length : 0;
	const rawCharacter = Number.isFinite(position.character) ? Math.floor(position.character) : 0;
	return new vscode.Position(line, Math.min(Math.max(0, rawCharacter), lineLength));
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function applyViewState(editor: vscode.TextEditor, viewState: ViewStateJson): Promise<void> {
	try {
		const selections = viewState.selections.map(
			(selection) =>
				new vscode.Selection(
					clampPosition(editor.document, selection.start),
					clampPosition(editor.document, selection.end),
				),
		);
		if (selections.length > 0) {
			editor.selections = selections;
		}
		// Setting the selections reveals the caret asynchronously; wait for that reveal
		// before scrolling back to the captured top line, otherwise it overrides the scroll.
		await delay(100);
		const desiredTop = clampPosition(editor.document, viewState.visibleTop).line;
		let target = desiredTop;
		const tried = new Set<number>();
		// In some VS Code builds revealRange(AtTop) leaves a few lines above the target
		// line. Correct iteratively until the first visible line matches (best effort).
		for (let attempt = 0; attempt < 6; attempt++) {
			if (tried.has(target)) {
				break;
			}
			tried.add(target);
			const position = new vscode.Position(target, 0);
			editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.AtTop);
			await delay(100);
			const actual = editor.visibleRanges[0]?.start.line;
			if (actual === undefined || actual === desiredTop) {
				break;
			}
			const next = Math.min(Math.max(0, target + (desiredTop - actual)), Math.max(0, editor.document.lineCount - 1));
			if (next === target) {
				break;
			}
			target = next;
		}
	} catch {
		// View state is best effort only.
	}
}

const FOCUS_GROUP_COMMANDS = [
	'workbench.action.focusFirstEditorGroup',
	'workbench.action.focusSecondEditorGroup',
	'workbench.action.focusThirdEditorGroup',
	'workbench.action.focusFourthEditorGroup',
	'workbench.action.focusFifthEditorGroup',
	'workbench.action.focusSixthEditorGroup',
	'workbench.action.focusSeventhEditorGroup',
	'workbench.action.focusEighthEditorGroup',
];

async function focusEditorGroup(index: number): Promise<void> {
	const command =
		index < FOCUS_GROUP_COMMANDS.length ? FOCUS_GROUP_COMMANDS[index] : 'workbench.action.focusLastEditorGroup';
	try {
		await vscode.commands.executeCommand(command);
	} catch {
		// Best effort.
	}
}

function dirtyTabs(): vscode.Tab[] {
	return vscode.window.tabGroups.all.flatMap((group) => group.tabs.filter((tab) => tab.isDirty));
}

function tabKey(tab: vscode.Tab): string {
	const input = tab.input;
	if (input instanceof vscode.TabInputText) {
		return `text:${input.uri.toString()}`;
	}
	if (input instanceof vscode.TabInputTextDiff) {
		return `diff:${input.original.toString()}|${input.modified.toString()}`;
	}
	if (input instanceof vscode.TabInputNotebookDiff) {
		return `ndiff:${input.original.toString()}|${input.modified.toString()}`;
	}
	if (input instanceof vscode.TabInputNotebook) {
		return `nb:${input.uri.toString()}`;
	}
	if (input instanceof vscode.TabInputCustom) {
		return `custom:${input.viewType}:${input.uri.toString()}`;
	}
	return `other:${tab.group.viewColumn}:${tab.label}`;
}

async function promptDirtyChoice(count: number): Promise<'save' | 'discard' | 'cancel'> {
	const choice = await vscode.window.showWarningMessage(
		`加载快照将替换当前所有编辑器，其中有 ${count} 个未保存的编辑器。是否先保存？`,
		{
			modal: true,
			detail: '“保存并加载”会保存全部未保存的文件；“放弃更改并加载”会丢弃未保存的文件更改（未命名草稿会单独弹窗确认）。',
		},
		'保存并加载',
		'放弃更改并加载',
	);
	if (choice === '保存并加载') {
		return 'save';
	}
	if (choice === '放弃更改并加载') {
		return 'discard';
	}
	return 'cancel';
}

/** Tries to discard a dirty tab by reverting its file-backed text document (no dialog). */
async function tryRevertTab(tab: vscode.Tab): Promise<boolean> {
	const input = tab.input;
	let uri: vscode.Uri | undefined;
	if (input instanceof vscode.TabInputText) {
		uri = input.uri;
	} else if (input instanceof vscode.TabInputTextDiff) {
		uri = input.modified;
	}
	if (!uri || (uri.scheme !== 'file' && uri.scheme !== 'vscode-remote')) {
		return false;
	}
	try {
		const document = await vscode.workspace.openTextDocument(uri);
		await vscode.window.showTextDocument(document, {
			viewColumn: tab.group.viewColumn,
			preserveFocus: false,
			preview: false,
		});
		await vscode.commands.executeCommand('workbench.action.files.revert');
		return true;
	} catch {
		return false;
	}
}

async function discardDirtyTabs(): Promise<boolean> {
	const attempted = new Set<string>();
	for (let guard = 0; guard < 200; guard++) {
		const dirty = dirtyTabs();
		if (dirty.length === 0) {
			return true;
		}
		const next = dirty.find((tab) => !attempted.has(tabKey(tab)));
		if (!next) {
			return false;
		}
		const key = tabKey(next);
		attempted.add(key);

		const reverted = await tryRevertTab(next);
		if (reverted && !dirtyTabs().some((tab) => tabKey(tab) === key)) {
			continue;
		}

		// Fallback for tabs that cannot be reverted (untitled drafts, notebooks, ...):
		// let VS Code's native Save / Don't Save / Cancel dialog decide.
		const fresh = dirtyTabs().find((tab) => tabKey(tab) === key);
		if (fresh) {
			let closed = false;
			try {
				closed = await vscode.window.tabGroups.close(fresh);
			} catch {
				closed = false;
			}
			if (!closed) {
				return false;
			}
		}
	}
	return dirtyTabs().length === 0;
}

async function closeAllEditorGroups(): Promise<boolean> {
	const groups = [...vscode.window.tabGroups.all];
	if (groups.length > 0) {
		try {
			await vscode.window.tabGroups.close(groups);
		} catch {
			// Fall through to the verification below.
		}
	}
	if (vscode.window.tabGroups.all.some((group) => group.tabs.length > 0)) {
		try {
			await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		} catch {
			// Fall through to the return value.
		}
	}
	return !vscode.window.tabGroups.all.some((group) => group.tabs.length > 0);
}

async function prepareEditorArea(): Promise<{ ok: boolean; message?: string }> {
	const dirty = dirtyTabs();
	if (dirty.length > 0) {
		const choice = await promptDirtyChoice(dirty.length);
		if (choice === 'cancel') {
			return { ok: false, message: '已取消加载快照' };
		}
		if (choice === 'save') {
			let saved = false;
			try {
				saved = await vscode.workspace.saveAll(true);
			} catch {
				saved = false;
			}
			if (!saved) {
				return { ok: false, message: '保存未完成，已取消加载快照' };
			}
			if (dirtyTabs().length > 0) {
				return { ok: false, message: '仍有未保存的编辑器，已取消加载快照' };
			}
		} else {
			const discarded = await discardDirtyTabs();
			if (!discarded) {
				return { ok: false, message: '已取消加载快照' };
			}
		}
	}
	if (dirtyTabs().length > 0) {
		return { ok: false, message: '仍有未保存的编辑器，已取消加载快照' };
	}
	if (!(await closeAllEditorGroups())) {
		return { ok: false, message: '无法关闭当前编辑器，已取消加载快照' };
	}
	return { ok: true };
}

/**
 * Replaces the current window's editor area with the given snapshot.
 * Dirty editors are handled interactively (save / discard / cancel).
 */
export async function restoreSnapshot(file: SnapshotFile, settings: SnapshotSettings): Promise<RestoreResult> {
	const skipped: SkippedTab[] = [];
	const folders = vscode.workspace.workspaceFolders ?? [];
	const plan = await planSnapshot(file, settings, folders, skipped);

	const prepared = await prepareEditorArea();
	if (!prepared.ok) {
		return { status: 'cancelled', opened: 0, skipped, message: prepared.message };
	}

	if (
		settings.captureLayoutGeometry &&
		file.layout &&
		isEditorLayoutTree(file.layout) &&
		countLayoutLeaves(file.layout) === plan.groups.length
	) {
		try {
			await vscode.commands.executeCommand('vscode.setEditorLayout', file.layout);
		} catch {
			// Fall back to restoring groups by opening editors in view columns.
		}
	}

	const openedTabs: boolean[][] = plan.groups.map((group) => group.tabs.map(() => false));
	let opened = 0;

	for (let groupIndex = 0; groupIndex < plan.groups.length; groupIndex++) {
		const group = plan.groups[groupIndex];
		if (groupIndex >= 9) {
			for (const planned of group.tabs) {
				skipped.push({ label: planned.label, reason: '编辑器组超过 9 个，无法恢复' });
			}
			continue;
		}
		const viewColumn = (groupIndex + 1) as vscode.ViewColumn;
		for (let tabIndex = 0; tabIndex < group.tabs.length; tabIndex++) {
			const planned = group.tabs[tabIndex];
			const outcome = await openPlanned(planned, {
				viewColumn,
				preserveFocus: true,
				preview: planned.source.preview,
			});
			if (!outcome.ok) {
				skipped.push({ label: planned.label, reason: outcome.error });
				continue;
			}
			opened++;
			openedTabs[groupIndex][tabIndex] = true;
			if (
				outcome.editor &&
				planned.source.kind === 'text' &&
				planned.source.viewState &&
				settings.captureViewState
			) {
				await applyViewState(outcome.editor, planned.source.viewState);
			}
		}

		// Pinned tabs cannot be pinned through the API: focus the group, make the tab
		// active and run the built-in pin command. Pinned tabs are restored in display
		// order so their relative order is kept.
		for (let tabIndex = 0; tabIndex < group.tabs.length; tabIndex++) {
			const planned = group.tabs[tabIndex];
			if (!openedTabs[groupIndex][tabIndex] || !planned.source.pinned) {
				continue;
			}
			await focusEditorGroup(groupIndex);
			const outcome = await openPlanned(planned, {
				viewColumn,
				preserveFocus: false,
				preview: false,
			});
			if (outcome.ok) {
				try {
					await vscode.commands.executeCommand('workbench.action.pinEditor');
				} catch {
					// Best effort.
				}
			}
		}

		const activeTabIndex = group.activeTab;
		if (
			activeTabIndex >= 0 &&
			activeTabIndex < group.tabs.length &&
			openedTabs[groupIndex][activeTabIndex]
		) {
			const activeTab = group.tabs[activeTabIndex];
			await openPlanned(activeTab, {
				viewColumn,
				preserveFocus: true,
				preview: activeTab.source.preview,
			});
		}
	}

	// Focus the group that was active when the snapshot was taken. Each group's active
	// tab was already selected above with preserveFocus, so only the group focus is needed.
	if (plan.activeGroup >= 0 && plan.activeGroup < plan.groups.length) {
		await focusEditorGroup(plan.activeGroup);
	}

	return { status: 'loaded', opened, skipped };
}
