import { createHash } from 'node:crypto';
import {
	SNAPSHOT_VERSION,
	type EditorLayoutNode,
	type EditorLayoutTree,
	type PositionJson,
	type RangeJson,
	type ResourceRef,
	type SnapshotFile,
	type SnapshotGroup,
	type SnapshotPayload,
	type SnapshotTab,
	type ViewStateJson,
} from './model';

export class SnapshotFormatError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'SnapshotFormatError';
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

function isPosition(value: unknown): value is PositionJson {
	return isRecord(value) && isNonNegativeInteger(value.line) && isNonNegativeInteger(value.character);
}

function isRange(value: unknown): value is RangeJson {
	return isRecord(value) && isPosition(value.start) && isPosition(value.end);
}

function isResourceRef(value: unknown): value is ResourceRef {
	if (!isRecord(value)) {
		return false;
	}
	const relativeOk =
		typeof value.folder === 'string' &&
		value.folder.length > 0 &&
		typeof value.path === 'string' &&
		value.path.length > 0 &&
		(value.folderIndex === undefined || isNonNegativeInteger(value.folderIndex));
	const uriOk = typeof value.uri === 'string' && value.uri.length > 0;
	return relativeOk || uriOk;
}

function validateViewState(value: unknown, where: string): void {
	if (!isRecord(value) || !Array.isArray(value.selections) || !value.selections.every(isRange) || !isPosition(value.visibleTop)) {
		throw new SnapshotFormatError(`快照文件格式不正确：${where} 的 viewState 无效`);
	}
	const viewState = value as unknown as ViewStateJson;
	if (viewState.selections.length === 0) {
		throw new SnapshotFormatError(`快照文件格式不正确：${where} 的 viewState 没有选区`);
	}
}

function validateTab(value: unknown, where: string): void {
	if (!isRecord(value)) {
		throw new SnapshotFormatError(`快照文件格式不正确：${where} 不是对象`);
	}
	if (typeof value.pinned !== 'boolean' || typeof value.preview !== 'boolean') {
		throw new SnapshotFormatError(`快照文件格式不正确：${where} 缺少 pinned/preview`);
	}
	switch (value.kind) {
		case 'text':
			if (!isResourceRef(value.resource)) {
				throw new SnapshotFormatError(`快照文件格式不正确：${where} 缺少 resource`);
			}
			if (value.viewState !== undefined) {
				validateViewState(value.viewState, where);
			}
			return;
		case 'diff':
			if (!isResourceRef(value.original) || !isResourceRef(value.modified)) {
				throw new SnapshotFormatError(`快照文件格式不正确：${where} 缺少 original/modified`);
			}
			if (value.label !== undefined && typeof value.label !== 'string') {
				throw new SnapshotFormatError(`快照文件格式不正确：${where} 的 label 无效`);
			}
			if (value.notebook !== undefined && typeof value.notebook !== 'boolean') {
				throw new SnapshotFormatError(`快照文件格式不正确：${where} 的 notebook 标记无效`);
			}
			return;
		case 'notebook':
			if (!isResourceRef(value.resource)) {
				throw new SnapshotFormatError(`快照文件格式不正确：${where} 缺少 resource`);
			}
			return;
		case 'custom':
			if (!isResourceRef(value.resource) || typeof value.viewType !== 'string' || value.viewType.length === 0) {
				throw new SnapshotFormatError(`快照文件格式不正确：${where} 缺少 resource/viewType`);
			}
			return;
		default:
			throw new SnapshotFormatError(`快照文件格式不正确：${where} 的类型 ${String(value.kind)} 不受支持`);
	}
}

function validateGroup(value: unknown, where: string): void {
	if (!isRecord(value) || !Array.isArray(value.tabs) || typeof value.activeTab !== 'number' || !Number.isInteger(value.activeTab)) {
		throw new SnapshotFormatError(`快照文件格式不正确：${where} 结构无效`);
	}
	const tabs = value.tabs as unknown[];
	if (value.activeTab < -1 || value.activeTab >= tabs.length) {
		throw new SnapshotFormatError(`快照文件格式不正确：${where} 的 activeTab 越界`);
	}
	tabs.forEach((tab, index) => validateTab(tab, `${where}.tabs[${index}]`));
}

function validateLayoutNode(value: unknown, where: string, depth: number): void {
	if (depth > 50 || !isRecord(value)) {
		throw new SnapshotFormatError(`快照文件格式不正确：${where} 的 layout 节点无效`);
	}
	if (value.size !== undefined && (!isFiniteNumber(value.size) || value.size <= 0)) {
		throw new SnapshotFormatError(`快照文件格式不正确：${where} 的 layout size 无效`);
	}
	if (value.groups !== undefined) {
		if (!Array.isArray(value.groups) || value.groups.length === 0) {
			throw new SnapshotFormatError(`快照文件格式不正确：${where} 的 layout 分组无效`);
		}
		(value.groups as unknown[]).forEach((node, index) => validateLayoutNode(node, `${where}.groups[${index}]`, depth + 1));
	}
}

