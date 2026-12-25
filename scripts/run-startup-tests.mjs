import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const baseDir = path.join(root, 'tmp', 'startup-tests');
const fixtureDir = path.join(root, 'test-fixture', 'workspace');
const vscodeTest = path.join(root, 'node_modules', '.bin', 'vscode-test');
const FIXTURE_ENTRIES = ['a.txt', 'b.txt', 'c.txt', 'sub', 'image.png', 'notebook.ipynb'];

for (const required of ['out/test/startup/startup.test.js', 'dist/extension.js']) {
	if (!fs.existsSync(path.join(root, required))) {
		console.error(`缺少 ${required}，请先运行 pnpm run compile-tests 和 node esbuild.js`);
		process.exit(1);
	}
}

function writeSettings(workspace, autoLoadMode) {
	const settings = {
		'editorStateSnapshot.autoLoad.mode': autoLoadMode,
		'editorStateSnapshot.autoLoad.startupDelayMs': 300,
		'editorStateSnapshot.statusBar.enabled': false,
		'files.autoSave': 'off',
		'workbench.startupEditor': 'none',
	};
	fs.writeFileSync(
		path.join(workspace, '.vscode', 'settings.json'),
		`${JSON.stringify(settings, null, 2)}\n`,
	);
}

function setupScenario(name, autoLoadMode) {
	const dir = path.join(baseDir, name);
	fs.rmSync(dir, { recursive: true, force: true });
	const workspace = path.join(dir, 'workspace');
	fs.mkdirSync(path.join(workspace, '.vscode'), { recursive: true });
	for (const entry of FIXTURE_ENTRIES) {
		fs.cpSync(path.join(fixtureDir, entry), path.join(workspace, entry), { recursive: true });
	}
	writeSettings(workspace, autoLoadMode);
	return { dir, workspace };
}

/** Simulates another client saving a different snapshot (only c.txt). */
function writeExternalSnapshot(workspace, paths) {
	const folder = path.basename(workspace);
	const snapshot = {
		version: 1,
		savedAt: new Date().toISOString(),
		activeGroup: 0,
		groups: [
			{
				activeTab: 0,
				tabs: paths.map((relativePath) => ({
					kind: 'text',
					resource: { folder, folderIndex: 0, path: relativePath },
					pinned: false,
					preview: false,
				})),
			},
		],
	};
	fs.writeFileSync(
		path.join(workspace, '.vscode', 'editor-state.json'),
		`${JSON.stringify(snapshot, null, 2)}\n`,
	);
}

function runPhase(scenarioDir, phase) {
	console.log(`\n=== startup test: ${path.basename(scenarioDir)} / ${phase} ===`);
	const result = spawnSync(vscodeTest, ['--config', '.vscode-test.startup.mjs'], {
		cwd: root,
		env: {
			...process.env,
			SNAPSHOT_STARTUP_SCENARIO_DIR: scenarioDir,
			SNAPSHOT_STARTUP_PHASE: phase,
		},
		stdio: 'inherit',
	});
	if (result.status !== 0) {
		throw new Error(`startup phase "${path.basename(scenarioDir)}/${phase}" failed with status ${result.status}`);
	}
}

function runScenarioAuto() {
	const { dir, workspace } = setupScenario('auto', 'off');
	runPhase(dir, 'prepare');
	writeExternalSnapshot(workspace, ['c.txt']);
	writeSettings(workspace, 'auto');
	runPhase(dir, 'auto');
}

function runScenarioPrompt() {
	const { dir, workspace } = setupScenario('prompt', 'off');
	runPhase(dir, 'prepare');
	writeExternalSnapshot(workspace, ['c.txt']);
	writeSettings(workspace, 'prompt');
	runPhase(dir, 'prompt');
}

try {
	runScenarioAuto();
	runScenarioPrompt();
	console.log('\nstartup tests passed');
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
}
