/* SPDX-License-Identifier: AGPL-3.0-only */

import type { createAudioEditorController } from '../common/editor/app.js';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import type { createDesktopMacroFileBatchBinding, DesktopMacroFileBatchAction } from './desktop-macro-file-batch.ts';
import { createSoundscaperAudioFreezeActions } from './editor-audio-track-freeze-actions.ts';
import type { SoundscaperAudioTrackFreezePlaybackService } from './editor-audio-track-freeze-playback.ts';
import { createSoundscaperAutomationControllerBinding } from './editor-automation-controller.ts';
import type { TracktionEffectAuthoringBridge } from './tracktion-effect-contract.ts';
import type { TracktionEffectStateLibrary } from './tracktion-effect-authoring.ts';
import type { createTracktionSavedEffectAdmission } from './tracktion-saved-effect-admission.ts';

export function withTracktionEditorWorkflows(controller: ReturnType<typeof createAudioEditorController>,
	store: AudioEditorProjectStore, playback: SoundscaperAudioTrackFreezePlaybackService, nativeEffects?: Readonly<{
		bridge: TracktionEffectAuthoringBridge;
		library: TracktionEffectStateLibrary;
		admission: ReturnType<typeof createTracktionSavedEffectAdmission>;
	}>, batch?: NonNullable<ReturnType<typeof createDesktopMacroFileBatchBinding>>): typeof controller {
	const binding = createSoundscaperAudioFreezeActions({ store, playback }, controller, {
		async renderProductAudio(...args) {
			const { createTracktionFreezeRenderer } = await import('./tracktion-freeze-render.ts');
			return await createTracktionFreezeRenderer(store)(...args);
		},
	});
	const automation = createSoundscaperAutomationControllerBinding(controller);
	const descriptors = Object.getOwnPropertyDescriptors(controller);
	let closing = false;
	const applyToFiles: DesktopMacroFileBatchAction = request => {
		if (!batch || closing) return Promise.reject(new Error('The macro batch editor has closed.'));
		return batch.applyToFiles(request);
	};
	descriptors.actions = { ...descriptors.actions, value: Object.freeze({ ...controller.actions,
		...(batch && { macros: Object.freeze({ ...controller.actions.macros, applyToFiles }) }),
		audioFreeze: binding.actions, audioAutomation: automation.actions }) };
	let disposal: Promise<void> | undefined;
	let closeEffectManager: (() => void) | undefined;
	let effectManagerOpening = false;
	descriptors.beginDisposal = { ...descriptors.beginDisposal, value: beginDisposal };
	descriptors.dispose = { ...descriptors.dispose, value: () => disposal ??= dispose() };
	return Object.freeze(Object.create(Object.getPrototypeOf(controller), {
		...descriptors,
		...(nativeEffects && { openTracktionEffectManager: { value: openEffectManager } }),
	})) as typeof controller;

	async function openEffectManager(presentation: Readonly<{ copy: Readonly<Record<string, string>>; locale: string }>, requestedStableId?: string): Promise<void> {
		if (!nativeEffects || disposal || effectManagerOpening) return;
		effectManagerOpening = true;
		try {
			const [{ openTracktionEffectManager }, { createTracktionEffectAuthoring }] = await Promise.all([
				import('./ui/TracktionEffectManager.tsx'), import('./tracktion-effect-authoring.ts'),
			]);
			if (disposal) return;
			closeEffectManager?.();
			closeEffectManager = openTracktionEffectManager(controller,
				createTracktionEffectAuthoring(controller, nativeEffects.bridge, nativeEffects.library, nativeEffects.admission), presentation, requestedStableId);
		} finally { effectManagerOpening = false; }
	}

	function beginDisposal(): void {
		if (closing) return;
		closing = true;
		batch?.cancel();
		controller.beginDisposal();
	}

	async function dispose(): Promise<void> {
		closeEffectManager?.();
		beginDisposal();
		await batch?.drain();
		const outcomes = await Promise.allSettled([binding.dispose(), Promise.resolve().then(automation.dispose)]);
		if (outcomes[0].status === 'rejected') controller.blockStoreClose();
		playback.dispose();
		outcomes.push(...await Promise.allSettled([controller.dispose()]));
		const errors = outcomes.flatMap(outcome => outcome.status === 'rejected' ? [outcome.reason] : []);
		if (errors.length === 1) throw errors[0];
		if (errors.length > 1) throw new AggregateError(errors, 'Soundscaper workflow cleanup failed.', { cause: errors[0] });
	}
}
