import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { buildSnapshotFile, hashSnapshot, parseSnapshot, payloadOf, serializeSnapshot } from '../../core/serialize';
import type { ResourceRef, SnapshotFile, SnapshotPayload, SnapshotTab } from '../../core/model';

const CONFIG_SECTION = 'editorStateSnapshot';
const GLOBAL_TEST_KEYS = [
	'autoSave.enabled',
	'autoSave.onChange',
	'autoSave.debounceMs',
	'autoSave.onConflict',
	'capture.layoutGeometry',
	'capture.viewState',
	'capture.tabs.diff',
	'capture.tabs.notebook',
	'capture.tabs.custom',
];

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function workspaceUri(relativePath: string): vscode.Uri {
	const folder = vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		throw new Error('test workspace folder missing');
	}
	return vscode.Uri.joinPath(folder.uri, ...relativePath.split('/'));
}

function stateFileUri(): vscode.Uri {
	return workspaceUri('.vscode/editor-state.json');
}

function sortedGroups(): readonly vscode.TabGroup[] {
	return [...vscode.window.tabGroups.all].sort((a, b) => a.viewColumn - b.viewColumn);
}

function tabUri(tab: vscode.Tab): string {
	const input = tab.input;
	if (input instanceof vscode.TabInputText) {
		return input.uri.toString();
	}
	if (input instanceof vscode.TabInputNotebook) {
		return input.uri.toString();
	}
	if (input instanceof vscode.TabInputCustom) {
		return input.uri.toString();
	}
	if (input instanceof vscode.TabInputTextDiff) {
		return `${input.original.toString()} <-> ${input.modified.toString()}`;
	}
	return '';
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 8000, label = 'condition'): Promise<void> {
	const started = Date.now();
	for (;;) {
		if (await check()) {
			return;
		}
		if (Date.now() - started > timeoutMs) {
			throw new Error(`timed out waiting for ${label}`);
		}
		await sleep(50);
	}
}

async function closeAllEditors(): Promise<void> {
	await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	if (vscode.window.tabGroups.all.some((group) => group.tabs.length > 0)) {
		await vscode.window.tabGroups.close(vscode.window.tabGroups.all);
	}
	await waitFor(() => vscode.window.tabGroups.all.every((group) => group.tabs.length === 0), 8000, 'all editors closed');
}

async function readDiskState(): Promise<{ text: string; file: SnapshotFile; hash: string } | undefined> {
	try {
		const bytes = await vscode.workspace.fs.readFile(stateFileUri());
		const text = new TextDecoder('utf-8').decode(bytes);
		const file = parseSnapshot(text);
		return { text, file, hash: hashSnapshot(file) };
	} catch (error) {
		if ((error as { code?: string }).code === 'FileNotFound') {
			return undefined;
		}
		throw error;
	}
}

async function writeDiskText(text: string): Promise<void> {
	await vscode.workspace.fs.writeFile(stateFileUri(), new TextEncoder().encode(text));
}

async function deleteStateFile(): Promise<void> {
	try {
		await vscode.workspace.fs.delete(stateFileUri());
	} catch (error) {
		if ((error as { code?: string }).code !== 'FileNotFound') {
			throw error;
		}
	}
}

async function readFileText(uri: vscode.Uri): Promise<string> {
	return new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
}

async function writeFileText(uri: vscode.Uri, text: string): Promise<void> {
	await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
}

async function seedSnapshot(...paths: string[]): Promise<void> {
	const payload: SnapshotPayload = {
		version: 1,
		activeGroup: 0,
		groups: [{ activeTab: 0, tabs: paths.map(textTab) }],
	};
	await writeDiskText(serializeSnapshot(buildSnapshotFile(payload, '2026-12-25T12:00:00.000Z')));
}

/**
 * VS Code refuses to show modal dialogs in test mode, so tests replace
 * `window.showWarningMessage` with a scripted answer for modal dialogs.
 */
async function withStubbedWarning<T>(answer: string | undefined, run: () => Promise<T>): Promise<T> {
	const windowObject = vscode.window as unknown as {
		showWarningMessage: (...args: unknown[]) => Thenable<string | undefined>;
	};
	const original = windowObject.showWarningMessage;
	windowObject.showWarningMessage = ((...args: unknown[]) => {
		const options = args[1] as vscode.MessageOptions | undefined;
		if (options && typeof options === 'object' && options.modal === true) {
			return Promise.resolve(answer) as Thenable<string | undefined>;
		}
		return original.apply(windowObject, args);
	}) as typeof windowObject.showWarningMessage;
	try {
		return await run();
	} finally {
		windowObject.showWarningMessage = original;
	}
}

