import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
	SnapshotFormatError,
	buildSnapshotFile,
	canonicalStringify,
	countLayoutLeaves,
	hashPayload,
	hashSnapshot,
	parseSnapshot,
	payloadOf,
	serializeSnapshot,
} from '../../core/serialize';
import type { SnapshotPayload } from '../../core/model';

function samplePayload(): SnapshotPayload {
	return {
		version: 1,
		activeGroup: 1,
		groups: [
			{
				activeTab: 1,
				tabs: [
					{
						kind: 'text',
						resource: { folder: 'proj', folderIndex: 0, path: 'src/a.ts' },
						pinned: false,
						preview: false,
						viewState: {
							selections: [{ start: { line: 1, character: 2 }, end: { line: 1, character: 4 } }],
							visibleTop: { line: 0, character: 0 },
						},
					},
					{
						kind: 'diff',
						original: { uri: 'git:/repo/src/a.ts?ref=HEAD' },
						modified: { folder: 'proj', folderIndex: 0, path: 'src/a.ts' },
						label: 'a.ts (Working Tree)',
						pinned: true,
						preview: false,
					},
				],
			},
			{
				activeTab: 0,
				tabs: [{ kind: 'text', resource: { uri: 'file:///outside/readme.md' }, pinned: false, preview: true }],
			},
		],
		layout: {
			orientation: 0,
			groups: [{ size: 0.3 }, { groups: [{ size: 0.6 }, { size: 0.4 }], size: 0.7 }],
		},
	};
}

test('serialize + parse round-trips a snapshot file', () => {
	const payload = samplePayload();
	const file = buildSnapshotFile(payload, '2026-12-25T10:00:00.000Z');
	const text = serializeSnapshot(file);
	const parsed = parseSnapshot(text);
	assert.deepEqual(parsed, file);
	assert.equal(parsed.savedAt, '2026-12-25T10:00:00.000Z');
	assert.deepEqual(payloadOf(parsed), payload);
});

test('hash ignores savedAt', () => {
	const payload = samplePayload();
	const a = buildSnapshotFile(payload, '2026-01-01T00:00:00.000Z');
	const b = buildSnapshotFile(payload, '2026-12-31T23:59:59.999Z');
	assert.equal(hashSnapshot(a), hashSnapshot(b));
	assert.equal(hashPayload(payload), hashSnapshot(a));
});

test('hash ignores whitespace and object key order', () => {
	const payload = samplePayload();
	const expected = hashPayload(payload);
	const reordered = JSON.stringify({
		layout: {
			groups: [{ size: 0.3 }, { size: 0.7, groups: [{ size: 0.6 }, { size: 0.4 }] }],
			orientation: 0,
		},
		groups: payload.groups.map((group) => ({
			tabs: group.tabs.map((tab) => {
				if (tab.kind === 'text') {
					return {
						preview: tab.preview,
						resource: tab.resource,
						kind: tab.kind,
						pinned: tab.pinned,
						...(tab.viewState ? { viewState: tab.viewState } : {}),
					};
				}
				return tab;
			}),
			activeTab: group.activeTab,
		})),
		activeGroup: payload.activeGroup,
		version: payload.version,
		savedAt: 'ignored',
	});
	assert.equal(hashSnapshot(parseSnapshot(reordered)), expected);
});

test('hash changes when snapshot content changes', () => {
	const payload = samplePayload();
	const base = hashPayload(payload);
	const changed = samplePayload();
	changed.groups[1].tabs[0] = {
		kind: 'text',
		resource: { uri: 'file:///outside/other.md' },
		pinned: true,
		preview: true,
	};
	assert.notEqual(hashPayload(changed), base);
});

test('canonicalStringify sorts nested keys', () => {
	assert.equal(canonicalStringify({ b: 1, a: { d: 2, c: [{ z: 1, y: 2 }] } }), '{"a":{"c":[{"y":2,"z":1}],"d":2},"b":1}');
});

test('countLayoutLeaves counts empty-group leaves', () => {
	assert.equal(countLayoutLeaves(samplePayload().layout!), 3);
	assert.equal(countLayoutLeaves({ groups: [{}, {}] }), 2);
});

test('parseSnapshot rejects invalid input', () => {
	const valid = buildSnapshotFile(samplePayload(), '2026-12-25T10:00:00.000Z');
	const mutate = (fn: (obj: Record<string, any>) => void): string => {
		const clone = JSON.parse(JSON.stringify(valid));
		fn(clone);
		return JSON.stringify(clone);
	};
	assert.throws(() => parseSnapshot('not json'), SnapshotFormatError);
	assert.throws(() => parseSnapshot('[]'), /顶层不是对象/);
	assert.throws(() => parseSnapshot(mutate((o) => delete o.savedAt)), /savedAt/);
	assert.throws(() => parseSnapshot(mutate((o) => (o.version = 2))), /不支持的快照版本/);
	assert.throws(() => parseSnapshot(mutate((o) => (o.activeGroup = 9))), /activeGroup/);
	assert.throws(() => parseSnapshot(mutate((o) => (o.groups[0].activeTab = 5))), /activeTab/);
	assert.throws(() => parseSnapshot(mutate((o) => (o.groups[0].tabs[0].kind = 'webview'))), /不受支持/);
	assert.throws(() => parseSnapshot(mutate((o) => (o.groups[0].tabs[0].viewState.selections = []))), /viewState/);
	assert.throws(() => parseSnapshot(mutate((o) => (o.groups[0].tabs[1].modified = {}))), /original\/modified/);
	assert.throws(() => parseSnapshot(mutate((o) => (o.layout.orientation = 3))), /layout/);
	assert.throws(() => parseSnapshot(mutate((o) => (o.layout.groups[0].size = 0))), /layout size/);
	assert.throws(() => parseSnapshot(mutate((o) => (o.groups[0].tabs[2] = { kind: 'custom', resource: {}, viewType: 'x', pinned: false, preview: false }))), /resource/);
});

test('parseSnapshot accepts an empty editor state', () => {
	const file = buildSnapshotFile({ version: 1, activeGroup: -1, groups: [] }, '2026-12-25T10:00:00.000Z');
	const parsed = parseSnapshot(serializeSnapshot(file));
	assert.deepEqual(parsed, file);
});
