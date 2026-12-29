import * as vscode from 'vscode';
import { decideAutoSave, decideManualSave, decideStartup, type ConflictMode } from '../core/decisions';
import { STATE_DIR, STATE_FILE_NAME } from '../core/model';
import { buildSnapshotFile, hashSnapshot } from '../core/serialize';
import { CONFIG_SECTION, lastSeenHashKey, type SnapshotSettings } from '../core/settings';
import { buildSnapshotStatus, type SnapshotDiskState } from '../core/status';
import { capturePayload } from './capture';
import { readSettings } from './config';
import { restoreSnapshot, type RestoreResult, type SkippedTab } from './restore';
import { deleteState, errorMessage, readState, resolveStateLocation, writeState, type DiskState, type StateLocation } from './stateFile';

const NEED_WORKSPACE = '需要先打开一个文件夹或已保存的多根工作区，才能使用编辑器状态快照。';

function formatTime(iso: string | undefined): string {
	if (!iso) {
		return '';
	}
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) {
		return iso;
	}
	const pad = (value: number): string => String(value).padStart(2, '0');
	return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function countTabs(payload: { groups: readonly { tabs: readonly unknown[] }[] }): number {
	return payload.groups.reduce((sum, group) => sum + group.tabs.length, 0);
}

function summarizeSkipped(skipped: SkippedTab[]): string {
	const counts = new Map<string, number>();
	for (const item of skipped) {
		counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
	}
	return [...counts.entries()]
		.slice(0, 3)
		.map(([reason, count]) => `${reason} ×${count}`)
		.join('、');
}

export class SnapshotController implements vscode.Disposable {
	private settings: SnapshotSettings;
	private readonly disposables: vscode.Disposable[] = [];
	private statusBar?: vscode.StatusBarItem;
	private changeTimer?: ReturnType<typeof setTimeout>;
	private intervalTimer?: ReturnType<typeof setInterval>;
	private startupTimer?: ReturnType<typeof setTimeout>;
	private busy = false;
	private restoring = false;
	private suppressTabEventsUntil = 0;
	private lastConflictNotifiedKey?: string;
	private diskState?: SnapshotDiskState;
	private fileWatcher?: vscode.FileSystemWatcher;
	private diskRefreshTimer?: ReturnType<typeof setTimeout>;
	private diskRefreshSeq = 0;
	private conflictActive = false;
	private disposed = false;
	private readonly notifiedWriteErrors = new Set<string>();

	constructor(private readonly context: vscode.ExtensionContext) {
		this.settings = readSettings();
	}

	initialize(): void {
		this.statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
		this.statusBar.command = 'editorStateSnapshot.load';
		this.disposables.push(this.statusBar);

		this.disposables.push(
			vscode.commands.registerCommand('editorStateSnapshot.save', () => this.manualSave()),
			vscode.commands.registerCommand('editorStateSnapshot.load', () => this.manualLoad()),
			vscode.commands.registerCommand('editorStateSnapshot.delete', () => this.deleteSnapshot()),
			vscode.commands.registerCommand('editorStateSnapshot.show', () => this.showSnapshot()),
		);

		this.disposables.push(
			vscode.window.tabGroups.onDidChangeTabs(() => this.onTabsChanged()),
			vscode.window.tabGroups.onDidChangeTabGroups(() => this.onTabsChanged()),
			vscode.window.onDidChangeWindowState((state) => {
				if (state.focused) {
					this.scheduleDiskRefresh(0);
					return;
				}
				if (this.settings.autoSaveEnabled && this.settings.autoSaveOnWindowBlur) {
					void this.autoSave('blur');
				}
			}),
			vscode.workspace.onDidChangeConfiguration((event) => this.onConfigurationChanged(event)),
			vscode.workspace.onDidChangeWorkspaceFolders(() => {
				this.resetFileWatcher();
				this.scheduleDiskRefresh(0);
			}),
		);

		this.applyIntervalTimer();
		this.resetFileWatcher();
		void this.refreshStatusFromDisk();
		this.startupTimer = setTimeout(() => {
			this.startupTimer = undefined;
			void this.runStartupCheck();
		}, this.settings.startupDelayMs);
	}

