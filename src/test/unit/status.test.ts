import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
	buildSnapshotStatus,
	escapeMarkdown,
	formatBytes,
	formatFullTime,
	formatStatusBarTime,
	type SnapshotDiskState,
} from '../../core/status';

const NOW = new Date(2026, 11, 29, 18, 0, 0);

function okDisk(overrides: Partial<Extract<SnapshotDiskState, { status: 'ok' }>> = {}): Extract<SnapshotDiskState, { status: 'ok' }> {
	return {
		status: 'ok',
		savedAt: new Date(2026, 11, 29, 10, 23, 45).toISOString(),
		groups: 2,
		tabs: 7,
		sizeBytes: 2048,
		external: false,
		...overrides,
	};
}

test('formatStatusBarTime: today shows HH:mm, other days show MM-DD, garbage is undefined', () => {
	assert.equal(formatStatusBarTime(new Date(2026, 11, 29, 10, 23).toISOString(), NOW), '10:23');
	assert.equal(formatStatusBarTime(new Date(2026, 11, 28, 10, 23).toISOString(), NOW), '12-28');
	assert.equal(formatStatusBarTime('not a date', NOW), undefined);
});

test('formatFullTime / formatBytes', () => {
	assert.equal(formatFullTime(new Date(2026, 11, 29, 10, 23, 45).toISOString()), '2026-12-29 10:23:45');
	assert.equal(formatFullTime('raw value'), 'raw value');
	assert.equal(formatBytes(512), '512 B');
	assert.equal(formatBytes(2048), '2.0 KB');
	assert.equal(formatBytes(2 * 1024 * 1024), '2.0 MB');
	assert.equal(formatBytes(-1), '');
});

test('escapeMarkdown prevents crafted dynamic text from becoming links or icons', () => {
	const escaped = escapeMarkdown('[x](command:evil) $(warning)');
	assert.ok(!escaped.includes(']('));
	assert.ok(!escaped.includes('$(warning)'));
});

test('saved: compact time in the status bar, full details and four actions in the hover panel', () => {
	const status = buildSnapshotStatus({ now: NOW, conflict: false, disk: okDisk() });
	assert.equal(status.kind, 'saved');
	assert.equal(status.text, '$(history) 10:23');
	assert.equal(status.background, undefined);
	assert.equal(status.foreground, undefined);
	assert.match(status.tooltip, /最近保存：2026-12-29 10:23:45/);
	assert.match(status.tooltip, /内容：2 个分组 · 7 个标签页/);
	assert.match(status.tooltip, /文件大小：2\.0 KB/);
	assert.match(status.tooltip, /\.vscode\/editor-state\.json/);
	for (const command of ['load', 'save', 'show', 'delete']) {
		assert.ok(status.tooltip.includes(`(command:editorStateSnapshot.${command})`), `missing action ${command}`);
	}
});

test('saved: cross-day snapshot shows MM-DD and unparseable savedAt falls back to icon only', () => {
	const crossDay = buildSnapshotStatus({
		now: NOW,
		conflict: false,
		disk: okDisk({ savedAt: new Date(2026, 11, 20, 8, 5).toISOString() }),
	});
	assert.equal(crossDay.text, '$(history) 12-20');

	const weird = buildSnapshotStatus({
		now: NOW,
		conflict: false,
		disk: okDisk({ savedAt: '[x](command:evil)' }),
	});
	assert.equal(weird.text, '$(history)');
	assert.ok(weird.tooltip.includes('\\[x\\]\\(command:evil\\)'));
	assert.ok(!weird.tooltip.includes('](command:evil)'));
});

test('missing: dimmed icon only, save action only, no load/show/delete actions', () => {
	const status = buildSnapshotStatus({ now: NOW, conflict: false, disk: { status: 'missing' } });
	assert.equal(status.kind, 'none');
	assert.equal(status.text, '$(history)');
	assert.equal(status.foreground, 'disabled');
	assert.ok(status.tooltip.includes('(command:editorStateSnapshot.save)'));
	for (const command of ['load', 'show', 'delete']) {
		assert.ok(!status.tooltip.includes(`(command:editorStateSnapshot.${command})`), `unexpected action ${command}`);
	}
});

test('external: cloud icon only, hover explains and still offers all four actions', () => {
	const status = buildSnapshotStatus({ now: NOW, conflict: false, disk: okDisk({ external: true }) });
	assert.equal(status.kind, 'external');
	assert.equal(status.text, '$(cloud-download)');
	assert.ok(status.tooltip.includes('尚未加载'));
	for (const command of ['load', 'save', 'show', 'delete']) {
		assert.ok(status.tooltip.includes(`(command:editorStateSnapshot.${command})`), `missing action ${command}`);
	}
});

test('conflict: warning colors take precedence over external and keep all actions for a readable file', () => {
	const status = buildSnapshotStatus({ now: NOW, conflict: true, disk: okDisk({ external: true }) });
	assert.equal(status.kind, 'conflict');
	assert.equal(status.text, '$(warning)');
	assert.equal(status.background, 'warning');
	assert.equal(status.foreground, 'warning');
	assert.ok(status.tooltip.includes('自动保存已跳过'));
	for (const command of ['load', 'save', 'show', 'delete']) {
		assert.ok(status.tooltip.includes(`(command:editorStateSnapshot.${command})`), `missing action ${command}`);
	}
});

test('invalid: error colors, reason shown, load action hidden', () => {
	const status = buildSnapshotStatus({
		now: NOW,
		conflict: false,
		disk: { status: 'invalid', message: '快照文件不是有效的 JSON', sizeBytes: 10 },
	});
	assert.equal(status.kind, 'invalid');
	assert.equal(status.text, '$(error)');
	assert.equal(status.background, 'error');
	assert.equal(status.foreground, 'error');
	assert.ok(status.tooltip.includes('原因：快照文件不是有效的 JSON'));
	assert.ok(status.tooltip.includes('文件大小：10 B'));
	assert.ok(!status.tooltip.includes('(command:editorStateSnapshot.load)'));
	for (const command of ['save', 'show', 'delete']) {
		assert.ok(status.tooltip.includes(`(command:editorStateSnapshot.${command})`), `missing action ${command}`);
	}
});
