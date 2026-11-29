/* SPDX-License-Identifier: AGPL-3.0-only */

import type { createAudioEditorController } from '../common/editor/app.js';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { createSoundscaperAudioFreezeActions } from './editor-audio-track-freeze-actions.ts';
import type { SoundscaperAudioTrackFreezePlaybackService } from './editor-audio-track-freeze-playback.ts';
import { createSoundscaperAutomationControllerBinding } from './editor-automation-controller.ts';

export function withTracktionEditorWorkflows(controller: ReturnType<typeof createAudioEditorController>,
	store: AudioEditorProjectStore, playback: SoundscaperAudioTrackFreezePlaybackService): typeof controller {
	const binding = createSoundscaperAudioFreezeActions({ store, playback }, controller, {
		async renderProductAudio(...args) {
			const { createTracktionFreezeRenderer } = await import('./tracktion-freeze-render.ts');
			return await createTracktionFreezeRenderer(store)(...args);
		},
		prepareTimePitchCaches: (project, signal) => controller.prepareCommittedTimePitchCaches(project, signal),
		sourceResolver: controller.clipTimePitchCache.createEngineSourceResolver(),
	});
	const automation = createSoundscaperAutomationControllerBinding(controller);
	const descriptors = Object.getOwnPropertyDescriptors(controller);
	descriptors.actions = { ...descriptors.actions, value: Object.freeze({ ...controller.actions,
		audioFreeze: binding.actions, audioAutomation: automation.actions }) };
	let disposal: Promise<void> | undefined;
	descriptors.dispose = { ...descriptors.dispose, value: () => disposal ??= dispose() };
	return Object.freeze(Object.create(Object.getPrototypeOf(controller), descriptors)) as typeof controller;

	async function dispose(): Promise<void> {
		controller.beginDisposal();
		const outcomes = await Promise.allSettled([binding.dispose(), Promise.resolve().then(automation.dispose)]);
		if (outcomes[0].status === 'rejected') controller.blockStoreClose();
		playback.dispose();
		outcomes.push(...await Promise.allSettled([controller.dispose()]));
		const errors = outcomes.flatMap(outcome => outcome.status === 'rejected' ? [outcome.reason] : []);
		if (errors.length === 1) throw errors[0];
		if (errors.length > 1) throw new AggregateError(errors, 'Soundscaper workflow cleanup failed.', { cause: errors[0] });
	}
}
