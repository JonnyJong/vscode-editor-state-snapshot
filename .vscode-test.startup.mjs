import { defineConfig } from '@vscode/test-cli';
import * as path from 'node:path';
import * as fs from 'node:fs';

const scenarioDir = process.env.SNAPSHOT_STARTUP_SCENARIO_DIR;
if (!scenarioDir) {
	throw new Error('SNAPSHOT_STARTUP_SCENARIO_DIR is required');
}

const runtimeDir = path.join(import.meta.dirname, 'tmp', 'xdg-runtime');
fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });

export default defineConfig({
	files: 'out/test/startup/**/*.test.js',
	workspaceFolder: path.join(scenarioDir, 'workspace'),
	useInstallation: { fromPath: '/usr/share/code/code' },
	launchArgs: [
		`--user-data-dir=${path.join(scenarioDir, 'user-data')}`,
		`--extensions-dir=${path.join(scenarioDir, 'extensions')}`,
		'--disable-workspace-trust',
		'--skip-welcome',
		'--skip-release-notes',
		'--disable-gpu',
		'--disable-dev-shm-usage',
		'--ozone-platform=x11',
	],
	env: {
		TMPDIR: path.join(import.meta.dirname, 'tmp'),
		SNAPSHOT_STARTUP_PHASE: process.env.SNAPSHOT_STARTUP_PHASE ?? '',
		XDG_RUNTIME_DIR: runtimeDir,
	},
	mocha: {
		timeout: 120000,
	},
});