	private onConfigurationChanged(event: vscode.ConfigurationChangeEvent): void {
		if (!event.affectsConfiguration(CONFIG_SECTION)) {
			return;
		}
		this.settings = readSettings();
		this.applyIntervalTimer();
		this.resetFileWatcher();
		this.updateStatusBar();
		void this.refreshStatusFromDisk();
	}

	private onTabsChanged(): void {
		if (this.disposed || this.restoring || this.busy) {
			return;
		}
		if (Date.now() < this.suppressTabEventsUntil) {
			return;
		}
		if (this.changeTimer) {
			clearTimeout(this.changeTimer);
			this.changeTimer = undefined;
		}
		if (!this.settings.autoSaveEnabled || !this.settings.autoSaveOnChange) {
			return;
		}
		this.changeTimer = setTimeout(() => {
			this.changeTimer = undefined;
			void this.autoSave('change');
		}, this.settings.autoSaveDebounceMs);
	}

	private applyIntervalTimer(): void {
		if (this.intervalTimer) {
			clearInterval(this.intervalTimer);
			this.intervalTimer = undefined;
		}
		if (this.settings.autoSaveEnabled && this.settings.autoSaveIntervalSeconds > 0) {
			this.intervalTimer = setInterval(() => {
				void this.autoSave('interval');
			}, this.settings.autoSaveIntervalSeconds * 1000);
		}
	}

	private lastSeenKey(location: StateLocation): string {
		return lastSeenHashKey(location.file.toString());
	}

	private getLastSeen(location: StateLocation): string | undefined {
		return this.context.workspaceState.get<string>(this.lastSeenKey(location));
	}

	private async setLastSeen(location: StateLocation, hash: string | undefined): Promise<void> {
		await this.context.workspaceState.update(this.lastSeenKey(location), hash);
	}

	private notifyWriteErrorOnce(message: string): void {
		if (this.notifiedWriteErrors.has(message)) {
			return;
		}
		this.notifiedWriteErrors.add(message);
		void vscode.window.showWarningMessage(`自动保存编辑器状态快照失败：${message}`);
	}

	private async refreshStatusFromDisk(): Promise<void> {
		const seq = ++this.diskRefreshSeq;
		const location = resolveStateLocation();
		if (!location) {
			this.diskState = undefined;
			this.conflictActive = false;
			this.updateStatusBar();
			return;
		}
		const disk = await readState(location);
		if (seq !== this.diskRefreshSeq || this.disposed) {
			return;
		}
		const lastSeen = this.getLastSeen(location);
		this.diskState = this.diskViewFrom(disk, lastSeen);
		if (this.conflictActive && (disk.status === 'missing' || (disk.status === 'ok' && disk.hash === lastSeen))) {
			this.conflictActive = false;
			this.lastConflictNotifiedKey = undefined;
		}
		this.updateStatusBar();
	}

	private diskViewFrom(disk: DiskState, lastSeen: string | undefined): SnapshotDiskState {
		switch (disk.status) {
			case 'missing':
				return { status: 'missing' };
			case 'invalid':
				return { status: 'invalid', message: disk.message, sizeBytes: disk.sizeBytes };
			case 'error':
				return { status: 'invalid', message: `读取快照失败：${disk.message}` };
			case 'ok':
				return {
					status: 'ok',
					savedAt: disk.file.savedAt,
					groups: disk.file.groups.length,
					tabs: countTabs(disk.file),
					sizeBytes: disk.sizeBytes,
					external: disk.hash !== lastSeen,
				};
		}
	}

