/* SPDX-License-Identifier: AGPL-3.0-only */
import { raceAbortableRead } from '../../../../foundation/abort-race.ts';
import { isRexImportFile } from '../../../import-file-extensions.ts';
import { isDesktopMainAudioCodecRuntime } from '../../../desktop-main-audio-codec-runtime-marker.ts';
import { publishedCopyFor } from '../../shared/presentation-localization.ts'; import { inspectWavContainerSignature, inspectWavForImport } from './wav-import-routing.ts'; import { createLocalizedError, setLocalizedStatus } from '../../../../i18n/presentation-message.ts'; import { publishImportCompletionStatus, publishImportFailureStatus, type LocalizedImportFailure, type LocalizedImportNotice } from './import-status-localization.ts';
import { loadImportAdmissionExecution } from './import-admission-loader.ts'; import { attachExternalMedia } from '../../../desktop-external-media.ts'; import { createDesktopOriginalImportRecorder } from '../../../desktop-overwrite-original.ts';
import { claimImportBusyState } from '../../shared/import-busy-state.ts';
import { admitAudioImportChannelCount } from './audio-import-channel-admission.ts';
import { nativeSurroundOpusAdmission, assertNativeSurroundOpusGeometry } from './native-surround-opus-admission.ts';
import { nativeContainerAudioAdmission, assertNativeContainerAudioGeometry, normalizeNativeContainerAudio, isNativeContainerAudioView } from './native-container-audio-admission.ts';
import { importFilePlacement } from './import-file-placement.ts';
import { resolveMediaImportVideoRoute } from './media-import-video-route.ts';
import {
	createImportedAdmPassthroughMetadata,
	prepareImportedWavMetadata,
} from './wav-import-metadata.ts';
import {
	freezeProjectImportOptions,
	linkedOriginalLocatorReferenceFromImportOptions,
	linkedVideoLocatorReferenceFromImportOptions,
	normalizeProjectImportOptions,
	normalizeProjectImportTimelineStartFrame,
	type LinkedOriginalImportLocatorReference,
} from './project-import-options.ts';
import { createImportResultWithWarnings } from './import-result-warnings.ts';
import { inspectDecodedAudioSampleRate } from '../../../audio-file-metadata.js';
import { streamAiffBlobPcm } from '../../../aiff-pcm-chunk-reader.ts';
import { discardFailedStandalonePcm, prepareStandalonePcm } from './standalone-pcm-import.ts';
import { createIncrementalPcmImporter } from './incremental-wav-import-service.ts';
import { persistDecodedAudioImport } from './decoded-audio-import-persistence.ts';
import { createLegacyAudacityProjectImport } from './legacy-audacity-project-import.ts';
import { createLinkedAudioImportAdmission } from './linked-media/linked-audio-import-admission.ts';
import { createLinkedPcmImporter } from './linked-media/linked-wav-import-service.ts';
import { persistDecodedLegacyAupProject } from './legacy-aup-project-persistence.ts';
import { assertSingleLegacyAupProject } from './legacy-aup-batch-admission.ts';
import { legacyAupImportPlacement } from './legacy-aup-import-placement.ts';
import { createAddTimelineAnnotationCommand } from '../../../commands/factories.ts';
import {
	createOmittedRiffAnnotationImportReport,
	createRiffAnnotationImport,
} from '../../../timeline-annotation-riff-interchange.ts';
import { scaleSampleFrame } from '../../../timeline-time.ts';
import { createImportFileLimitFailures } from './import-file-limit-failures.ts';
import { setImportFileProgress } from './import-file-progress.ts';
import type { AudioEditorCommand } from '../../../commands/protocol.ts';
import type { ProjectImportRuntime } from './project-import-runtime.ts';
export type { ProjectImportRuntime } from './project-import-runtime.ts';

// Internal payloads are narrowed independently from the dependency contract.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RuntimeValue = any;

