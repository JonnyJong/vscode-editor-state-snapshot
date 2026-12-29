import { STATE_DIR, STATE_FILE_NAME } from './model';

/** Snapshot state as seen on disk. Kept free of `vscode` so it is unit-testable. */
export type SnapshotDiskState =
	| { status: 'missing' }
	| { status: 'invalid'; message: string; sizeBytes?: number }
	| {
			status: 'ok';
			savedAt: string;
			groups: number;
			tabs: number;
			sizeBytes: number;
			/** Disk content differs from what this client last acknowledged. */
			external: boolean;
	  };

export type SnapshotStatusKind = 'none' | 'saved' | 'external' | 'conflict' | 'invalid';

export interface SnapshotStatus {
	kind: SnapshotStatusKind;
	/** Status bar label; may start with a `$(icon)` codicon. */
	text: string;
	/** Markdown for the hover panel; command links require a trusted MarkdownString. */
	tooltip: string;
	background?: 'warning' | 'error';
	foreground?: 'disabled' | 'warning' | 'error';
}

export interface SnapshotStatusInput {
	now: Date;
	/** Auto save was skipped because another window or machine updated the file. */
	conflict: boolean;
	disk: SnapshotDiskState;
}

const FILE_LABEL = `${STATE_DIR}/${STATE_FILE_NAME}`;

function pad2(value: number): string {
	return String(value).padStart(2, '0');
}

function parseTime(value: string): Date | undefined {
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? undefined : date;
}

/** Compact status bar time: `HH:mm` for today, `MM-DD` otherwise; undefined when unparseable. */
export function formatStatusBarTime(value: string, now: Date): string | undefined {
	const date = parseTime(value);
	if (!date) {
		return undefined;
	}
	if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) {
		return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
	}
	return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Absolute local time shown in the hover panel. */
export function formatFullTime(value: string): string {
	const date = parseTime(value);
	if (!date) {
		return value;
	}
	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) {
		return '';
	}
	if (bytes < 1024) {
		return `${Math.round(bytes)} B`;
	}
	const kb = bytes / 1024;
	if (kb < 1024) {
		return `${kb.toFixed(1)} KB`;
	}
	return `${(kb / 1024).toFixed(1)} MB`;
}

/**
 * Escapes dynamic text so a crafted snapshot file cannot inject markdown
 * links (or `$(icon)` tokens) into the trusted hover tooltip.
 */
export function escapeMarkdown(text: string): string {
	return text.replace(/[\\`*_{}\[\]()#+\-.!|>~]/g, '\\$&');
}

function actionLink(icon: string, label: string, command: string): string {
	return `[$(${icon}) ${label}](command:editorStateSnapshot.${command})`;
}

function detailLines(disk: SnapshotDiskState): string[] {
	if (disk.status === 'ok') {
		const fullTime = formatFullTime(disk.savedAt);
		const lines = [
			`- 最近保存：${parseTime(disk.savedAt) ? fullTime : escapeMarkdown(fullTime)}`,
			`- 内容：${disk.groups} 个分组 · ${disk.tabs} 个标签页`,
		];
		const size = formatBytes(disk.sizeBytes);
		if (size) {
			lines.push(`- 文件大小：${size}`);
		}
		lines.push(`- 路径：\`${FILE_LABEL}\``);
		return lines;
	}
	if (disk.status === 'invalid') {
		const lines = [`- 原因：${escapeMarkdown(disk.message)}`];
		const size = disk.sizeBytes === undefined ? '' : formatBytes(disk.sizeBytes);
		if (size) {
			lines.push(`- 文件大小：${size}`);
		}
		lines.push(`- 路径：\`${FILE_LABEL}\``);
		return lines;
	}
	return [];
}

function actionMarkdown(disk: SnapshotDiskState): string {
	const links: string[] = [];
	if (disk.status === 'ok') {
		links.push(actionLink('play', '加载快照', 'load'));
	}
	links.push(actionLink('save', '保存快照', 'save'));
	if (disk.status !== 'missing') {
		links.push(actionLink('go-to-file', '查看快照文件', 'show'));
		links.push(actionLink('trash', '删除快照', 'delete'));
	}
	if (links.length === 4) {
		return `${links.slice(0, 2).join(' · ')}\n\n${links.slice(2).join(' · ')}`;
	}
	return links.join(' · ');
}

export function buildSnapshotStatus(input: SnapshotStatusInput): SnapshotStatus {
	const { disk, conflict, now } = input;
	const details = detailLines(disk);
	const actions = actionMarkdown(disk);

	if (conflict) {
		const paragraphs = ['**$(warning) 快照冲突**', '快照文件已被其他窗口或机器更新，自动保存已跳过。'];
		if (details.length > 0) {
			paragraphs.push(details.join('\n'));
		}
		if (disk.status === 'ok') {
			paragraphs.push('点击状态栏可加载快照，也可以覆盖保存或删除快照。');
		}
		paragraphs.push(actions);
		return {
			kind: 'conflict',
			text: '$(warning)',
			tooltip: paragraphs.join('\n\n'),
			background: 'warning',
			foreground: 'warning',
		};
	}

	if (disk.status === 'invalid') {
		const paragraphs = ['**$(error) 快照文件异常**', details.join('\n'), '可以保存覆盖当前文件，或查看、删除它。', actions];
		return {
			kind: 'invalid',
			text: '$(error)',
			tooltip: paragraphs.join('\n\n'),
			background: 'error',
			foreground: 'error',
		};
	}

	if (disk.status === 'missing') {
		const paragraphs = ['**$(history) 编辑器状态快照**', '尚未保存快照。', actions];
		return { kind: 'none', text: '$(history)', tooltip: paragraphs.join('\n\n'), foreground: 'disabled' };
	}

	if (disk.external) {
		const paragraphs = [
			'**$(cloud-download) 快照有更新，尚未加载**',
			details.join('\n'),
			'快照文件与当前窗口上次认可的内容不同（可能由其他窗口或机器写入，或尚未在本窗口加载）。点击状态栏可加载快照。',
			actions,
		];
		return { kind: 'external', text: '$(cloud-download)', tooltip: paragraphs.join('\n\n') };
	}

	const short = formatStatusBarTime(disk.savedAt, now);
	const paragraphs = ['**$(history) 编辑器状态快照**', details.join('\n'), actions];
	return {
		kind: 'saved',
		text: short ? `$(history) ${short}` : '$(history)',
		tooltip: paragraphs.join('\n\n'),
	};
}
