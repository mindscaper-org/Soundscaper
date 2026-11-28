/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioEditorProjectStoreOptions } from '../common/editor/storage/project-store-options.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import type { SoundscaperDesktopProjectLibraryRenderer } from './desktop-project-library-renderer.ts';
import type { SoundscaperDesktopProjectLibraryShadowStore } from './desktop-project-library-shadow-store.ts';
import { createSoundscaperProjectRuntimeSelection } from './editor-project-runtime-selection.ts';

const DESKTOP_LIBRARY_ADOPTED = 'soundscaper-tracktion-desktop-library-adopted';

export async function createTracktionEditorProjectEnvironment(options: AudioEditorProjectStoreOptions) {
	const runtime = createSoundscaperProjectRuntimeSelection();
	const localStore = runtime.createProjectStore(options);
	try {
		await localStore.ready();
		const desktopProjectLibrary = Object.hasOwn(globalThis, 'soundscaperProjectLibraryDesktop')
			? await import('./desktop-project-library-renderer.ts').then(({ connectSoundscaperDesktopProjectLibraryRenderer }) =>
				connectSoundscaperDesktopProjectLibraryRenderer(runtime.runtimeProfile, {
					store: localStore as unknown as SoundscaperDesktopProjectLibraryShadowStore,
				}))
			: null;
		if (desktopProjectLibrary) await adoptLocalEdits(localStore, desktopProjectLibrary);
		const store = desktopProjectLibrary
			? (await import('./desktop-project-library-store-adapter.ts')).createSoundscaperDesktopProjectStoreAdapter(
				runtime.runtimeProfile, { localStore, desktopProjectLibrary },
			)
			: localStore;
		return { runtime, store, desktopProjectLibrary, close: () => localStore.close() };
	} catch (error) {
		try { await localStore.close(); }
		catch (cleanupError) {
			throw new AggregateError([error, cleanupError], 'Soundscaper project library startup and cleanup failed.', { cause: cleanupError });
		}
		throw error;
	}
}

async function adoptLocalEdits(localStore: AudioEditorProjectStore, library: SoundscaperDesktopProjectLibraryRenderer) {
	if (await localStore.loadSetting(DESKTOP_LIBRARY_ADOPTED) === true) return;
	const localProjects = await localStore.listProjects();
	if (localProjects.length) {
		const existingIds = new Set((await library.listProjects()).map(({ id }) => id));
		for (const { id } of localProjects) {
			if (existingIds.has(id)) continue;
			const project = await localStore.loadProject(id);
			if (project) await library.createScapeProjectIfAbsent(project);
		}
	}
	await localStore.saveSetting(DESKTOP_LIBRARY_ADOPTED, true);
}
