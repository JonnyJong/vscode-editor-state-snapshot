import * as vscode from 'vscode';
import type { ResourceRef } from '../core/model';
import { isSafeRelativePath, relativePosixPath, stripTrailingSlashes } from '../core/paths';

/**
 * Builds a portable reference for an editor resource.
 * Returns undefined for `untitled` resources (their content cannot be restored).
 */
export function makeResourceRef(uri: vscode.Uri, folders: readonly vscode.WorkspaceFolder[]): ResourceRef | undefined {
	if (uri.scheme === 'untitled') {
		return undefined;
	}
	if (!uri.query && !uri.fragment) {
		let best: { folder: vscode.WorkspaceFolder; index: number; rel: string } | undefined;
		for (let index = 0; index < folders.length; index++) {
			const folder = folders[index];
			const folderUri = folder.uri;
			if (folderUri.scheme !== uri.scheme || folderUri.authority !== uri.authority) {
				continue;
			}
			const rel = relativePosixPath(folderUri.path, uri.path);
			if (rel && isSafeRelativePath(rel) && (!best || folderUri.path.length > best.folder.uri.path.length)) {
				best = { folder, index, rel };
			}
		}
		if (best) {
			return { folder: best.folder.name, folderIndex: best.index, path: best.rel };
		}
	}
	return { uri: uri.toString() };
}

/** Resolves a reference captured by {@link makeResourceRef} against the current workspace folders. */
export function resolveResourceRef(ref: ResourceRef, folders: readonly vscode.WorkspaceFolder[]): vscode.Uri | undefined {
	if (typeof ref.folder === 'string' && typeof ref.path === 'string') {
		if (!isSafeRelativePath(ref.path)) {
			return undefined;
		}
		let folder = folders.find((candidate) => candidate.name === ref.folder);
		if (!folder && typeof ref.folderIndex === 'number') {
			folder = folders[ref.folderIndex];
		}
		if (!folder) {
			return undefined;
		}
		const base = stripTrailingSlashes(folder.uri.path);
		return folder.uri.with({ path: `${base}/${ref.path}` });
	}
	if (typeof ref.uri === 'string' && ref.uri.length > 0) {
		try {
			return vscode.Uri.parse(ref.uri, true);
		} catch {
			return undefined;
		}
	}
	return undefined;
}

/** True when the reference is workspace-relative (and therefore must exist via workspace.fs). */
export function isRelativeRef(ref: ResourceRef): boolean {
	return typeof ref.folder === 'string' && typeof ref.path === 'string';
}
