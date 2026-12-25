import { defineConfig } from '@vscode/test-cli';
import * as path from 'node:path';
import * as fs from 'node:fs';

const runtimeDir = path.join(import.meta.dirname, 'tmp', 'xdg-runtime');
fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });

export default defineConfig({
	files: 'out/test/integration/**/*.test.js',
	workspaceFolder: path.join(import.meta.dirname, 'test-fixture', 'workspace'),
	// Use the VS Code installed on this machine instead of downloading one.
	useInstallation: { fromPath: '/usr/share/code/code' },
	launchArgs: [
		'--disable-workspace-trust',
		'--skip-welcome',
		'--skip-release-notes',
		'--disable-gpu',
		'--disable-dev-shm-usage',
		'--ozone-platform=x11',
	],
	env: { TMPDIR: path.join(import.meta.dirname, 'tmp'), XDG_RUNTIME_DIR: runtimeDir },
	mocha: {
		timeout: 120000,
	},
});
