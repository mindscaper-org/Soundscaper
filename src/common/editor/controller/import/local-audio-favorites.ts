/* SPDX-License-Identifier: AGPL-3.0-only */

import type { LocalAudioDirectoryHandle, LocalAudioFolder } from './local-audio-browser.ts';

export interface LocalAudioFavorite {
	readonly id: string;
	readonly path: readonly string[];
	readonly handle?: LocalAudioDirectoryHandle;
}

const STORE = 'favorites';

export function buildLocalAudioFavorite(folder: LocalAudioFolder): LocalAudioFavorite {
	return { id: crypto.randomUUID(), path: folder.path, ...(folder.kind === 'handle' ? { handle: folder.handle } : {}) };
}

export async function findLocalAudioFavorite(favorites: readonly LocalAudioFavorite[], folder: LocalAudioFolder): Promise<LocalAudioFavorite | undefined> {
	for (const favorite of favorites) {
		if (!favorite.handle && folder.kind === 'selection' && JSON.stringify(favorite.path) === JSON.stringify(folder.path)) return favorite;
		if (favorite.handle && folder.kind === 'handle' && await favorite.handle.isSameEntry(folder.handle)) return favorite;
	}
	return undefined;
}

/** Only approved handles and display paths are saved. Audio remains with the filesystem. */
export function createLocalAudioFavorites(indexedDB: IDBFactory) {
	const open = () => new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open('soundscaper-local-audio-folders', 1);
		request.onupgradeneeded = () => { request.result.createObjectStore(STORE, { keyPath: 'id' }); };
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	async function transact<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
		const db = await open();
		try {
			return await new Promise((resolve, reject) => {
				const tx = db.transaction(STORE, mode);
				const request = operation(tx.objectStore(STORE));
				tx.oncomplete = () => resolve(request.result);
				tx.onabort = () => reject(tx.error ?? request.error);
			});
		} finally { db.close(); }
	}
	return {
		async list(): Promise<LocalAudioFavorite[]> { return transact('readonly', store => store.getAll()); },
		async save(favorite: LocalAudioFavorite): Promise<void> { await transact('readwrite', store => store.put(favorite)); },
		async remove(id: string): Promise<void> { await transact('readwrite', store => store.delete(id)); },
	};
}
