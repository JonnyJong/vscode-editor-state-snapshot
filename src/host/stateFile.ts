import * as path from 'node:path';
import * as vscode from 'vscode';
import { STATE_DIR, STATE_FILE_NAME, type SnapshotFile } from '../core/model';
import { SnapshotFormatError, hashSnapshot, parseSnapshot, serializeSnapshot } from '../core/serialize';

export interface StateLocation {
	/** Workspace folder or workspace-file directory that holds `.vscode`. */
	base: vscode.Uri;
	/** `<base>/.vscode/editor-state.json` as a URI (may be remote). */
	file: vscode.Uri;
	/** `<base>/.vscode` */
	dir: vscode.Uri;
}

function dirUri(base: vscode.Uri): vscode.Uri {
	// For remote workspaces `uri.path` is the remote posix path; `path.posix` keeps it intact.
	return base.with({ path: path.posix.dirname(base.path), query: '', fragment: '' });
}

/**
 * Resolves the snapshot file location for the current workspace:
 * - single folder: `<folder>/.vscode/editor-state.json`
 * - saved `.code-workspace`: `<workspace file dir>/.vscode/editor-state.json`
 * - unsaved multi-root workspace or no folder: undefined
 */
export function resolveStateLocation(): StateLocation | undefined {
	const folders = vscode.workspace.workspaceFolders;
	const workspaceFile = vscode.workspace.workspaceFile;
	let base: vscode.Uri | undefined;
	if (workspaceFile && workspaceFile.scheme !== 'untitled') {
		base = dirUri(workspaceFile);
	} else if (folders && folders.length === 1) {
		base = folders[0].uri;
	}
	if (!base) {
		return undefined;
	}
	const dir = vscode.Uri.joinPath(base, STATE_DIR);
	return { base, dir, file: vscode.Uri.joinPath(dir, STATE_FILE_NAME) };
}

export type DiskState =
	| { status: 'missing' }
	| { status: 'invalid'; message: string; sizeBytes?: number }
	| { status: 'error'; message: string }
	| { status: 'ok'; file: SnapshotFile; hash: string; sizeBytes: number };

export function errorMessage(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}
	return String(error);
}

function isNotFoundError(error: unknown): boolean {
	const code = (error as { code?: unknown } | undefined)?.code;
	return code === 'FileNotFound' || code === 'EntryNotFound' || code === 'ENOENT';
}

/** Reads and validates the snapshot file. Format problems are reported as `invalid`, IO errors as `error`. */
export async function readState(location: StateLocation): Promise<DiskState> {
	let bytes: Uint8Array;
	try {
		bytes = await vscode.workspace.fs.readFile(location.file);
	} catch (error) {
		if (isNotFoundError(error)) {
			return { status: 'missing' };
		}
		return { status: 'error', message: errorMessage(error) };
	}
	const sizeBytes = bytes.byteLength;
	let text: string;
	try {
		text = new TextDecoder('utf-8').decode(bytes);
	} catch (error) {
		return { status: 'invalid', message: `无法解码快照文件：${errorMessage(error)}`, sizeBytes };
	}
	if (text.charCodeAt(0) === 0xfeff) {
		text = text.slice(1);
	}
	try {
		const file = parseSnapshot(text);
		return { status: 'ok', file, hash: hashSnapshot(file), sizeBytes };
	} catch (error) {
		if (error instanceof SnapshotFormatError) {
			return { status: 'invalid', message: error.message, sizeBytes };
		}
		return { status: 'invalid', message: errorMessage(error), sizeBytes };
	}
}

export async function writeState(location: StateLocation, file: SnapshotFile): Promise<void> {
	const text = serializeSnapshot(file);
	await vscode.workspace.fs.createDirectory(location.dir);
	await vscode.workspace.fs.writeFile(location.file, new TextEncoder().encode(text));
}

/** Deletes the snapshot file; a missing file is not an error. */
export async function deleteState(location: StateLocation): Promise<void> {
	try {
		await vscode.workspace.fs.delete(location.file);
	} catch (error) {
		if (!isNotFoundError(error)) {
			throw error;
		}
	}
}