async function openDirtyA(text: string): Promise<void> {
	const a = workspaceUri('a.txt');
	await vscode.window.showTextDocument(a, { viewColumn: vscode.ViewColumn.One, preview: false });
	const editor = vscode.window.activeTextEditor;
	assert.ok(editor, 'a.txt editor should be active');
	const inserted = await editor!.edit((builder) => builder.insert(new vscode.Position(0, 0), text));
	assert.equal(inserted, true);
	await waitFor(
		() => vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.isDirty)),
		5000,
		'dirty tab',
	);
}

async function setConfig(key: string, value: unknown): Promise<void> {
	await vscode.workspace.getConfiguration(CONFIG_SECTION).update(key, value, vscode.ConfigurationTarget.Global);
}

async function resetConfig(): Promise<void> {
	for (const key of GLOBAL_TEST_KEYS) {
		await vscode.workspace.getConfiguration(CONFIG_SECTION).update(key, undefined, vscode.ConfigurationTarget.Global);
	}
	await vscode.workspace
		.getConfiguration(CONFIG_SECTION)
		.update('autoLoad.mode', 'off', vscode.ConfigurationTarget.Workspace);
}

function relPath(ref: ResourceRef): string | undefined {
	return ref.path;
}

function textTab(relativePath: string): SnapshotTab {
	return {
		kind: 'text',
		resource: { folder: 'workspace', folderIndex: 0, path: relativePath },
		pinned: false,
		preview: false,
	};
}

/**
 * Scrolls the editor so that `desiredLine` is the first visible line.
 * The public revealRange AtTop in this VS Code build tends to leave a few
 * lines above the target, so correct iteratively (best effort, same as the
 * extension's restore code).
 */
async function revealLineAtTop(editor: vscode.TextEditor, desiredLine: number): Promise<number> {
	let target = desiredLine;
	const tried = new Set<number>();
	for (let attempt = 0; attempt < 6; attempt++) {
		if (tried.has(target)) {
			break;
		}
		tried.add(target);
		editor.revealRange(new vscode.Range(target, 0, target, 0), vscode.TextEditorRevealType.AtTop);
		await sleep(100);
		const actual = editor.visibleRanges[0]?.start.line;
		if (actual === undefined || actual === desiredLine) {
			break;
		}
		const next = Math.min(Math.max(0, target + (desiredLine - actual)), editor.document.lineCount - 1);
		if (next === target) {
			break;
		}
		target = next;
	}
	return editor.visibleRanges[0]?.start.line ?? -1;
}

