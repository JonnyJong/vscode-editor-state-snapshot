import * as vscode from 'vscode';
import type { AutoLoadMode, ConflictMode } from '../core/decisions';
import { CONFIG_SECTION, DEFAULT_SETTINGS, type SnapshotSettings } from '../core/settings';

const AUTO_LOAD_MODES: readonly AutoLoadMode[] = ['prompt', 'auto', 'off'];
const CONFLICT_MODES: readonly ConflictMode[] = ['skip', 'overwrite', 'prompt'];

function bool(cfg: vscode.WorkspaceConfiguration, key: string, fallback: boolean): boolean {
	const value = cfg.get<unknown>(key);
	return typeof value === 'boolean' ? value : fallback;
}

function numberAtLeast(cfg: vscode.WorkspaceConfiguration, key: string, fallback: number, min: number): number {
	const value = cfg.get<unknown>(key);
	return typeof value === 'number' && Number.isFinite(value) && value >= min ? value : fallback;
}

function oneOf<T extends string>(cfg: vscode.WorkspaceConfiguration, key: string, allowed: readonly T[], fallback: T): T {
	const value = cfg.get<unknown>(key);
	return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** Reads the current settings defensively (hand-edited settings may contain invalid values). */
export function readSettings(): SnapshotSettings {
	const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
	const d = DEFAULT_SETTINGS;
	return {
		captureLayoutGeometry: bool(cfg, 'capture.layoutGeometry', d.captureLayoutGeometry),
		captureViewState: bool(cfg, 'capture.viewState', d.captureViewState),
		captureTabsDiff: bool(cfg, 'capture.tabs.diff', d.captureTabsDiff),
		captureTabsNotebook: bool(cfg, 'capture.tabs.notebook', d.captureTabsNotebook),
		captureTabsCustom: bool(cfg, 'capture.tabs.custom', d.captureTabsCustom),
		autoLoadMode: oneOf(cfg, 'autoLoad.mode', AUTO_LOAD_MODES, d.autoLoadMode),
		promptOnFirstRun: bool(cfg, 'autoLoad.promptOnFirstRun', d.promptOnFirstRun),
		startupDelayMs: numberAtLeast(cfg, 'autoLoad.startupDelayMs', d.startupDelayMs, 0),
		autoSaveEnabled: bool(cfg, 'autoSave.enabled', d.autoSaveEnabled),
		autoSaveOnChange: bool(cfg, 'autoSave.onChange', d.autoSaveOnChange),
		autoSaveDebounceMs: numberAtLeast(cfg, 'autoSave.debounceMs', d.autoSaveDebounceMs, 0),
		autoSaveIntervalSeconds: numberAtLeast(cfg, 'autoSave.intervalSeconds', d.autoSaveIntervalSeconds, 0),
		autoSaveOnWindowBlur: bool(cfg, 'autoSave.onWindowBlur', d.autoSaveOnWindowBlur),
		autoSaveOnConflict: oneOf(cfg, 'autoSave.onConflict', CONFLICT_MODES, d.autoSaveOnConflict),
		statusBarEnabled: bool(cfg, 'statusBar.enabled', d.statusBarEnabled),
	};
}
