import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { parseSnapshot } from '../../core/serialize';

const phase = process.env.SNAPSHOT_STARTUP_PHASE ?? '';

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function workspaceUri(relativePath: string): vscode.Uri {
	const folder = vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		throw new Error('startup test workspace folder missing');
	}
	return vscode.Uri.joinPath(folder.uri, ...relativePath.split('/'));
}

function stateFileUri(): vscode.Uri {
	return workspaceUri('.vscode/editor-state.json');
}

function sortedGroups(): readonly vscode.TabGroup[] {
	return [...vscode.window.tabGroups.all].sort((a, b) => a.viewColumn - b.viewColumn);
}

function tabFileNames(): string[] {
	return sortedGroups().flatMap((group) =>
		group.tabs.map((tab) => {
			const input = tab.input;
			if (input instanceof vscode.TabInputText) {
				return input.uri.path.split('/').pop() ?? '';
			}
			return tab.label;
		}),
	);
}

async function waitFor(check: () => boolean, timeoutMs: number, label: string): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeoutMs) {
			throw new Error(`timed out waiting for ${label}; tabs=${JSON.stringify(tabFileNames())}`);
		}
		await sleep(50);
	}
}

async function closeAllEditors(): Promise<void> {
	await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	if (vscode.window.tabGroups.all.some((group) => group.tabs.length > 0)) {
		await vscode.window.tabGroups.close(vscode.window.tabGroups.all);
	}
	await waitFor(() => vscode.window.tabGroups.all.every((group) => group.tabs.length === 0), 5000, 'editors closed');
}

suite('Startup detection and auto load', () => {
	test(`phase: ${phase}`, async () => {
		if (phase === 'prepare') {
			await closeAllEditors();
			await vscode.window.showTextDocument(workspaceUri('a.txt'), {
				viewColumn: vscode.ViewColumn.One,
				preview: false,
			});
			await vscode.window.showTextDocument(workspaceUri('b.txt'), {
				viewColumn: vscode.ViewColumn.One,
				preview: false,
			});
			await sleep(200);
			await vscode.commands.executeCommand('editorStateSnapshot.save');

			const bytes = await vscode.workspace.fs.readFile(stateFileUri());
			const file = parseSnapshot(new TextDecoder('utf-8').decode(bytes));
			const paths = file.groups.flatMap((group) =>
				group.tabs.map((tab) => (tab.kind === 'text' ? tab.resource.path : undefined)),
			);
			assert.deepEqual(paths, ['a.txt', 'b.txt']);
			// Give workspaceState (the last acknowledged hash) time to be persisted.
			await sleep(1000);
			return;
		}

		if (phase === 'auto') {
			await waitFor(() => JSON.stringify(tabFileNames()) === JSON.stringify(['c.txt']), 15000, 'auto loaded snapshot');
			const c = workspaceUri('c.txt').toString();
			// The tab appears while the restore is still activating/focusing it; wait for the end state.
			await waitFor(
				() => sortedGroups().length === 1 && vscode.window.activeTextEditor?.document.uri.toString() === c,
				5000,
				'restored tabs focused',
			);
			return;
		}

		if (phase === 'prompt') {
			// Startup delay is 300ms; wait long enough for the notification to appear and
			// verify nothing is loaded without the user confirming.
			await sleep(4000);
			assert.ok(
				!tabFileNames().includes('c.txt'),
				`prompt mode must not load the snapshot silently (tabs: ${JSON.stringify(tabFileNames())})`,
			);
			return;
		}

		throw new Error(`unknown phase: ${phase}`);
	});
});
