import type { AutoLoadMode, ConflictMode } from './decisions';

export const CONFIG_SECTION = 'editorStateSnapshot';

export interface SnapshotSettings {
	captureLayoutGeometry: boolean;
	captureViewState: boolean;
	captureTabsDiff: boolean;
	captureTabsNotebook: boolean;
	captureTabsCustom: boolean;
	autoLoadMode: AutoLoadMode;
	promptOnFirstRun: boolean;
	startupDelayMs: number;
	autoSaveEnabled: boolean;
	autoSaveOnChange: boolean;
	autoSaveDebounceMs: number;
	autoSaveIntervalSeconds: number;
	autoSaveOnWindowBlur: boolean;
	autoSaveOnConflict: ConflictMode;
	statusBarEnabled: boolean;
}

export const DEFAULT_SETTINGS: SnapshotSettings = {
	captureLayoutGeometry: true,
	captureViewState: true,
	captureTabsDiff: true,
	captureTabsNotebook: true,
	captureTabsCustom: true,
	autoLoadMode: 'prompt',
	promptOnFirstRun: true,
	startupDelayMs: 1500,
	autoSaveEnabled: false,
	autoSaveOnChange: true,
	autoSaveDebounceMs: 1500,
	autoSaveIntervalSeconds: 0,
	autoSaveOnWindowBlur: false,
	autoSaveOnConflict: 'skip',
	statusBarEnabled: true,
};

/** Keys used in the client-local Memento for the last acknowledged snapshot hash. */
export function lastSeenHashKey(stateFileUri: string): string {
	return `editorStateSnapshot.lastSeenHash:${stateFileUri}`;
}
