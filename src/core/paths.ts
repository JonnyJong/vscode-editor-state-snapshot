/**
 * Posix path helpers operating on URI paths (not fsPaths), so the same logic
 * works for local and remote (vscode-remote) resources.
 */

export function stripTrailingSlashes(path: string): string {
	let end = path.length;
	while (end > 0 && path.charCodeAt(end - 1) === 47 /* `/` */) {
		end--;
	}
	return path.slice(0, end);
}

/**
 * Returns `target` relative to `base` when it is strictly inside `base`,
 * or `undefined` otherwise. Both paths are URI paths using `/` separators.
 */
export function relativePosixPath(basePath: string, targetPath: string): string | undefined {
	const base = stripTrailingSlashes(basePath);
	const target = stripTrailingSlashes(targetPath);
	if (!target) {
		return undefined;
	}
	if (base === '') {
		const relative = target.startsWith('/') ? target.slice(1) : target;
		return relative.length > 0 ? relative : undefined;
	}
	const prefix = `${base}/`;
	if (!target.startsWith(prefix)) {
		return undefined;
	}
	const relative = target.slice(prefix.length);
	return relative.length > 0 ? relative : undefined;
}

/** True when `path` is a safe relative posix path (no leading slash, no `.`/`..` segments). */
export function isSafeRelativePath(path: string): boolean {
	if (path.length === 0 || path.startsWith('/')) {
		return false;
	}
	return path.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}
