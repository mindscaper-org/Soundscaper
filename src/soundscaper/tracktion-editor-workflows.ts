/* SPDX-License-Identifier: AGPL-3.0-only */

import type { createAudioEditorController } from '../common/editor/app.js';
import type { createSoundscaperPersistentDeliveryControllerComposition } from '../common/editor/controller/export/soundscaper-persistent-delivery-controller-composition.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import type { TracktionMidiInstrumentActions, TracktionMidiInstrumentBridge } from '../common/editor/tracktion-midi-instrument-contract.ts';
import type { createDesktopMacroFileBatchBinding, DesktopMacroFileBatchAction } from './desktop-macro-file-batch.ts';
import { createSoundscaperAudioFreezeActions } from './editor-audio-track-freeze-actions.ts';
import type { SoundscaperAudioTrackFreezePlaybackService } from './editor-audio-track-freeze-playback.ts';
import { createSoundscaperAutomationControllerBinding } from './editor-automation-controller.ts';
import type { TracktionEffectAuthoringBridge } from './tracktion-effect-contract.ts';
import type { TracktionEffectStateLibrary } from './tracktion-effect-authoring.ts';
import { createTracktionMidiInstrumentController } from './tracktion-midi-instrument-controller.ts';
import type { createTracktionSavedEffectAdmission } from './tracktion-saved-effect-admission.ts';

type Controller = ReturnType<typeof createAudioEditorController>;
type Delivery = NonNullable<ReturnType<typeof createSoundscaperPersistentDeliveryControllerComposition>>;
type ExportActions = Controller['actions']['export'];
type TracktionEditorController = Omit<Controller, 'actions'> & Readonly<{
	tracktionMidiInstruments?: TracktionMidiInstrumentActions;
	actions: Omit<Controller['actions'], 'export'> & Readonly<{
		export: Omit<ExportActions, 'queue'> & Readonly<{ queue: ExportActions['queue'] | Delivery['queue'] }>;
	}>;
}>;

export function withTracktionEditorWorkflows(controller: Controller,
	store: AudioEditorProjectStore, playback: SoundscaperAudioTrackFreezePlaybackService, nativeEffects?: Readonly<{
		bridge: TracktionEffectAuthoringBridge;
		library: TracktionEffectStateLibrary;
		admission: ReturnType<typeof createTracktionSavedEffectAdmission>;
	}>, batch?: NonNullable<ReturnType<typeof createDesktopMacroFileBatchBinding>>,
	delivery?: Delivery, instruments?: TracktionMidiInstrumentBridge): TracktionEditorController {
	const binding = createSoundscaperAudioFreezeActions({ store, playback }, controller, {
		async renderProductAudio(...args) {
			const { createTracktionFreezeRenderer } = await import('./tracktion-freeze-render.ts');
			return await createTracktionFreezeRenderer(store)(...args);
		},
	});
	const automation = createSoundscaperAutomationControllerBinding(controller);
	const midi = (typeof __SCAPE_DESKTOP_RENDERER__ === 'undefined' || __SCAPE_DESKTOP_RENDERER__) && instruments
		? createTracktionMidiInstrumentController(controller, instruments) : undefined;
	const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(controller);
	let closing = false;
	const applyToFiles: DesktopMacroFileBatchAction = request => {
		if (!batch || closing) return Promise.reject(new Error('The macro batch editor has closed.'));
		return batch.applyToFiles(request);
	};
	descriptors.actions = { ...descriptors.actions, value: Object.freeze({ ...controller.actions,
		...(batch && { macros: Object.freeze({ ...controller.actions.macros, applyToFiles }) }),
		...(delivery && { export: Object.freeze({ ...controller.actions.export, queue: delivery.queue }) }),
		audioFreeze: binding.actions, audioAutomation: automation.actions }) };
	let disposal: Promise<void> | undefined;
	let closeEffectManager: (() => void) | undefined;
	let effectManagerOpening = false;
	descriptors.beginDisposal = { ...descriptors.beginDisposal, value: beginDisposal };
	descriptors.dispose = { ...descriptors.dispose, value: () => disposal ??= dispose() };
	return Object.freeze(Object.create(Object.getPrototypeOf(controller), {
		...descriptors,
		...(nativeEffects && { openTracktionEffectManager: { value: openEffectManager } }),
		...(midi && { tracktionMidiInstruments: { value: midi.actions } }),
	})) as TracktionEditorController;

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
		const outcomes = await Promise.allSettled([binding.dispose(), Promise.resolve().then(automation.dispose), delivery?.dispose(), midi?.dispose()]);
		if (outcomes[0].status === 'rejected') controller.blockStoreClose();
		playback.dispose();
		outcomes.push(...await Promise.allSettled([controller.dispose()]));
		const errors = outcomes.flatMap(outcome => outcome.status === 'rejected' ? [outcome.reason] : []);
		if (errors.length === 1) throw errors[0];
		if (errors.length > 1) throw new AggregateError(errors, 'Soundscaper workflow cleanup failed.', { cause: errors[0] });
	}
}
