/**
 * Pure decision functions shared by the extension host and unit tests.
 *
 * Vocabulary:
 * - `diskHash`: content hash of the snapshot file currently on disk (undefined when missing).
 * - `lastSeenHash`: the hash this client last acknowledged (by loading or saving).
 */

export type ConflictMode = 'skip' | 'overwrite' | 'prompt';
export type AutoLoadMode = 'prompt' | 'auto' | 'off';

export type AutoSaveAction =
	/** The file already has exactly the candidate content; nothing to write. */
	| 'noop'
	/** Safe to overwrite: either no file exists or it is the version this client acknowledged. */
	| 'write'
	| 'skip-conflict'
	| 'overwrite-conflict'
	| 'prompt-conflict';

export function decideAutoSave(input: {
	candidateHash: string;
	diskHash?: string;
	lastSeenHash?: string;
	onConflict: ConflictMode;
}): AutoSaveAction {
	const { candidateHash, diskHash, lastSeenHash, onConflict } = input;
	if (diskHash === candidateHash) {
		return 'noop';
	}
	if (diskHash === undefined || diskHash === lastSeenHash) {
		return 'write';
	}
	// The snapshot was changed by another window/machine and this client has
	// not acknowledged that version yet.
	switch (onConflict) {
		case 'overwrite':
			return 'overwrite-conflict';
		case 'prompt':
			return 'prompt-conflict';
		default:
			return 'skip-conflict';
	}
}

export type ManualSaveAction = 'write' | 'noop' | 'confirm-overwrite';

export function decideManualSave(input: { candidateHash: string; diskHash?: string; lastSeenHash?: string }): ManualSaveAction {
	const { candidateHash, diskHash, lastSeenHash } = input;
	if (diskHash === candidateHash) {
		return 'noop';
	}
	if (diskHash === undefined || diskHash === lastSeenHash) {
		return 'write';
	}
	return 'confirm-overwrite';
}

export type StartupAction =
	/** Nothing to do. */
	| 'none'
	/** Current live state already equals the snapshot (or first-run prompt disabled); just record the hash. */
	| 'ack'
	/** Notify the user and ask whether to load. */
	| 'prompt'
	/** Load silently (dirty editors still trigger the modal). */
	| 'load';

export function decideStartup(input: {
	diskHash?: string;
	lastSeenHash?: string;
	currentHash?: string;
	mode: AutoLoadMode;
	promptOnFirstRun: boolean;
}): StartupAction {
	const { diskHash, lastSeenHash, currentHash, mode, promptOnFirstRun } = input;
	if (diskHash === undefined || diskHash === lastSeenHash) {
		return 'none';
	}
	if (currentHash !== undefined && currentHash === diskHash) {
		return 'ack';
	}
	if (lastSeenHash === undefined && !promptOnFirstRun) {
		return 'ack';
	}
	if (mode === 'off') {
		return 'none';
	}
	return mode === 'auto' ? 'load' : 'prompt';
}
