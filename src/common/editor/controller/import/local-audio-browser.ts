/* SPDX-License-Identifier: AGPL-3.0-only */

import { LEGACY_AUDIO_IMPORT_FILE_TYPES, REX_AUDIO_IMPORT_FILE_EXTENSIONS, SNDFILE_PCM_IMPORT_FILE_EXTENSIONS } from '../../import-file-extensions.ts';

const audioSuffixes = new Set([
	...Object.keys(LEGACY_AUDIO_IMPORT_FILE_TYPES), ...REX_AUDIO_IMPORT_FILE_EXTENSIONS, ...SNDFILE_PCM_IMPORT_FILE_EXTENSIONS,
	...'.aac .aif .aifc .aiff .bw64 .bwf .dts .dtshd .flac .m4a .mka .mp2 .mp3 .oga .ogg .opus .rf64 .sbc .spx .tta .wav .wave .wavpack .wb+ .wma .wv'.split(' '),
]);

export interface LocalAudioDirectoryHandle extends FileSystemDirectoryHandle {
	requestPermission?(descriptor: Readonly<{ mode: 'read' }>): Promise<PermissionState>;
}

export type LocalAudioFolder = Readonly<{
	name: string;
	path: readonly string[];
} & ({ kind: 'handle'; handle: LocalAudioDirectoryHandle } | { kind: 'selection'; entries: ReadonlyMap<string, LocalAudioEntry> })>;

export interface LocalAudioFileEntry {
	readonly kind: 'audio';
	readonly name: string;
	file(): Promise<File>;
}

export type LocalAudioEntry = LocalAudioFileEntry | Readonly<{ kind: 'folder'; name: string; folder: LocalAudioFolder }>;

export interface LocalAudioFolderSelection {
	readonly folder: LocalAudioFolder;
	find(path: readonly string[]): LocalAudioFolder | undefined;
}

type SelectionEntries = Map<string, LocalAudioEntry>;

function isAudioName(name: string): boolean {
	const dot = name.lastIndexOf('.');
	return dot > 0 && audioSuffixes.has(name.slice(dot).toLowerCase());
}

function selectionFolder(path: readonly string[], entries: SelectionEntries): LocalAudioFolder {
	return { kind: 'selection', name: path.at(-1)!, path, entries };
}

/** A browser folder-input grant holds file references for the open browsing session. */
export function localAudioFolderFromSelection(files: Iterable<File>): LocalAudioFolderSelection | null {
	const folders = new Map<string, { folder: LocalAudioFolder; entries: SelectionEntries }>();
	let root: LocalAudioFolder | undefined;
	const getFolder = (path: readonly string[]) => {
		const key = JSON.stringify(path);
		let record = folders.get(key);
		if (!record) {
			const entries: SelectionEntries = new Map();
			record = { entries, folder: selectionFolder(path, entries) };
			folders.set(key, record);
		}
		return record;
	};
	for (const file of files) {
		const segments = file.webkitRelativePath.split('/');
		if (segments.length < 2 || segments.some(segment => !segment || segment === '.' || segment === '..')) continue;
		root ??= getFolder(segments.slice(0, 1)).folder;
		if (segments[0] !== root.name || !isAudioName(file.name)) continue;
		let parent = getFolder(root.path);
		for (let depth = 1; depth < segments.length - 1; depth++) {
			const child = getFolder(segments.slice(0, depth + 1));
			parent.entries.set(child.folder.name, { kind: 'folder', name: child.folder.name, folder: child.folder });
			parent = child;
		}
		parent.entries.set(file.name, { kind: 'audio', name: file.name, file: () => Promise.resolve(file) });
	}
	return root ? { folder: root, find: path => folders.get(JSON.stringify(path))?.folder } : null;
}

export function localAudioFolderFromHandle(handle: FileSystemDirectoryHandle, parent: readonly string[] = []): LocalAudioFolder {
	return { kind: 'handle', name: handle.name, path: [...parent, handle.name], handle: handle as LocalAudioDirectoryHandle };
}

export async function readLocalAudioFolder(folder: LocalAudioFolder, signal: AbortSignal): Promise<LocalAudioEntry[]> {
	signal.throwIfAborted();
	const entries: LocalAudioEntry[] = [];
	if (folder.kind === 'selection') for (const entry of folder.entries.values()) entries.push(entry);
	else for await (const entry of folder.handle.values()) {
		signal.throwIfAborted();
		if (entry.kind === 'directory') entries.push({ kind: 'folder', name: entry.name, folder: localAudioFolderFromHandle(entry as FileSystemDirectoryHandle, folder.path) });
		else if (isAudioName(entry.name)) entries.push({ kind: 'audio', name: entry.name, file: () => (entry as FileSystemFileHandle).getFile() });
	}
	signal.throwIfAborted();
	const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
	return entries.sort((a, b) => a.kind === b.kind ? order.compare(a.name, b.name) : a.kind === 'folder' ? -1 : 1);
}
