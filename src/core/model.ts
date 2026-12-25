/**
 * Pure data model for the editor state snapshot.
 *
 * Nothing in this file may import `vscode`: the model, serialization and
 * decision helpers are shared between the extension host and plain-node unit
 * tests.
 */

export const SNAPSHOT_VERSION = 1;
export const STATE_DIR = '.vscode';
export const STATE_FILE_NAME = 'editor-state.json';

export interface PositionJson {
	line: number;
	character: number;
}

export interface RangeJson {
	start: PositionJson;
	end: PositionJson;
}

export interface ViewStateJson {
	/** Text editor selections. The last entry is the primary selection. */
	selections: RangeJson[];
	/** Start position of the top-most visible range at capture time. */
	visibleTop: PositionJson;
}

/**
 * Portable reference to an editor resource.
 *
 * Resources inside a workspace folder are stored as folder name (plus the
 * folder index as a fallback) and a posix relative path, so they follow the
 * workspace across machines. Everything else is stored as a full URI string.
 */
export interface ResourceRef {
	folder?: string;
	folderIndex?: number;
	path?: string;
	uri?: string;
}

interface TabFlags {
	pinned: boolean;
	preview: boolean;
}

export interface TextTab extends TabFlags {
	kind: 'text';
	resource: ResourceRef;
	viewState?: ViewStateJson;
}

export interface DiffTab extends TabFlags {
	kind: 'diff';
	original: ResourceRef;
	modified: ResourceRef;
	label?: string;
	/** True when the diff compares two notebooks (TabInputNotebookDiff). */
	notebook?: boolean;
}

export interface NotebookTab extends TabFlags {
	kind: 'notebook';
	resource: ResourceRef;
}

export interface CustomTab extends TabFlags {
	kind: 'custom';
	resource: ResourceRef;
	viewType: string;
}

export type SnapshotTab = TextTab | DiffTab | NotebookTab | CustomTab;

export interface SnapshotGroup {
	tabs: SnapshotTab[];
	/** Index into `tabs`, or -1 when no tab was active. */
	activeTab: number;
}

export interface EditorLayoutNode {
	size?: number;
	groups?: EditorLayoutNode[];
}

/** Format returned by the internal `vscode.getEditorLayout` command. */
export interface EditorLayoutTree {
	orientation?: 0 | 1;
	groups: EditorLayoutNode[];
}

export interface SnapshotPayload {
	version: number;
	activeGroup: number;
	groups: SnapshotGroup[];
	layout?: EditorLayoutTree;
}

export interface SnapshotFile extends SnapshotPayload {
	/** ISO timestamp of the save. Excluded from the content hash. */
	savedAt: string;
}
