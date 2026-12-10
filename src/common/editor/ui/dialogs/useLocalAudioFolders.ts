/* SPDX-License-Identifier: AGPL-3.0-only */

import { useEffect, useRef, useState } from 'react';
import { localAudioFolderFromHandle, localAudioFolderFromSelection, readLocalAudioFolder,
	type LocalAudioDirectoryHandle, type LocalAudioEntry, type LocalAudioFolder, type LocalAudioFolderSelection } from '../../controller/import/local-audio-browser.ts';
import { buildLocalAudioFavorite, createLocalAudioFavorites, findLocalAudioFavorite, type LocalAudioFavorite } from '../../controller/import/local-audio-favorites.ts';
import type { LOCAL_AUDIO_BROWSER_COPY } from '../../../i18n/editor-local-audio-browser-copy.ts';

type Copy = Readonly<{ [Key in keyof typeof LOCAL_AUDIO_BROWSER_COPY]: string }>;

export function useLocalAudioFolders(copy: Copy) {
	const inputRef = useRef<HTMLInputElement>(null);
	const selection = useRef<LocalAudioFolderSelection | null>(null);
	const expectedPath = useRef<readonly string[] | null>(null);
	const [store] = useState(() => createLocalAudioFavorites(globalThis.indexedDB));
	const [favorites, setFavorites] = useState<LocalAudioFavorite[] | null>(null);
	const [match, setMatch] = useState<{ folder: LocalAudioFolder; favorite: LocalAudioFavorite | undefined } | null>(null);
	const [folders, setFolders] = useState<readonly LocalAudioFolder[]>([]);
	const [read, setRead] = useState<{ folder: LocalAudioFolder; entries: readonly LocalAudioEntry[] } | null>(null);
	const [notice, setNotice] = useState('');
	const [error, setError] = useState('');
	const [saving, setSaving] = useState(false);
	const [choosing, setChoosing] = useState(false);
	const folder = folders.at(-1);
	useEffect(() => {
		const input = inputRef.current;
		const cancel = () => { expectedPath.current = null; setNotice(''); };
		input?.addEventListener('cancel', cancel);
		return () => input?.removeEventListener('cancel', cancel);
	}, []);

	useEffect(() => {
		let current = true;
		void store.list().then(items => { if (current) setFavorites(items); }, () => {
			if (current) setError(copy.favoriteStorageFailed);
		});
		return () => { current = false; };
	}, [copy.favoriteStorageFailed, store]);

	useEffect(() => {
		if (!folder) return;
		const request = new AbortController();
		void readLocalAudioFolder(folder, request.signal).then(entries => {
			if (!request.signal.aborted) setRead({ folder, entries });
		}, () => {
			if (!request.signal.aborted) { setRead({ folder, entries: [] }); setError(copy.folderUnavailable); }
		});
		return () => request.abort();
	}, [copy.folderUnavailable, folder]);

	useEffect(() => {
		if (!folder || !favorites) return;
		let current = true;
		void findLocalAudioFavorite(favorites, folder).then(favorite => {
			if (current) setMatch({ folder, favorite });
		}, () => { if (current) setError(copy.favoriteStorageFailed); });
		return () => { current = false; };
	}, [copy.favoriteStorageFailed, favorites, folder]);

	function navigate(next: readonly LocalAudioFolder[]): void {
		setError(''); setNotice(''); setFolders(next);
	}

	function chooseWithInput(path: readonly string[] | null): void {
		expectedPath.current = path;
		setNotice(path ? copy.chooseFavorite : '');
		inputRef.current?.click();
	}

	async function chooseFolder(): Promise<void> {
		const scope = globalThis as typeof globalThis & { showDirectoryPicker?: (options: { mode: 'read' }) => Promise<LocalAudioDirectoryHandle> };
		if (!scope.showDirectoryPicker) { chooseWithInput(null); return; }
		setChoosing(true);
		try {
			const handle = await scope.showDirectoryPicker({ mode: 'read' });
			selection.current = null;
			navigate([localAudioFolderFromHandle(handle)]);
		} catch (cause) {
			if (!(cause instanceof DOMException && cause.name === 'AbortError')) chooseWithInput(null);
		} finally { setChoosing(false); }
	}

	function selectionPath(tree: LocalAudioFolderSelection, path: readonly string[]): LocalAudioFolder[] | null {
		const chain = path.map((_, index) => tree.find(path.slice(0, index + 1)));
		return chain.every(node => node !== undefined) ? chain : null;
	}

	function receiveSelection(files: FileList | null): void {
		const path = expectedPath.current;
		expectedPath.current = null;
		if (!files?.length) { if (path) setError(copy.favoriteUnavailable); return; }
		const tree = localAudioFolderFromSelection(files);
		const chain = tree ? (path ? selectionPath(tree, path) : [tree.folder]) : null;
		if (!tree || !chain) { setNotice(''); setError(path ? copy.favoriteUnavailable : copy.folderUnavailable); return; }
		selection.current = tree;
		navigate(chain);
	}

	async function openFavorite(favorite: LocalAudioFavorite): Promise<void> {
		const handle = favorite.handle;
		if (!handle) {
			const chain = selection.current && selectionPath(selection.current, favorite.path);
			if (chain) navigate(chain);
			else chooseWithInput(favorite.path);
			return;
		}
		setChoosing(true);
		try {
			if (handle.requestPermission && await handle.requestPermission({ mode: 'read' }) !== 'granted') {
				setError(copy.folderUnavailable); return;
			}
			navigate([localAudioFolderFromHandle(handle, favorite.path.slice(0, -1))]);
		} catch { setError(copy.folderUnavailable); }
		finally { setChoosing(false); }
	}

	async function writeFavorite(write: () => Promise<void>): Promise<void> {
		if (saving) return;
		setSaving(true); setError('');
		try {
			await write();
			setFavorites(await store.list());
		} catch { setError(copy.favoriteStorageFailed); }
		finally { setSaving(false); }
	}
	const removeFavorite = (id: string) => writeFavorite(() => store.remove(id));
	async function toggleFavorite(): Promise<void> {
		if (!folder || match?.folder !== folder || !favorites) return;
		if (match.favorite) await removeFavorite(match.favorite.id);
		else await writeFavorite(() => store.save(buildLocalAudioFavorite(folder)));
	}

	return { inputRef, folders, folder, favorites, notice, error, choosing, saving, setError, navigate,
		entries: read?.folder === folder ? read?.entries : undefined,
		favorite: match?.folder === folder ? match?.favorite : undefined,
		canFavorite: Boolean(folder && match?.folder === folder && !saving),
		chooseFolder, receiveSelection, openFavorite, toggleFavorite, removeFavorite };
}