export function createProjectImportServiceRuntime(runtime: ProjectImportRuntime) {
	const {
		SOURCE_CHUNK_FRAMES, activateStoredSource,
		bufferFromChannels, cacheSourceBuffer, canonicalizeBuffer, commit,
		convertLegacyAupToProject, copy, createAddClipCommand, createAddSourceCommand,
		createAddTrackCommand, createStableId, decodeLegacyAupProject, assertProject, captureProject,
		editingBlocked, engine, ffmpeg, findTrack,
		formatLegacyAupWarning, generateWaveformPeaks, handleError, importVideoFile,
		inspectEncodedAudioSampleRate, inspectWavBlobPcm, isAudioEditorVideoFile,
		isAudioEditorEngineSupported, isLegacyAupFile, isLegacyBlockFile, isWavFile,
		peakCacheKey, preflightStorage, getProject, projectSampleRate,
		publishDocumentSnapshot, retireSourceChunkProvider, setStatus, sourceBuffers,
		sourcePcmBytes, sourcePeaks, state, store,
		streamWavBlobPcm, stripExtension, switchProject, warnEnvelope,
		taskProgress,
	} = runtime;
	const importResultWithWarnings = createImportResultWithWarnings(copy);
	const importIncrementalPcm = createIncrementalPcmImporter({
		scheduleAudioDerivatives: runtime.scheduleAudioDerivatives,
		SOURCE_CHUNK_FRAMES, activateStoredSource, commit, copy, createStableId,
		getProject: requireProject, importResultWithWarnings, preflightStorage,
		prepareImportedMediaCommand, projectSampleRate,
		retireSourceChunkProvider, sourceBuffers, sourcePcmBytes, sourcePeaks, store,
		streamAiffBlobPcm, streamWavBlobPcm, stripExtension, warnEnvelope,
	});
	const importLinkedPcm = createLinkedPcmImporter({
		SOURCE_CHUNK_FRAMES, activateStoredSource, assertProject, captureProject,
		commit, copy, createStableId, getProject: requireProject, importResultWithWarnings,
		peakCacheKey, prepareImportedMediaCommand, projectSampleRate, sourceBuffers,
		retireSourceChunkProvider, sourcePeaks, store, stripExtension, warnEnvelope,
	});
	const importLegacyAudacityProject = createLegacyAudacityProjectImport({
		assertProject, captureProject, convertLegacyAupToProject, copy, createStableId,
		decodeLegacyAupProject, formatLegacyAupWarning, generateWaveformPeaks, getProject,
		peakCacheKey, persistDecodedLegacyAupProject, preflightStorage,
		setStatus, sourceChunkFrames: SOURCE_CHUNK_FRAMES, store, stripExtension, switchProject,
	});
	const importLinkedAudio = createLinkedAudioImportAdmission({
		importLinkedPcm, inspectWavBlobPcm, isWavFile, prepareWavImportMetadata,
		releaseLinkedOriginalLocator, validateImportTimelineTrack,
	});
	async function importFiles(fileList: RuntimeValue, requestedOptions: RuntimeValue = {},
		initialStatusHandled = false, assertRequestedProjectCurrent?: () => void) {
		assertRequestedProjectCurrent?.();
		const files = [...(fileList || [])];
		if (!initialStatusHandled && files.length && !editingBlocked()) {
			setLocalizedStatus(setStatus, copy, 'importing');
		}
		const { createImportTaskCancellation } = await loadImportAdmissionExecution();
		const cancellation = createImportTaskCancellation(await normalizedImportOptionsForUse(requestedOptions)); assertRequestedProjectCurrent?.();
		let importOptions = cancellation.options; const importSampleRate = projectSampleRate();
		const linkedOriginalLocator = linkedOriginalLocatorReferenceFromImportOptions(importOptions);
		if (!files.length || editingBlocked()) {
			if (linkedOriginalLocator) await releaseLinkedOriginalLocator(linkedOriginalLocator);
			return;
		}
		if (linkedOriginalLocator && (files.length !== 1
			|| (linkedOriginalLocator.kind === 'video' && !isAudioEditorVideoFile(files[0]))
			|| (linkedOriginalLocator.kind === 'audio' && isAudioEditorVideoFile(files[0])))) {
			try { await rejectLinkedOriginalLocator(linkedOriginalLocator); }
			catch (error) { handleError(error); }
			return;
		}
		assertSingleLegacyAupProject(files, isLegacyAupFile, copy);
		const legacyProject = files.find(isLegacyAupFile);
		const progressKey = legacyProject ? 'aupImporting' : 'importing';
		const progressTask = taskProgress?.begin?.('import', copy[progressKey], 0, { key: progressKey }) ?? null;
		progressTask?.setCancellation?.(cancellation.abort);
		const importing = claimImportBusyState(state);
		publishDocumentSnapshot();
		setLocalizedStatus(setStatus, copy, "importing");
		let failures = 0; let successes = 0; const failureDetails: LocalizedImportFailure[] = [];
		const webFileLimitFailures = createImportFileLimitFailures(cancellation.signal);
		const notices: LocalizedImportNotice[] = []; let importQueue = files;
		let legacyEnd = 0;
		if (legacyProject) {
			// Companion discovery happens during project import, before the loose-file queue is known.
			legacyEnd = importOptions.legacyCompanionsOnly ? 1 : 1 / files.filter(file => !isLegacyBlockFile(file)).length;
			progressTask?.setPhase(copy.aupImporting, { start: 0, end: legacyEnd, value: 0 }, { key: 'aupImporting' });
			let consumedLegacyFiles: Set<unknown> | null = null;
			try {
				assertRequestedProjectCurrent?.();
				const result = await importLegacyAudacityProject(
					legacyProject,
					files.filter((file: RuntimeValue) => file !== legacyProject && !isLegacyAupFile(file)),
					{ signal: cancellation.signal, assertCurrent: assertRequestedProjectCurrent, reportProgress: progressTask?.update },
				);
				if (getProject()?.id !== result.project?.id) throw new Error('The project changed during audio import.');
				importOptions = legacyAupImportPlacement(importOptions, importSampleRate, projectSampleRate());
				const importedProjectToken = captureProject();
				assertRequestedProjectCurrent = () => {
					assertProject(importedProjectToken);
					if (getProject()?.id !== result.project.id) throw new Error('The project changed during audio import.');
				};
				if (result?.notice) notices.push({ text: result.notice, localization: result.noticeLocalization });
				if (result.consumedDataFiles) consumedLegacyFiles = new Set(result.consumedDataFiles);
				successes += 1;
			} catch (error) {
				failures += 1; if (failureDetails.length < 3) failureDetails.push({ fileName: String(legacyProject.name), error });
				handleError(error); webFileLimitFailures.collect(error);
			}
			importQueue = importOptions.legacyCompanionsOnly ? [] : files.filter((file: RuntimeValue) => file !== legacyProject && !isLegacyAupFile(file)
				&& !(consumedLegacyFiles ? consumedLegacyFiles.has(file) : isLegacyBlockFile(file)));
			if (!importQueue.length) progressTask?.setPhase(copy.aupImporting, { value: 1 }, { key: 'aupImporting' });
		}
		let audioFileIndex = importOptions.fileIndexOffset ?? 0;
		for (const [index, file] of importQueue.entries()) {
			if (cancellation.signal.aborted) break;
			setImportFileProgress(progressTask, copy.importing, index, importQueue.length, legacyEnd);
			try {
				const result = await importFile(file, importFilePlacement(requireProject(), importOptions, audioFileIndex),
					assertRequestedProjectCurrent, progressTask?.update);
				if (result?.notice) notices.push({ text: result.notice, localization: result.noticeLocalization });
				successes += 1;
				audioFileIndex += 1;
			} catch (error) {
				if (cancellation.signal.aborted && !(error instanceof AggregateError)) break;
				failures += 1; if (failureDetails.length < 3) failureDetails.push({ fileName: String(file.name), error });
				handleError(error); webFileLimitFailures.collect(error);
			}
			progressTask?.update(1);
		}
		try {
			if (!importing.isCurrent()) return;
			if (cancellation.signal.aborted && !failures) setStatus('');
			else if (!failures) publishImportCompletionStatus(setStatus, copy, notices);
			else publishImportFailureStatus(setStatus, copy, successes, failures, failureDetails);
		} finally {
			if (importing.finish()) publishDocumentSnapshot();
			progressTask?.finish?.();
		}
		webFileLimitFailures.throwIfAny();
		if (cancellation.signal.aborted) return Object.freeze({ cancelled: true as const });
		if (importOptions.fileIndexOffset !== undefined) return Object.freeze({ importedFileCount: successes });
	}

	function normalizeImportOptions(value: RuntimeValue = {}) {
		return normalizeProjectImportOptions(value, copy.timelineFramesFinite);
	}

	async function normalizedImportOptionsForUse(value: RuntimeValue) {
		const { normalizeProjectImportOptionsForUse } = await import('./project-import-options-for-use.ts');
		return normalizeProjectImportOptionsForUse(
			value,
			copy.timelineFramesFinite,
			releaseLinkedOriginalLocator,
		);
	}
	async function releaseLinkedOriginalLocator(reference: LinkedOriginalImportLocatorReference) {
		const { kind, locatorId, locatorRevision } = reference;
		const locator = Object.freeze({ locatorId, locatorRevision });
		if (kind === 'video') return releaseLinkedVideoLocator(locator);
		const released = await store.releaseLinkedOriginalLocator({ ...reference, kind: 'audio' });
		if (released === false) throw new Error('The unused linked-audio locator was not released.');
	}
	async function releaseLinkedVideoLocator(reference: RuntimeValue) {
		const released = await store.releaseLinkedVideoOriginalLocator(reference);
		if (released === false) throw new Error('The unused linked-video locator was not released.');
	}

	async function rejectLinkedVideoLocator(locatorId: RuntimeValue): Promise<never> {
		const reference = linkedVideoLocatorReferenceFromImportOptions({
			linkedVideoLocatorId: locatorId?.locatorId,
			linkedVideoLocatorRevision: locatorId?.locatorRevision,
		});
		if (!reference) throw new TypeError('A valid linked video locator is required.');
		return rejectLinkedOriginalLocator({ kind: 'video', ...reference });
	}

	async function rejectLinkedOriginalLocator(
		reference: LinkedOriginalImportLocatorReference,
	): Promise<never> {
		const refusal = new TypeError(
			`A linked ${reference.kind} locator can only be used for a ${reference.kind} import.`,
		);
		try {
			await releaseLinkedOriginalLocator(reference);
		} catch (cleanupError) {
			throw new AggregateError([refusal, cleanupError], 'Linked-original import refusal cleanup failed.', {
				cause: cleanupError,
			});
		}
		throw refusal;
	}

	function freezeImportOptions(value: RuntimeValue, timelineStartExplicit: boolean) {
		return freezeProjectImportOptions(value, timelineStartExplicit);
	}

	function normalizeImportTimelineStartFrame(value: RuntimeValue) {
		return normalizeProjectImportTimelineStartFrame(value, copy.timelineFramesFinite);
	}

	function prepareImportedMediaCommand(
		source: RuntimeValue,
		clip: RuntimeValue,
		trackName: RuntimeValue,
		importOptions: RuntimeValue,
		projectBext: RuntimeValue = null,
		wavMarkers: readonly RuntimeValue[] = [],
		sourceSampleRate: number = projectSampleRate(),
		projectIxml: RuntimeValue = null,
		projectCart: RuntimeValue = null,
		projectAdmCandidate: RuntimeValue = null,
		wavDescriptor: RuntimeValue = null,
	) {
		const attributedSource = attachExternalMedia(importOptions.sourceProvenance ? { ...source, provenance: importOptions.sourceProvenance } : source, importOptions.externalMedia, 'audio');
		const projectAdm = createImportedAdmPassthroughMetadata({
			candidate: projectAdmCandidate, source: attributedSource, descriptor: wavDescriptor, project: getProject(),
		});
		const markerImport = wavMarkers.length
			? importOptions.destination === 'project-bin'
				? { annotations: [], report: createOmittedRiffAnnotationImportReport(wavMarkers, 'project-bin') }
				: createRiffAnnotationImport(requireProject(), wavMarkers, {
					sourceSampleRate,
					timelineStartFrame: importOptions.timelineStartFrame,
					idFactory: createStableId,
				})
			: null;
		const commands: AudioEditorCommand[] = [];
		if (projectBext || projectIxml || projectCart || projectAdm) commands.push({ type: 'metadata/update', changes: {
			...(projectBext ? { bext: projectBext } : {}),
			...(projectIxml ? { ixml: projectIxml } : {}),
			...(projectCart ? { cart: projectCart } : {}),
			...(projectAdm ? { adm: projectAdm } : {}),
		} });
		commands.push(createAddSourceCommand(attributedSource));
		if (importOptions.destination === 'project-bin') {
			commands.push({ type: 'project-bin/add', clip: { ...clip, kind: 'audio' } });
			return {
				command: { type: 'batch' as const, commands },
				selection: {},
				result: Object.freeze({
					destination: 'project-bin',
					sourceId: source.id,
					clipId: clip.id,
					trackId: null,
					...(markerImport ? { timelineAnnotationInterchangeReport: markerImport.report } : {}),
				}),
			};
		}

		let track = null;
		if (importOptions.trackId) {
			track = findTrack(getProject(), importOptions.trackId);
			if (!track || track.type !== 'audio') throw createLocalizedError(Error, copy, 'audioTrackNotFound');
		}
		const trackId = track?.id || createStableId('track');
		if (!track) {
			commands.push({
				...createAddTrackCommand({
					type: 'audio',
					id: trackId,
					name: trackName,
				}, projectSampleRate()),
				...(Number.isSafeInteger(importOptions.trackIndex) ? { index: importOptions.trackIndex } : {}),
				...(importOptions.trackPlacement ?? {}),
			});
		}
		commands.push(createAddClipCommand(trackId, {
			...clip,
			timelineStartFrame: importOptions.timelineStartFrame,
		}));
		if (markerImport) commands.push(...markerImport.annotations.map(createAddTimelineAnnotationCommand));
		return {
			command: { type: 'batch' as const, commands },
			selection: { selectTrackId: trackId, selectClipId: clip.id },
			result: Object.freeze({
				destination: 'timeline',
				sourceId: source.id,
				clipId: clip.id,
				trackId,
				...(markerImport ? { timelineAnnotationInterchangeReport: markerImport.report } : {}),
			}),
		};
	}
	function validateImportTimelineTrack(importOptions: RuntimeValue) {
		if (importOptions.destination !== 'timeline' || !importOptions.trackId) return null;
		const track = findTrack(getProject(), importOptions.trackId);
		if (!track || track.type !== 'audio') throw createLocalizedError(Error, copy, 'audioTrackNotFound');
		return track;
	}
	async function importMediaFile(file: RuntimeValue, importOptions: RuntimeValue = normalizeImportOptions(),
		assertRequestedProjectCurrent?: () => void, reportProgress?: (value: number) => void) {
		assertRequestedProjectCurrent?.(); const normalizedImportOptions = await normalizedImportOptionsForUse(importOptions); assertRequestedProjectCurrent?.();
		const linkedOriginalLocator = linkedOriginalLocatorReferenceFromImportOptions(normalizedImportOptions);
		const legacyFile = isLegacyAupFile(file);
		if (linkedOriginalLocator && legacyFile) {
			return rejectLinkedOriginalLocator(linkedOriginalLocator);
		}
		if (legacyFile) {
			return importLegacyAudacityProject(file);
		}
		const videoFile = await resolveMediaImportVideoRoute(file, isAudioEditorVideoFile(file), normalizedImportOptions.signal, assertRequestedProjectCurrent);
		if (linkedOriginalLocator?.kind === 'video' && !videoFile) {
			return rejectLinkedVideoLocator(linkedVideoLocatorReferenceFromImportOptions(normalizedImportOptions));
		}
		if (linkedOriginalLocator?.kind === 'audio' && videoFile) {
			return rejectLinkedOriginalLocator(linkedOriginalLocator);
		}
		await raceAbortableRead(() => runtime.captureExternalMediaFile?.(file), normalizedImportOptions.signal);
		const { prepareAttributedImportOptions } = await import('./imported-source-provenance.ts');
		const attributedImportOptions = await prepareAttributedImportOptions(file, normalizedImportOptions, () => createStableId('attribution')); assertRequestedProjectCurrent?.();
		if (videoFile) return importVideoFile(file, attributedImportOptions);
		if (linkedOriginalLocator?.kind === 'audio') {
			return importLinkedAudio(file, attributedImportOptions, linkedOriginalLocator);
		}
		const startingProjectId = getProject()?.id ?? null;
		const hasProjectToken = typeof captureProject === 'function' && typeof assertProject === 'function';
		const startingProjectToken = hasProjectToken ? captureProject() : null;
		const assertImportProjectCurrent = () => {
			attributedImportOptions.signal?.throwIfAborted(); assertRequestedProjectCurrent?.();
			try { if (startingProjectToken) assertProject?.(startingProjectToken); }
			catch (error) { throw new Error('The project changed during audio import.', { cause: error }); }
			if ((getProject()?.id ?? null) !== startingProjectId) throw new Error('The project changed during audio import.');
		};
		const importOwnership = { assertCurrent: assertImportProjectCurrent, projectToken: startingProjectToken ?? undefined, reportProgress };
		assertImportProjectCurrent(); validateImportTimelineTrack(attributedImportOptions);
		const wavSignature = await inspectWavContainerSignature(file, attributedImportOptions.signal);
		assertImportProjectCurrent();
		const wavDescriptor: RuntimeValue = await inspectWavForImport(
			file, isWavFile, inspectWavBlobPcm, wavSignature, attributedImportOptions.signal,
		);
		assertImportProjectCurrent();
		if (wavDescriptor) admitAudioImportChannelCount(wavDescriptor.channelCount);
		const wavMetadata = prepareWavImportMetadata(wavDescriptor, attributedImportOptions);
		if (!wavSignature && isRexImportFile(file)) {
			const { prepareRexAudioImport } = await import('../../../rex/rex-import.ts');
			const rex = await prepareRexAudioImport(file, attributedImportOptions.signal);
			try {
				return await importIncrementalPcm(file, rex.descriptor, attributedImportOptions, wavMetadata,
					{ requireChunkStream: true }, importOwnership);
			} finally { rex.dispose(); }
		}
		const requireChunkStream = Boolean(wavDescriptor
			&& isAudioEditorEngineSupported?.() === false);
		if (wavSignature === 'BW64') {
			if (!wavDescriptor) throw new Error('The BW64 WAV file could not be inspected incrementally.');
			return importIncrementalPcm(file, wavDescriptor, wavMetadata.importOptions, wavMetadata,
				{ requireChunkStream }, importOwnership);
		}
		const { descriptor, decoder } = await prepareStandalonePcm(file, ffmpeg, wavDescriptor, attributedImportOptions.signal);
		if (descriptor) {
			try {
				const metadata = descriptor === wavDescriptor ? wavMetadata : prepareWavImportMetadata(descriptor, attributedImportOptions);
				return await importIncrementalPcm(file, descriptor, metadata.importOptions, metadata, {
					requireChunkStream: Boolean(descriptor !== wavDescriptor || requireChunkStream || isDesktopMainAudioCodecRuntime(ffmpeg)),
				}, importOwnership, decoder ?? undefined);
			} catch (error) { return await discardFailedStandalonePcm(decoder, error, attributedImportOptions.signal); }
		}
		if (wavSignature === 'RF64') throw new Error('The RF64 WAV file could not be inspected incrementally.');
		const { inspectStreamedAudioImportFile, inspectLegacyAudioImportFormat, scanEncodedAudioMarkers, decodeStandaloneAudioForImport } = await loadImportAdmissionExecution();
		const desktop = isDesktopMainAudioCodecRuntime(ffmpeg);
		const legacyDesktopImport = desktop
			&& !('openWmaImport' in ffmpeg && typeof ffmpeg.openWmaImport === 'function');
		const legacyAudio = await inspectLegacyAudioImportFormat(file, { desktop, signal: attributedImportOptions.signal });
		assertImportProjectCurrent();
		const streamedAudio = legacyAudio !== null || await inspectStreamedAudioImportFile(file, attributedImportOptions.signal, legacyDesktopImport); assertImportProjectCurrent();
		const nativeAdmission = streamedAudio && legacyAudio === null ? await nativeSurroundOpusAdmission(file, { signal: attributedImportOptions.signal, codecRuntime: ffmpeg }) : null; assertImportProjectCurrent();
		const nativeContainer = streamedAudio && (legacyAudio === null || legacyAudio === 'aac' || legacyAudio === 'mpeg-audio') ? await nativeContainerAudioAdmission(file, { signal: attributedImportOptions.signal, codecRuntime: ffmpeg, nativeSampleRate: async () => Number((await engine.getAudioContext({ resume: false })).sampleRate) }) : null; assertImportProjectCurrent();
		const importStreamed = async () => {
			const { importStreamedAudioFile, STANDALONE_AUDIO_IMPORT_FALLBACK } = await import('./streamed-audio-import-service.ts');
			const rescueMarkers = wavSignature === 'RIFX' || legacyAudio === 'atrac-wav' || legacyAudio === 'voice-wav';
			const imported = await importStreamedAudioFile(file, { ...attributedImportOptions, legacyAudio, confirmFileSizeWarning: runtime.confirmFileSizeWarning, rescueMarkers }, ffmpeg, wavMetadata,
				importIncrementalPcm, assertImportProjectCurrent, importOwnership.projectToken, reportProgress);
			return imported === STANDALONE_AUDIO_IMPORT_FALLBACK ? null : { streamed: imported };
		};
		if (wavSignature === 'RIFX' || streamedAudio && !nativeAdmission && !nativeContainer) {
			const result = await importStreamed();
			if (result) return result.streamed;
		}
		await preflightStorage(Math.max(file.size * 8, 8 * 1024 * 1024), 'import');
		assertImportProjectCurrent();
		// A container the maintained PCM reader refused (a non-PCM WAV, say) still
		// carries its cue chunk; scan it out before the codec decode discards
		// everything but samples.
		const rescuedMarkerScan = wavDescriptor ? null : await scanEncodedAudioMarkers(file, attributedImportOptions.signal);
		assertImportProjectCurrent();
		const result = await decodeStandaloneAudioForImport({
			file, codecRuntime: ffmpeg, sampleRate: projectSampleRate(), signal: attributedImportOptions.signal,
			getAudioContext: () => engine.getAudioContext({ resume: false }),
			// Pinning native decoding keeps the file's own rate, like PCM streaming,
			// instead of inheriting the output device's rate.
			decodeWithWebAudio: async (encoded: ArrayBuffer, decodedSampleRate: number | null) => (
				normalizeNativeContainerAudio(await engine.decodeAudioData(encoded.slice(0), { sampleRate: decodedSampleRate, signal: attributedImportOptions.signal }), nativeContainer, encoded)
			),
			decodeWithCodec: async (input, settings) => ffmpeg.decode(input, settings),
			bufferFromChannels: (channels, sampleRate, audioContext) => (
				bufferFromChannels(channels, sampleRate, audioContext, copy)
			),
			inspectEncodedSampleRate: inspectEncodedAudioSampleRate,
			inspectDecodedSampleRate: encoded => nativeContainer?.decodeSampleRate ?? inspectDecodedAudioSampleRate(encoded),
		}).catch(async (error: unknown) => {
			if (legacyAudio !== 'mpeg-audio' || !nativeContainer) throw error;
			assertImportProjectCurrent();
			const fallback = await importStreamed();
			if (!fallback) throw error;
			return fallback;
		});
		if ('streamed' in result) return result.streamed;
		const { context, decoded, originalSampleRate } = result;
		assertImportProjectCurrent(); assertNativeSurroundOpusGeometry(decoded, nativeAdmission); assertNativeContainerAudioGeometry(decoded, nativeContainer); admitAudioImportChannelCount(decoded.numberOfChannels);
		const canonical = await canonicalizeBuffer(decoded, context, null, copy, { preserveChannels: true });
		assertImportProjectCurrent();
		await preflightStorage(canonical.length * canonical.numberOfChannels * Float32Array.BYTES_PER_ELEMENT, 'import');
		assertImportProjectCurrent();
		const sourceId = createStableId('source'), clipId = createStableId('clip');
		const trackName = stripExtension(file.name) || `${publishedCopyFor(copy).track} ${requireProject().tracks.length + 1}`;
		const sourceName = file.name;
		const mimeType = file.type || 'audio/wav';
		const contentIdentity = await persistDecodedAudioImport(runtime, sourceId,
			{ name: sourceName, mimeType }, canonical, assertImportProjectCurrent);
		let importedResult: RuntimeValue;
		try {
			assertImportProjectCurrent();
			const prepared = prepareImportedMediaCommand({
				sampleFormat: 'float32',
				chunkFrames: SOURCE_CHUNK_FRAMES,
				id: sourceId,
				storageKey: sourceId,
				name: sourceName,
				mimeType,
				frameCount: canonical.length,
				channelCount: canonical.numberOfChannels,
				sampleRate: canonical.sampleRate,
				originalSampleRate: originalSampleRate || decoded.sampleRate,
				contentSha256: contentIdentity.contentSha256,
				byteLength: contentIdentity.byteLength,
				...((wavMetadata.sourceBext || wavMetadata.sourceIxml || wavMetadata.sourceCart || wavMetadata.sourceAdm) ? { opaqueExtensions: {
					...(wavMetadata.sourceBext ? { bext: wavMetadata.sourceBext } : {}),
					...(wavMetadata.sourceIxml ? { ixml: wavMetadata.sourceIxml } : {}),
					...(wavMetadata.sourceCart ? { cart: wavMetadata.sourceCart } : {}),
					...(wavMetadata.sourceAdm ? { adm: wavMetadata.sourceAdm } : {}),
				} } : {}),
			}, {
				title: trackName,
				sourceDurationFrames: canonical.length,
				id: clipId,
				sourceId,
				timelineStartFrame: 0,
				sourceStartFrame: 0,
				durationFrames: Math.max(1, scaleSampleFrame(
					canonical.length, canonical.sampleRate, projectSampleRate(), 'point',
				)),
			}, trackName, wavMetadata.importOptions, wavMetadata.projectBext, wavDescriptor?.markers || rescuedMarkerScan?.markers || [], wavDescriptor?.sampleRate || rescuedMarkerScan?.sampleRate || canonical.sampleRate, wavMetadata.projectIxml, wavMetadata.projectCart, wavMetadata.projectAdmCandidate, wavDescriptor);
			if (!isNativeContainerAudioView(canonical)) cacheSourceBuffer(sourceId, canonical);
			commit(prepared.command, prepared.selection);
			importedResult = prepared.result;
		} catch (error) {
			sourceBuffers.delete(sourceId);
			sourcePeaks.delete(sourceId);
			const cleanupErrors: unknown[] = [];
			try { await store.deleteAnalysis?.(peakCacheKey(sourceId)); }
			catch (cleanupError) { cleanupErrors.push(cleanupError); }
			try { await store.deleteSource(sourceId); }
			catch (cleanupError) { cleanupErrors.push(cleanupError); }
			if (cleanupErrors.length) {
				throw new AggregateError(
					[error, ...cleanupErrors],
					'Decoded audio import and rollback both failed.',
					{ cause: error },
				);
			}
			throw error;
		}
		if (startingProjectToken !== null) {
			try { runtime.scheduleAudioDerivatives({
				source: { id: sourceId, contentSha256: contentIdentity.contentSha256 },
				projectToken: startingProjectToken,
				storedSource: { id: sourceId, frameCount: canonical.length, channelCount: canonical.numberOfChannels },
			}); } catch { /* The playable import is already committed. */ }
		}
		warnEnvelope();
		return importResultWithWarnings(importedResult, [...wavMetadata.warnings, ...(rescuedMarkerScan?.metadataWarnings ?? [])]);
	}
	function requireProject() {
		const project = getProject();
		if (!project) throw new Error('Audio import requires an open project.');
		return project;
	}

	function prepareWavImportMetadata(descriptor: RuntimeValue, importOptions: RuntimeValue) {
		return prepareImportedWavMetadata({ descriptor, importOptions, project: getProject(),
			projectSampleRate: projectSampleRate(), copy, freezeImportOptions });
	}
	const importFile = createDesktopOriginalImportRecorder({ state, getProject, publishDocumentSnapshot, codecRuntime: ffmpeg }, importMediaFile);
	return Object.freeze({
		importFile,
		importFiles,
		normalizeImportOptions,
		normalizeImportTimelineStartFrame,
	});
}