function validateLayout(value: unknown): void {
	if (!isRecord(value) || (value.orientation !== undefined && value.orientation !== 0 && value.orientation !== 1)) {
		throw new SnapshotFormatError('快照文件格式不正确：layout 无效');
	}
	if (!Array.isArray(value.groups) || value.groups.length === 0) {
		throw new SnapshotFormatError('快照文件格式不正确：layout.groups 无效');
	}
	(value.groups as unknown[]).forEach((node, index) => validateLayoutNode(node, `layout.groups[${index}]`, 1));
}

function validatePayload(value: Record<string, unknown>): void {
	if (value.version !== SNAPSHOT_VERSION) {
		throw new SnapshotFormatError(`不支持的快照版本：${String(value.version)}`);
	}
	if (!Array.isArray(value.groups)) {
		throw new SnapshotFormatError('快照文件格式不正确：缺少 groups');
	}
	const groups = value.groups as unknown[];
	groups.forEach((group, index) => validateGroup(group, `groups[${index}]`));
	if (!Number.isInteger(value.activeGroup) || (value.activeGroup as number) < -1 || (value.activeGroup as number) >= groups.length) {
		throw new SnapshotFormatError('快照文件格式不正确：activeGroup 越界');
	}
	if (value.layout !== undefined) {
		validateLayout(value.layout);
	}
}

/** Parses and validates a snapshot file. Throws {@link SnapshotFormatError} on invalid input. */
export function parseSnapshot(text: string): SnapshotFile {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		throw new SnapshotFormatError('快照文件不是有效的 JSON');
	}
	if (!isRecord(raw)) {
		throw new SnapshotFormatError('快照文件格式不正确：顶层不是对象');
	}
	if (typeof raw.savedAt !== 'string') {
		throw new SnapshotFormatError('快照文件格式不正确：缺少 savedAt');
	}
	validatePayload(raw);
	return raw as unknown as SnapshotFile;
}

/** Returns the snapshot without its volatile `savedAt` field. */
export function payloadOf(file: SnapshotFile): SnapshotPayload {
	const { savedAt: _savedAt, ...payload } = file;
	return payload as SnapshotPayload;
}

/** Recursively sorts object keys so hashing does not depend on key order or whitespace. */
export function canonicalize(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(canonicalize);
	}
	if (isRecord(value)) {
		const result: Record<string, unknown> = {};
		for (const key of Object.keys(value).sort()) {
			const entry = value[key];
			if (entry !== undefined) {
				result[key] = canonicalize(entry);
			}
		}
		return result;
	}
	return value;
}

export function canonicalStringify(value: unknown): string {
	return JSON.stringify(canonicalize(value));
}

export function hashPayload(payload: SnapshotPayload): string {
	return createHash('sha256').update(canonicalStringify(payload), 'utf8').digest('hex');
}

export function hashSnapshot(file: SnapshotFile): string {
	return hashPayload(payloadOf(file));
}

/**
 * Builds a fresh snapshot file from a payload. Only known fields are written,
 * with `version` and `savedAt` first for readability.
 */
export function buildSnapshotFile(payload: SnapshotPayload, savedAt: string = new Date().toISOString()): SnapshotFile {
	const file: SnapshotFile = {
		version: SNAPSHOT_VERSION,
		savedAt,
		activeGroup: payload.activeGroup,
		groups: payload.groups,
	};
	if (payload.layout !== undefined) {
		file.layout = payload.layout;
	}
	return file;
}

export function serializeSnapshot(file: SnapshotFile): string {
	return `${JSON.stringify(file, null, 2)}\n`;
}

/** Non-throwing check used for the payload returned by `vscode.getEditorLayout`. */
export function isEditorLayoutTree(value: unknown): value is EditorLayoutTree {
	try {
		validateLayout(value);
		return true;
	} catch {
		return false;
	}
}

/** Counts leaf groups in a layout tree (nodes without nested groups). */
export function countLayoutLeaves(layout: EditorLayoutTree): number {
	const countNode = (node: EditorLayoutNode): number =>
		node.groups && node.groups.length > 0 ? node.groups.reduce((sum, child) => sum + countNode(child), 0) : 1;
	return layout.groups.reduce((sum, node) => sum + countNode(node), 0);
}

/** Creates an empty snapshot payload (no groups). */
export function emptyPayload(): SnapshotPayload {
	return { version: SNAPSHOT_VERSION, activeGroup: -1, groups: [] };
}

export type { SnapshotGroup, SnapshotTab };