suite('Editor State Snapshot Integration', () => {
	let originalA = '';

	suiteSetup(async () => {
		assert.ok(vscode.workspace.workspaceFolders?.length === 1, 'expected a single-folder test workspace');
		await closeAllEditors();
		originalA = await readFileText(workspaceUri('a.txt'));
		await deleteStateFile();
		await resetConfig();
	});

	teardown(async () => {
		await closeAllEditors();
		await writeFileText(workspaceUri('a.txt'), originalA);
		await deleteStateFile();
		await resetConfig();
	});

	test('saves and restores text tabs, groups, pin state, view state and layout', async () => {
		const a = workspaceUri('a.txt');
		const b = workspaceUri('b.txt');
		const c = workspaceUri('c.txt');
		const space = workspaceUri('sub/hello world.txt');

		await vscode.window.showTextDocument(a, { viewColumn: vscode.ViewColumn.One, preview: false });
		await vscode.window.showTextDocument(b, { viewColumn: vscode.ViewColumn.One, preview: false });
		await vscode.window.showTextDocument(c, { viewColumn: vscode.ViewColumn.Two, preview: false });
		await vscode.window.showTextDocument(space, { viewColumn: vscode.ViewColumn.Two, preview: false });

		// Pin c and keep it as the active tab of group 2.
		await vscode.window.showTextDocument(c, { viewColumn: vscode.ViewColumn.Two, preview: false });
		await vscode.commands.executeCommand('workbench.action.pinEditor');
		await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.isPinned)));

		// Give a a distinct selection and scroll position, then keep it as the active tab of group 1.
		const editorA = await vscode.window.showTextDocument(a, { viewColumn: vscode.ViewColumn.One, preview: false });
		editorA.selection = new vscode.Selection(20, 2, 20, 5);
		// Setting the selection reveals the caret asynchronously; wait before scrolling.
		await sleep(150);
		assert.equal(await revealLineAtTop(editorA, 10), 10, 'test setup should scroll line 10 to the top');

		// Focus group 2 again so activeGroup is the second column.
		await vscode.window.showTextDocument(c, { viewColumn: vscode.ViewColumn.Two, preview: false });
		await sleep(200);

		const before = sortedGroups();
		assert.equal(before.length, 2);
		assert.deepEqual(before[0].tabs.map(tabUri), [a.toString(), b.toString()]);
		assert.deepEqual(before[1].tabs.map(tabUri), [c.toString(), space.toString()]);
		assert.equal(before[1].tabs[0].isPinned, true);
		assert.equal(before[1].isActive, true);

		await vscode.commands.executeCommand('editorStateSnapshot.save');
		const disk = await readDiskState();
		assert.ok(disk, 'snapshot file should exist after save');
		const payload = payloadOf(disk!.file);

		assert.equal(payload.activeGroup, 1);
		assert.equal(payload.groups.length, 2);
		assert.deepEqual(payload.groups[0].tabs.map((tab) => tab.kind), ['text', 'text']);
		assert.deepEqual(payload.groups[0].tabs.map((tab) => (tab.kind === 'text' ? relPath(tab.resource) : '')), [
			'a.txt',
			'b.txt',
		]);
		assert.deepEqual(payload.groups[1].tabs.map((tab) => (tab.kind === 'text' ? relPath(tab.resource) : '')), [
			'c.txt',
			'sub/hello world.txt',
		]);
		assert.deepEqual(payload.groups[0].tabs.map((tab) => tab.pinned), [false, false]);
		assert.equal(payload.groups[0].activeTab, 0);
		assert.equal(payload.groups[1].activeTab, 0);
		assert.deepEqual(payload.groups[1].tabs.map((tab) => tab.pinned), [true, false]);
		assert.ok(payload.layout, 'layout geometry should be captured');
		assert.equal(payload.layout!.groups.length, 2);

		const viewState = payload.groups[0].tabs[0].kind === 'text' ? payload.groups[0].tabs[0].viewState : undefined;
		assert.ok(viewState, 'visible editor view state should be captured');
		assert.deepEqual(viewState!.selections, [{ start: { line: 20, character: 2 }, end: { line: 20, character: 5 } }]);
		assert.equal(viewState!.visibleTop.line, 10);

		// Replace the current state with something completely different, then load the snapshot.
		await closeAllEditors();
		await vscode.window.showTextDocument(b, { viewColumn: vscode.ViewColumn.One, preview: false });
		await vscode.commands.executeCommand('editorStateSnapshot.load');
		await waitFor(
			() => {
				const groups = sortedGroups();
				return groups.length === 2 && groups[0].tabs.length === 2 && groups[1].tabs.length === 2;
			},
			10000,
			'restored groups',
		);
		await sleep(200);

		const after = sortedGroups();
		assert.equal(after.length, 2);
		assert.deepEqual(after[0].tabs.map(tabUri), [a.toString(), b.toString()]);
		assert.deepEqual(after[1].tabs.map(tabUri), [c.toString(), space.toString()]);
		assert.equal(after[1].tabs[0].isPinned, true);
		assert.equal(after[1].tabs[0].isActive, true);
		assert.equal(after[0].tabs[0].isActive, true);
		assert.equal(after[1].isActive, true);
		assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), c.toString());

		const restoredEditorA = vscode.window.visibleTextEditors.find(
			(editor) => editor.document.uri.toString() === a.toString(),
		);
		assert.ok(restoredEditorA, 'editor for a.txt should be visible');
		assert.ok(
			restoredEditorA!.selection.isEqual(new vscode.Selection(20, 2, 20, 5)),
			`selection mismatch: ${JSON.stringify(restoredEditorA!.selection)}`,
		);
		assert.equal(restoredEditorA!.visibleRanges[0].start.line, 10);

		const layout = await vscode.commands.executeCommand<{ orientation?: number; groups: unknown[] }>(
			'vscode.getEditorLayout',
		);
		assert.equal(layout.orientation, payload.layout!.orientation);
		assert.equal(layout.groups.length, payload.layout!.groups.length);
	});

	test('saves and restores diff, custom and notebook tabs', async () => {
		const a = workspaceUri('a.txt');
		const b = workspaceUri('b.txt');
		const image = workspaceUri('image.png');
		const notebookUri = workspaceUri('notebook.ipynb');

		await vscode.commands.executeCommand('vscode.diff', a, b, 'a <-> b', {
			viewColumn: vscode.ViewColumn.One,
			preview: false,
		});
		await waitFor(
			() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.input instanceof vscode.TabInputTextDiff)),
			8000,
			'diff tab',
		);

		await vscode.commands.executeCommand('vscode.openWith', image, 'imagePreview.previewEditor', {
			viewColumn: vscode.ViewColumn.Two,
			preview: false,
		});
		await waitFor(
			() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.input instanceof vscode.TabInputCustom)),
			8000,
			'custom editor tab',
		);

		const notebookDocument = await vscode.workspace.openNotebookDocument(notebookUri);
		await vscode.window.showNotebookDocument(notebookDocument, {
			viewColumn: vscode.ViewColumn.Two,
			preview: false,
		});
		await waitFor(
			() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.input instanceof vscode.TabInputNotebook)),
			8000,
			'notebook tab',
		);
		await sleep(200);

		await vscode.commands.executeCommand('editorStateSnapshot.save');
		const disk = await readDiskState();
		assert.ok(disk);
		const payload = payloadOf(disk!.file);
		assert.equal(payload.groups.length, 2);
		const diffTab = payload.groups[0].tabs[0];
		assert.equal(diffTab.kind, 'diff');
		if (diffTab.kind === 'diff') {
			assert.equal(relPath(diffTab.original), 'a.txt');
			assert.equal(relPath(diffTab.modified), 'b.txt');
			assert.equal(diffTab.label, 'a <-> b');
		}
		assert.deepEqual(payload.groups[1].tabs.map((tab) => tab.kind), ['custom', 'notebook']);
		const customTab = payload.groups[1].tabs[0];
		if (customTab.kind === 'custom') {
			assert.equal(customTab.viewType, 'imagePreview.previewEditor');
			assert.equal(relPath(customTab.resource), 'image.png');
		}
		const notebookTab = payload.groups[1].tabs[1];
		if (notebookTab.kind === 'notebook') {
			assert.equal(relPath(notebookTab.resource), 'notebook.ipynb');
		}

		await closeAllEditors();
		await vscode.commands.executeCommand('editorStateSnapshot.load');
		await waitFor(
			() => {
				const groups = sortedGroups();
				return (
					groups.length === 2 &&
					groups[0].tabs.length === 1 &&
					groups[1].tabs.length === 2 &&
					groups[0].tabs[0].input instanceof vscode.TabInputTextDiff &&
					groups[1].tabs[0].input instanceof vscode.TabInputCustom &&
					groups[1].tabs[1].input instanceof vscode.TabInputNotebook
				);
			},
			15000,
			'restored diff/custom/notebook tabs',
		);

		const after = sortedGroups();
		const restoredDiff = after[0].tabs[0].input;
		assert.ok(restoredDiff instanceof vscode.TabInputTextDiff);
		assert.equal(restoredDiff.original.toString(), a.toString());
		assert.equal(restoredDiff.modified.toString(), b.toString());

		const restoredCustom = after[1].tabs[0].input;
		assert.ok(restoredCustom instanceof vscode.TabInputCustom);
		assert.equal(restoredCustom.viewType, 'imagePreview.previewEditor');
		assert.equal(restoredCustom.uri.toString(), image.toString());

		const restoredNotebook = after[1].tabs[1].input;
		assert.ok(restoredNotebook instanceof vscode.TabInputNotebook);
		assert.equal(restoredNotebook.uri.toString(), notebookUri.toString());
	});

	test('skips missing and unresolvable resources when loading', async () => {
		const a = workspaceUri('a.txt');
		const payload: SnapshotPayload = {
			version: 1,
			activeGroup: 0,
			groups: [
				{
					activeTab: 0,
					tabs: [
						textTab('a.txt'),
						textTab('does-not-exist.txt'),
						{
							kind: 'text',
							resource: { uri: vscode.Uri.file('/definitely/not/here/missing.txt').toString() },
							pinned: false,
							preview: false,
						},
					],
				},
			],
		};
		await writeDiskText(serializeSnapshot(buildSnapshotFile(payload, '2026-12-25T12:00:00.000Z')));

		await closeAllEditors();
		await vscode.window.showTextDocument(workspaceUri('b.txt'), { viewColumn: vscode.ViewColumn.One, preview: false });
		await vscode.commands.executeCommand('editorStateSnapshot.load');
		await waitFor(
			() => {
				const groups = sortedGroups();
				return groups.length === 1 && groups[0].tabs.length === 1 && tabUri(groups[0].tabs[0]) === a.toString();
			},
			8000,
			'only existing tab restored',
		);
		assert.equal(vscode.window.tabGroups.all.length, 1);
	});

	test('auto save skips when another client updated the snapshot, and overwrites when configured', async () => {
		const a = workspaceUri('a.txt');
		const b = workspaceUri('b.txt');
		const c = workspaceUri('c.txt');

		await setConfig('autoSave.enabled', true);
		await setConfig('autoSave.onChange', true);
		await setConfig('autoSave.debounceMs', 150);
		await setConfig('autoSave.onConflict', 'skip');

		await closeAllEditors();
		await vscode.window.showTextDocument(a, { viewColumn: vscode.ViewColumn.One, preview: false });
		await sleep(500);
		await vscode.commands.executeCommand('editorStateSnapshot.save');
		const saved = await readDiskState();
		assert.ok(saved);

		// Simulate another window/machine writing a different snapshot.
		const otherPayload: SnapshotPayload = {
			version: 1,
			activeGroup: 0,
			groups: [{ activeTab: 0, tabs: [textTab('b.txt')] }],
		};
		const otherText = serializeSnapshot(buildSnapshotFile(otherPayload, '2026-12-26T00:00:00.000Z'));
		await writeDiskText(otherText);
		const otherHash = hashSnapshot(parseSnapshot(otherText));
		assert.notEqual(otherHash, saved!.hash);

		// Changing tabs triggers debounced autosave; it must not overwrite the external snapshot in skip mode.
		await vscode.window.showTextDocument(b, { viewColumn: vscode.ViewColumn.One, preview: false });
		await sleep(900);
		const afterSkip = await readDiskState();
		assert.equal(afterSkip?.text, otherText, 'skip mode must leave the external snapshot untouched');

		// With overwrite mode the next change replaces the external snapshot with the live state.
		await setConfig('autoSave.onConflict', 'overwrite');
		await vscode.window.showTextDocument(c, { viewColumn: vscode.ViewColumn.One, preview: false });
		await waitFor(
			async () => {
				const disk = await readDiskState();
				return disk !== undefined && disk.hash !== otherHash;
			},
			8000,
			'autosave overwrite',
		);

		const afterOverwrite = await readDiskState();
		assert.ok(afterOverwrite);
		const payload = payloadOf(afterOverwrite!.file);
		assert.equal(payload.groups.length, 1);
		assert.deepEqual(payload.groups[0].tabs.map((tab) => (tab.kind === 'text' ? relPath(tab.resource) : '')), [
			'a.txt',
			'b.txt',
			'c.txt',
		]);
	});

	test('replaces pinned current tabs when loading a snapshot', async () => {
		const a = workspaceUri('a.txt');
		const c = workspaceUri('c.txt');
		const payload: SnapshotPayload = {
			version: 1,
			activeGroup: 0,
			groups: [{ activeTab: 0, tabs: [textTab('a.txt')] }],
		};
		await writeDiskText(serializeSnapshot(buildSnapshotFile(payload, '2026-12-25T12:00:00.000Z')));

		await closeAllEditors();
		await vscode.window.showTextDocument(c, { viewColumn: vscode.ViewColumn.One, preview: false });
		await vscode.commands.executeCommand('workbench.action.pinEditor');
		await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.isPinned)), 5000, 'current tab pinned');

		await vscode.commands.executeCommand('editorStateSnapshot.load');
		await waitFor(
			() => {
				const groups = sortedGroups();
				return groups.length === 1 && groups[0].tabs.length === 1 && tabUri(groups[0].tabs[0]) === a.toString();
			},
			8000,
			'only snapshot tab after replacing pinned tab',
		);
	});

	test('honors capture settings toggles', async () => {
		const a = workspaceUri('a.txt');
		const b = workspaceUri('b.txt');
		await setConfig('capture.layoutGeometry', false);
		await setConfig('capture.viewState', false);
		await setConfig('capture.tabs.diff', false);

		await closeAllEditors();
		await vscode.window.showTextDocument(a, { viewColumn: vscode.ViewColumn.One, preview: false });
		await vscode.commands.executeCommand('vscode.diff', a, b, 'a <-> b', {
			viewColumn: vscode.ViewColumn.Two,
			preview: false,
		});
		await waitFor(
			() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.input instanceof vscode.TabInputTextDiff)),
			8000,
			'diff tab before save',
		);
		await sleep(150);

		await vscode.commands.executeCommand('editorStateSnapshot.save');
		const disk = await readDiskState();
		assert.ok(disk);
		const payload = payloadOf(disk!.file);
		assert.equal(payload.layout, undefined, 'layout should be omitted when capture.layoutGeometry=false');
		// The second group still exists but its only tab (the diff) was filtered out.
		assert.equal(payload.groups.length, 2);
		assert.deepEqual(payload.groups[0].tabs.map((tab) => tab.kind), ['text']);
		assert.deepEqual(payload.groups[1].tabs, []);
		const first = payload.groups[0].tabs[0];
		if (first.kind === 'text') {
			assert.equal(first.viewState, undefined, 'view state should be omitted when capture.viewState=false');
		}
	});

	test('dirty load: "保存并加载" saves dirty files before replacing', async () => {
		const a = workspaceUri('a.txt');
		const c = workspaceUri('c.txt');
		await seedSnapshot('c.txt');
		await closeAllEditors();
		await openDirtyA('SAVED_BY_LOAD ');

		await withStubbedWarning('保存并加载', async () => {
			await vscode.commands.executeCommand('editorStateSnapshot.load');
		});

		assert.ok((await readFileText(a)).startsWith('SAVED_BY_LOAD '), 'a.txt should be saved to disk');
		await waitFor(
			() => {
				const groups = sortedGroups();
				return groups.length === 1 && groups[0].tabs.length === 1 && tabUri(groups[0].tabs[0]) === c.toString();
			},
			8000,
			'restored c.txt after save-and-load',
		);
	});

	test('dirty load: "放弃更改并加载" discards changes and loads', async () => {
		const a = workspaceUri('a.txt');
		const c = workspaceUri('c.txt');
		await seedSnapshot('c.txt');
		await closeAllEditors();
		await openDirtyA('DISCARD_ME ');

		await withStubbedWarning('放弃更改并加载', async () => {
			await vscode.commands.executeCommand('editorStateSnapshot.load');
		});

		assert.equal(await readFileText(a), originalA, 'discarded changes must not be written to disk');
		await waitFor(
			() => {
				const groups = sortedGroups();
				return (
					groups.length === 1 &&
					groups[0].tabs.length === 1 &&
					tabUri(groups[0].tabs[0]) === c.toString() &&
					!groups[0].tabs.some((tab) => tab.isDirty)
				);
			},
			8000,
			'restored c.txt after discard-and-load',
		);
	});

	test('dirty load: cancel leaves the current editors untouched', async () => {
		const a = workspaceUri('a.txt');
		await seedSnapshot('c.txt');
		await closeAllEditors();
		await openDirtyA('CANCEL_ME ');

		await withStubbedWarning(undefined, async () => {
			await vscode.commands.executeCommand('editorStateSnapshot.load');
		});

		const groups = sortedGroups();
		assert.equal(groups.length, 1);
		assert.equal(groups[0].tabs.length, 1);
		assert.equal(tabUri(groups[0].tabs[0]), a.toString());
		assert.equal(groups[0].tabs[0].isDirty, true);
		assert.equal(await readFileText(a), originalA, 'cancel must not touch disk');

		// Revert so the teardown can close the editor without dialogs.
		await vscode.window.showTextDocument(a, { preview: false });
		await vscode.commands.executeCommand('workbench.action.files.revert');
		await waitFor(
			() => !vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.isDirty)),
			5000,
			'reverted after cancel test',
		);
	});
});