	/** Coalesces watcher/focus refreshes; stale reads are discarded via `diskRefreshSeq`. */
	private scheduleDiskRefresh(delay = 200): void {
		if (this.disposed) {
			return;
		}
		if (this.diskRefreshTimer) {
			clearTimeout(this.diskRefreshTimer);
		}
		this.diskRefreshTimer = setTimeout(() => {
			this.diskRefreshTimer = undefined;
			void this.refreshStatusFromDisk();
		}, delay);
	}

	private resetFileWatcher(): void {
		this.fileWatcher?.dispose();
		this.fileWatcher = undefined;
		if (!this.settings.statusBarEnabled) {
			return;
		}
		const location = resolveStateLocation();
		if (!location) {
			return;
		}
		// Watch the workspace base (not `.vscode`, which may not exist yet) for this single file.
		const watcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(location.base, `${STATE_DIR}/${STATE_FILE_NAME}`),
		);
		const onFileEvent = (): void => this.scheduleDiskRefresh();
		watcher.onDidCreate(onFileEvent);
		watcher.onDidChange(onFileEvent);
		watcher.onDidDelete(onFileEvent);
		this.fileWatcher = watcher;
	}

	private updateStatusBar(): void {
		const statusBar = this.statusBar;
		if (!statusBar) {
			return;
		}
		if (!this.settings.statusBarEnabled || !resolveStateLocation()) {
			statusBar.hide();
			return;
		}
		const status = buildSnapshotStatus({
			now: new Date(),
			conflict: this.conflictActive,
			disk: this.diskState ?? { status: 'missing' },
		});
		statusBar.text = status.text;
		const tooltip = new vscode.MarkdownString(status.tooltip);
		tooltip.isTrusted = true;
		tooltip.supportThemeIcons = true;
		statusBar.tooltip = tooltip;
		statusBar.backgroundColor =
			status.background === 'warning'
				? new vscode.ThemeColor('statusBarItem.warningBackground')
				: status.background === 'error'
					? new vscode.ThemeColor('statusBarItem.errorBackground')
					: undefined;
		statusBar.color =
			status.foreground === 'warning'
				? new vscode.ThemeColor('statusBarItem.warningForeground')
				: status.foreground === 'error'
					? new vscode.ThemeColor('statusBarItem.errorForeground')
					: status.foreground === 'disabled'
						? new vscode.ThemeColor('disabledForeground')
						: undefined;
		statusBar.show();
	}

	private async confirmOverwrite(message: string): Promise<boolean> {
		const choice = await vscode.window.showWarningMessage(message, { modal: true }, '覆盖');
		return choice === '覆盖';
	}

	private async writeAndAcknowledge(location: StateLocation, snapshot: ReturnType<typeof buildSnapshotFile>, candidateHash: string): Promise<void> {
		await writeState(location, snapshot);
		await this.setLastSeen(location, candidateHash);
		this.conflictActive = false;
		this.lastConflictNotifiedKey = undefined;
		await this.refreshStatusFromDisk();
	}

	/** Marks a conflict and (optionally) shows one notification per external snapshot version. */
	private reportConflict(location: StateLocation, message?: string, notify = true): void {
		this.conflictActive = true;
		this.updateStatusBar();
		if (!notify) {
			return;
		}
		void (async () => {
			const disk = await readState(location);
			const key = disk.status === 'ok' ? disk.hash : disk.status === 'invalid' ? 'invalid' : 'missing';
			if (this.lastConflictNotifiedKey === key) {
				return;
			}
			this.lastConflictNotifiedKey = key;
			const choice = await vscode.window.showWarningMessage(
				message ?? '快照文件已被其他窗口或机器更新，自动保存已跳过。',
				'加载快照',
			);
			if (choice === '加载快照') {
				await this.manualLoad();
			}
		})();
	}

	private async handleAutoSaveConflict(
		location: StateLocation,
		mode: ConflictMode,
		candidate: ReturnType<typeof buildSnapshotFile>,
		candidateHash: string,
		description: string,
	): Promise<void> {
		if (mode === 'overwrite') {
			await this.writeAndAcknowledge(location, candidate, candidateHash);
			return;
		}
		if (mode === 'prompt') {
			const confirmed = await this.confirmOverwrite(`${description}。要用当前编辑器状态覆盖吗？`);
			if (confirmed) {
				await this.writeAndAcknowledge(location, candidate, candidateHash);
			} else {
				this.reportConflict(location, undefined, false);
			}
			return;
		}
		this.reportConflict(location, `${description}，自动保存已跳过。`, true);
	}

	private async autoSave(reason: 'change' | 'interval' | 'blur'): Promise<void> {
		if (this.disposed || this.busy || this.restoring) {
			return;
		}
		const settings = readSettings();
		this.settings = settings;
		if (!settings.autoSaveEnabled) {
			return;
		}
		if (reason === 'change' && !settings.autoSaveOnChange) {
			return;
		}
		if (reason === 'interval' && settings.autoSaveIntervalSeconds <= 0) {
			return;
		}
		if (reason === 'blur' && !settings.autoSaveOnWindowBlur) {
			return;
		}
		const location = resolveStateLocation();
		if (!location) {
			return;
		}
		this.busy = true;
		try {
			const payload = await capturePayload(settings);
			const candidate = buildSnapshotFile(payload);
			const candidateHash = hashSnapshot(candidate);
			const disk = await readState(location);
			if (disk.status === 'error') {
				this.notifyWriteErrorOnce(`读取快照失败：${disk.message}`);
				return;
			}
			if (disk.status === 'invalid') {
				await this.handleAutoSaveConflict(location, settings.autoSaveOnConflict, candidate, candidateHash, '快照文件无法解析');
				return;
			}
			const diskHash = disk.status === 'ok' ? disk.hash : undefined;
			const lastSeen = this.getLastSeen(location);
			const action = decideAutoSave({
				candidateHash,
				diskHash,
				lastSeenHash: lastSeen,
				onConflict: settings.autoSaveOnConflict,
			});
			switch (action) {
				case 'noop':
					if (disk.status === 'ok') {
						if (diskHash !== lastSeen) {
							await this.setLastSeen(location, diskHash);
						}
						await this.refreshStatusFromDisk();
					}
					return;
				case 'write':
				case 'overwrite-conflict':
					await this.writeAndAcknowledge(location, candidate, candidateHash);
					return;
				case 'skip-conflict':
					this.reportConflict(location);
					return;
				case 'prompt-conflict': {
					const confirmed = await this.confirmOverwrite('快照文件已被其他窗口或机器更新。要用当前编辑器状态覆盖吗？');
					if (confirmed) {
						await this.writeAndAcknowledge(location, candidate, candidateHash);
					} else {
						this.reportConflict(location, undefined, false);
					}
					return;
				}
			}
		} catch (error) {
			this.notifyWriteErrorOnce(errorMessage(error));
		} finally {
			this.busy = false;
		}
	}

	private async manualSave(): Promise<boolean> {
		const location = resolveStateLocation();
		if (!location) {
			void vscode.window.showErrorMessage(NEED_WORKSPACE);
			return false;
		}
		if (this.busy) {
			return false;
		}
		const settings = readSettings();
		this.settings = settings;
		this.busy = true;
		try {
			const payload = await capturePayload(settings);
			const candidate = buildSnapshotFile(payload);
			const candidateHash = hashSnapshot(candidate);
			const disk = await readState(location);
			if (disk.status === 'error') {
				void vscode.window.showErrorMessage(`读取快照失败：${disk.message}`);
				return false;
			}
			if (disk.status === 'invalid') {
				const confirmed = await this.confirmOverwrite('现有快照文件无法解析。要用当前编辑器状态覆盖吗？');
				if (!confirmed) {
					return false;
				}
			} else if (disk.status === 'ok') {
				const action = decideManualSave({
					candidateHash,
					diskHash: disk.hash,
					lastSeenHash: this.getLastSeen(location),
				});
				if (action === 'noop') {
					await this.setLastSeen(location, disk.hash);
					this.conflictActive = false;
					this.lastConflictNotifiedKey = undefined;
					await this.refreshStatusFromDisk();
					void vscode.window.showInformationMessage('编辑器状态快照已是最新，无需保存。');
					return true;
				}
				if (action === 'confirm-overwrite') {
					const confirmed = await this.confirmOverwrite('快照文件已被其他窗口或机器更新。仍要用当前编辑器状态覆盖吗？');
					if (!confirmed) {
						return false;
					}
				}
			}
			await this.writeAndAcknowledge(location, candidate, candidateHash);
			void vscode.window.showInformationMessage(
				`编辑器状态快照已保存（${countTabs(payload)} 个编辑器）到 .vscode/editor-state.json。`,
			);
			return true;
		} catch (error) {
			void vscode.window.showErrorMessage(`保存快照失败：${errorMessage(error)}`);
			return false;
		} finally {
			this.busy = false;
		}
	}

	private async manualLoad(): Promise<void> {
		const location = resolveStateLocation();
		if (!location) {
			void vscode.window.showErrorMessage(NEED_WORKSPACE);
			return;
		}
		await this.load(location, true);
	}

	private async load(location: StateLocation, manual: boolean): Promise<boolean> {
		if (this.busy) {
			return false;
		}
		const settings = readSettings();
		this.settings = settings;
		this.busy = true;
		try {
			const disk = await readState(location);
			if (disk.status === 'missing') {
				if (manual) {
					void vscode.window.showInformationMessage('尚未保存快照：.vscode/editor-state.json 不存在。');
				}
				return false;
			}
			if (disk.status === 'error') {
				void vscode.window.showErrorMessage(`读取快照失败：${disk.message}`);
				return false;
			}
			if (disk.status === 'invalid') {
				void vscode.window.showErrorMessage(`无法加载快照：${disk.message}`);
				return false;
			}

			let result: RestoreResult;
			this.restoring = true;
			try {
				result = await restoreSnapshot(disk.file, settings);
			} finally {
				this.restoring = false;
				this.suppressTabEventsUntil = Date.now() + 1000;
			}

			if (result.status === 'loaded') {
				await this.setLastSeen(location, disk.hash);
				this.conflictActive = false;
				this.lastConflictNotifiedKey = undefined;
				await this.refreshStatusFromDisk();
				const parts = [`已加载编辑器状态快照：恢复 ${result.opened} 个编辑器`];
				if (result.skipped.length > 0) {
					parts.push(`跳过 ${result.skipped.length} 个（${summarizeSkipped(result.skipped)}）`);
				}
				if (manual || result.skipped.length > 0) {
					void vscode.window.showInformationMessage(`${parts.join('；')}。`);
				}
				return true;
			}
			if (result.status === 'cancelled') {
				if (manual) {
					void vscode.window.showInformationMessage(result.message ?? '已取消加载快照。');
				}
				return false;
			}
			void vscode.window.showErrorMessage(`加载快照失败：${result.message ?? '未知错误'}`);
			return false;
		} catch (error) {
			void vscode.window.showErrorMessage(`加载快照失败：${errorMessage(error)}`);
			return false;
		} finally {
			this.busy = false;
		}
	}

	private async runStartupCheck(): Promise<void> {
		if (this.disposed) {
			return;
		}
		const settings = readSettings();
		this.settings = settings;
		const location = resolveStateLocation();
		if (!location) {
			this.diskState = undefined;
			this.updateStatusBar();
			return;
		}
		const disk = await readState(location);
		const lastSeen = this.getLastSeen(location);
		this.diskState = this.diskViewFrom(disk, lastSeen);
		this.updateStatusBar();
		if (disk.status === 'missing') {
			return;
		}
		if (disk.status === 'error') {
			console.warn('[editor-state-snapshot] 启动时读取快照失败', disk.message);
			return;
		}
		if (disk.status === 'invalid') {
			void vscode.window.showWarningMessage(`编辑器状态快照文件无法解析：${disk.message}`);
			return;
		}

		let currentHash: string | undefined;
		if (disk.hash !== lastSeen && settings.autoLoadMode !== 'off') {
			try {
				currentHash = hashSnapshot(buildSnapshotFile(await capturePayload(settings)));
			} catch {
				currentHash = undefined;
			}
		}
		const action = decideStartup({
			diskHash: disk.hash,
			lastSeenHash: lastSeen,
			currentHash,
			mode: settings.autoLoadMode,
			promptOnFirstRun: settings.promptOnFirstRun,
		});
		switch (action) {
			case 'none':
				return;
			case 'ack':
				await this.setLastSeen(location, disk.hash);
				await this.refreshStatusFromDisk();
				return;
			case 'load':
				await this.load(location, false);
				return;
			case 'prompt': {
				const choice = await vscode.window.showInformationMessage(
					`检测到编辑器状态快照已更新（${formatTime(disk.file.savedAt)} 保存）。是否加载到当前窗口？`,
					'加载快照',
					'忽略',
				);
				if (choice === '加载快照') {
					await this.load(location, false);
				}
				return;
			}
		}
	}

	private async deleteSnapshot(): Promise<void> {
		const location = resolveStateLocation();
		if (!location) {
			void vscode.window.showErrorMessage(NEED_WORKSPACE);
			return;
		}
		const disk = await readState(location);
		if (disk.status === 'missing') {
			void vscode.window.showInformationMessage('没有可删除的快照文件。');
			return;
		}
		const choice = await vscode.window.showWarningMessage(
			'确定删除编辑器状态快照文件 .vscode/editor-state.json 吗？',
			{ modal: true },
			'删除',
		);
		if (choice !== '删除') {
			return;
		}
		try {
			await deleteState(location);
			await this.setLastSeen(location, undefined);
			this.conflictActive = false;
			this.lastConflictNotifiedKey = undefined;
			await this.refreshStatusFromDisk();
			void vscode.window.showInformationMessage('已删除编辑器状态快照。');
		} catch (error) {
			void vscode.window.showErrorMessage(`删除快照失败：${errorMessage(error)}`);
		}
	}

	private async showSnapshot(): Promise<void> {
		const location = resolveStateLocation();
		if (!location) {
			void vscode.window.showErrorMessage(NEED_WORKSPACE);
			return;
		}
		const disk = await readState(location);
		if (disk.status === 'missing') {
			void vscode.window.showInformationMessage('尚未保存快照文件。');
			return;
		}
		try {
			const document = await vscode.workspace.openTextDocument(location.file);
			await vscode.window.showTextDocument(document);
		} catch (error) {
			void vscode.window.showErrorMessage(`无法打开快照文件：${errorMessage(error)}`);
		}
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		if (this.startupTimer) {
			clearTimeout(this.startupTimer);
			this.startupTimer = undefined;
		}
		if (this.changeTimer) {
			clearTimeout(this.changeTimer);
			this.changeTimer = undefined;
		}
		if (this.intervalTimer) {
			clearInterval(this.intervalTimer);
			this.intervalTimer = undefined;
		}
		if (this.diskRefreshTimer) {
			clearTimeout(this.diskRefreshTimer);
			this.diskRefreshTimer = undefined;
		}
		this.fileWatcher?.dispose();
		this.fileWatcher = undefined;
		this.diskState = undefined;
		for (const disposable of this.disposables.splice(0)) {
			disposable.dispose();
		}
		this.statusBar = undefined;
	}
}
