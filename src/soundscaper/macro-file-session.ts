/* SPDX-License-Identifier: AGPL-3.0-only */
import { raceAbortablePromise } from '../common/foundation/abort-race.ts';
import { aggregateScapeErrors } from '../common/scape/abort.ts';
import { createSoundscaperEditorCore } from './editor-core.ts';
import type { ControllerOptions } from '../common/editor/controller/composition/controller-options.ts';
import type { MacroFileBatchSession } from '../common/editor/controller/effects/macro-file-batch-service.ts';
import { createSoundscaperProjectRuntimeSelection } from './editor-project-runtime-selection.ts';
import { createSoundscaperEphemeralProjectStore } from './editor-project-store.ts';
import type { MacroBatchInput, MacroBatchTarget } from './desktop-macro-file-batch.ts';
import { audacity41ExportIsStereo, audacity41ExportSettings } from '../common/editor/audacity-41-export-step.ts';

const TEMPORARY_SESSION_CLOSE_FAILURE = 'The temporary macro session could not close.';

interface Options extends Pick<ControllerOptions, 'locale' | 'copy' | 'confirmFileSizeWarning' | 'confirmMonoConversion'> {
	readonly getAudiocomOrigin?: () => string | undefined;
	readonly createController?: typeof createSoundscaperEditorCore;
	readonly fileService: NonNullable<ControllerOptions['fileService']>;
	readonly savedMacros: readonly Readonly<{ id: string; name: string; effects: readonly Readonly<Record<string, unknown>>[] }>[];
	readonly signal: AbortSignal;
}

/** A file batch never activates, edits or saves into the visible editor's project library. */
export async function createSoundscaperMacroFileSession(input: MacroBatchInput, options: Options): Promise<MacroFileBatchSession<MacroBatchTarget>> {
	const runtime = createSoundscaperProjectRuntimeSelection();
	const store = createSoundscaperEphemeralProjectStore();
	const createController = options.createController ?? createSoundscaperEditorCore;
	let controller: ReturnType<typeof createController>;
	try {
		controller = createController({ ...options,
			store, projectRuntime: runtime, sessionController: runtime.createSessionController(),
			sourceBufferCacheMaxBytes: 64 * 1024 * 1024, mixRenderMemoryLimitBytes: 128 * 1024 * 1024,
		});
	} catch (error) {
		try { await store.close(); }
		catch (cleanup) {
			throw new AggregateError([error, cleanup], 'The macro session could not be created and its store could not close.', { cause: cleanup });
		}
		throw error;
	}
	const cancel = (): void => {
		controller.actions.macros.cancel();
		void Promise.resolve(controller.actions.export.cancel()).catch(() => undefined);
	};
	options.signal.addEventListener('abort', cancel, { once: true });
	const retire = async (): Promise<readonly unknown[]> => {
		options.signal.removeEventListener('abort', cancel);
		const failures: unknown[] = [];
		try { await controller.dispose(); } catch (error) { failures.push(error); }
		if (store.getStatus().state !== 'closed') {
			// A controller with live source readers must keep its store open.
			if (!controller.canCloseStore()) return failures.length ? failures : [new Error(TEMPORARY_SESSION_CLOSE_FAILURE)];
			try { await store.close(); } catch (error) { failures.push(error); }
		}
		return failures;
	};
	const dispose = async (): Promise<void> => {
		const failures = await retire();
		if (failures.length) {
			throw aggregateScapeErrors(failures[0], failures.slice(1), TEMPORARY_SESSION_CLOSE_FAILURE);
		}
	};
	try {
		await raceAbortablePromise(controller.ready, options.signal);
		options.signal.throwIfAborted();
		// The batch owns input reads; temporary projects receive no original-file write grant.
		await options.fileService.withReadDescriptors([{ ...input, originalFile: undefined }], { signal: options.signal, retainReads: true }, async (files: readonly File[]) => {
			await controller.actions.project.importFiles(files, { signal: options.signal });
		});
		options.signal.throwIfAborted();
		const project = controller.project;
		const track = project?.tracks.find(candidate => candidate.type === 'audio' && candidate.clipIds?.length);
		if (!project || !track || !project.clips.length) throw new Error('The input audio file could not be imported.');
		controller.actions.timeline.selectTrack(track.id);
		controller.actions.timeline.setSelection(0, Math.max(...project.clips.map(clip => Number(clip.timelineStartFrame) + Number(clip.durationFrames))),
			{ trackIds: [track.id], clipIds: [], frequencyRange: null });
		for (const macro of options.savedMacros) controller.actions.macros.library.save(macro);
		return {
			async run(macro, resolveAudioInput, signal, exportNativeStep) {
				signal.throwIfAborted();
				if (macro.kind === 'script') return controller.actions.macros.runScript({ name: macro.name, source: macro.source, resolveAudioInput });
				const result = await controller.actions.macros.run({ name: macro.name, effects: macro.effects, exportNativeStep });
				if (result === null) throw new Error('The macro could not run on this file.');
				return result;
			},
			async export(destination, format, signal, nativeStep) {
				signal.throwIfAborted();
				const target = await options.fileService.prepareBatchSaveTarget(destination.batchId, destination.index);
				if (!target) throw new Error('The batch output destination is unavailable.');
				try {
					signal.throwIfAborted();
					const renderedProject = controller.project;
					const settings = nativeStep && renderedProject ? audacity41ExportSettings(nativeStep, {
						title: renderedProject.title, stereo: audacity41ExportIsStereo(renderedProject), sampleRate: renderedProject.sampleRate,
					}) : { format, bitDepth: 24 };
					const result: unknown = await controller.actions.export.start({ ...settings, mode: 'mix', range: 'project',
						includeTail: false, saveToFile: true, saveTarget: target });
					if (!result || typeof result !== 'object' || Reflect.get(result, 'cancelled')) {
						signal.throwIfAborted();
						throw new Error(controller.getSnapshot().status.message || 'The processed file could not be exported.');
					}
					return result;
				} finally {
					try { await options.fileService.releaseSaveTarget(target); }
					catch { /* The batch grant retires unused targets. Preserve the export receipt or failure. */ }
				}
			},
			dispose,
		};
	} catch (error) {
		throw aggregateScapeErrors(error, await retire(), 'Opening the macro input and closing its temporary session failed.');
	}
}
