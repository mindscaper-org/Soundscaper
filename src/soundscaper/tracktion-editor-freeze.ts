/* SPDX-License-Identifier: AGPL-3.0-only */

import type { createAudioEditorController } from '../common/editor/app.js';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { createSoundscaperAudioFreezeActions } from './editor-audio-track-freeze-actions.ts';
import type { SoundscaperAudioTrackFreezePlaybackService } from './editor-audio-track-freeze-playback.ts';

export function withTracktionEditorFreeze(controller: ReturnType<typeof createAudioEditorController>,
	store: AudioEditorProjectStore, playback: SoundscaperAudioTrackFreezePlaybackService): typeof controller {
	const binding = createSoundscaperAudioFreezeActions({ store, playback }, controller, {
		async renderProductAudio(...args) {
			const { createTracktionFreezeRenderer } = await import('./tracktion-freeze-render.ts');
			return await createTracktionFreezeRenderer(store)(...args);
		},
		prepareTimePitchCaches: (project, signal) => controller.prepareCommittedTimePitchCaches(project, signal),
		sourceResolver: controller.clipTimePitchCache.createEngineSourceResolver(),
	});
	const descriptors = Object.getOwnPropertyDescriptors(controller);
	descriptors.actions = { ...descriptors.actions, value: Object.freeze({ ...controller.actions, audioFreeze: binding.actions }) };
	let disposal: Promise<void> | undefined;
	descriptors.dispose = { ...descriptors.dispose, value: () => disposal ??= dispose() };
	return Object.freeze(Object.create(Object.getPrototypeOf(controller), descriptors)) as typeof controller;

	async function dispose(): Promise<void> {
		controller.beginDisposal();
		try { await binding.dispose(); }
		catch (error) {
			controller.blockStoreClose();
			try { await controller.dispose(); }
			catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Freeze and editor cleanup failed.', { cause: cleanupError }); }
			throw error;
		} finally { playback.dispose(); }
		await controller.dispose();
	}
}
