/* SPDX-License-Identifier: AGPL-3.0-only */

import { OPERATION_STATUS_COPY_BY_LOCALE } from '../../../../i18n/operation-status-copy.js';
import { createLocalizedError } from '../../../../i18n/presentation-message.ts';
import { linkedVideoLocatorReferenceFromImportOptions } from './project-import-options.ts';
import { sampleFrameToVideoFrame } from '../../../timeline-time.ts'; import { attachExternalMedia } from '../../../desktop-external-media.ts';
import type {
	OwnedMediaAssetPublication,
} from '../../../storage/media-asset-write-contract.ts';
import { createFfmpegVideoTimingProbe, probeVideoTiming } from '../../../video-timing-probe.ts';
import { createContainerVideoTimingProbe, hasDeclaredLeadingVideoEdit } from '../../../video-timing-demux.ts';
import { probeImportedVideoTiming } from './video-import-timing-probe.ts';
import {
	createUnreportedVideoSourceCharacteristics,
	normalizeVideoSourceCharacteristics,
} from '../../../video-source-characteristics.ts';
import { publishVideoTimingAsset } from '../../../video-timing-storage.ts';
import { acquireVideoTimingIndex, type VideoTimingIndexLease } from '../../../video-source-time.ts';
import type { VideoTimingIndex } from '../../../video-timing-asset.ts';
import { planVideoImportTiming } from './video-import-timing.ts';
import { createImportedAudioContentIdentityWriter, rollbackImportedAudioContentIdentityWriter,
	type ImportedAudioContentIdentity } from '../imported-audio-content-identity.ts';
import { decodeImportedVideoAudio } from './video-import-audio-decode.ts';
import { digestImportedVideoFile, publishImportedVideo } from './source-import-video-publication.ts';
import type {
	ImportVideoFile, ImportVideoFrameExtractor, ImportVideoOptions, ImportVideoRuntime,
	ImportVideoProject, ImportVideoSource, PreparedVideoImport,
} from './source-import-types.d.ts';

export type { ImportVideoFile, ImportVideoFileInput, ImportVideoOptions, ImportVideoResult, ImportVideoRuntime } from './source-import-types.d.ts';

export function createImportVideoFile(runtime: ImportVideoRuntime): ImportVideoFile {
	const {
		SOURCE_CHUNK_FRAMES, audioBufferChannels,
		assertProject, bufferFromChannels, cacheSourceBuffer, canonicalizeBuffer, commit,
		copy, createAddClipCommand, createAddSourceCommand, createAddTrackCommand,
		captureProject, createAudioEditorVideoFrameExtractor, createStableId, engine, ffmpeg,
		findTrack, fitAudioBufferToFrames, helperTimingProbe,
		inspectEncodedAudioSampleRate,
		normalizeImportOptions, preflightStorage, getProject,
		projectSampleRate, revokeVideoVisual, sourceBuffers, sourcePeaks,
		store, stripExtension, warnEnvelope, writeBuffer,
	} = runtime;
	async function importVideoFile(file: Parameters<ImportVideoFile>[0], importOptions: Readonly<ImportVideoOptions> = normalizeImportOptions()) {
		const linkedVideoLocator = linkedVideoLocatorReferenceFromImportOptions(importOptions);
		const { locatorId: linkedVideoLocatorId = null, locatorRevision: linkedVideoLocatorRevision = null } = linkedVideoLocator ?? {};
		const releaseUnusedLinkedVideoLocator = async () => {
			if (linkedVideoLocator) {
				const released = await store.releaseLinkedVideoOriginalLocator(linkedVideoLocator);
				if (released === false) throw new Error('The unused linked-video locator was not released.');
			}
		};
		let extractor: ImportVideoFrameExtractor | null = null;
		let prepared: PreparedVideoImport;
		try {
			const startingProject = getProject();
			if (!startingProject) throw new Error('Video import requires an open project.');
			const startingProjectToken = captureProject();
			const startingProjectId = startingProject.id;
			const startingVideoTrackCount = startingProject.tracks
				.filter((track) => track.type === 'video').length;
			if (file instanceof Blob && await hasDeclaredLeadingVideoEdit(file, importOptions.signal)) {
				throw createLocalizedError(RangeError, copy, 'videoImportLeadingPictureEdit', undefined,
					{ fallback: OPERATION_STATUS_COPY_BY_LOCALE.en.videoImportLeadingPictureEdit });
			}
			await preflightStorage(Math.max(file.size * 2, 16 * 1024 * 1024), 'import');
			let canonicalVideoFile: Blob = file;
			const sampleRate = projectSampleRate();
			const ffmpegTimingProbe = createFfmpegVideoTimingProbe(ffmpeg);
			const decoderProbes = [helperTimingProbe, ffmpegTimingProbe]
				.filter((probe): probe is NonNullable<typeof probe> => Boolean(probe));
			let timingProbe = canonicalVideoFile instanceof Blob
				? await probeImportedVideoTiming(canonicalVideoFile, decoderProbes, importOptions.signal)
				: Object.freeze({
					decision: 'conform-cfr-at-ingest' as const,
					rate: Object.freeze({ num: 30, den: 1 }),
					reason: 'timing-probe-unavailable' as const,
					failures: Object.freeze([]),
					characteristics: createUnreportedVideoSourceCharacteristics(),
				});
			let conformedAtIngest = false;
			if (timingProbe.decision === 'conform-cfr-at-ingest'
				&& canonicalVideoFile instanceof Blob) {
				if (typeof ffmpeg?.conformVideoToCfr !== 'function') {
					throw new Error('Exact video timing could not be established and CFR conformance is unavailable.');
				}
				if (linkedVideoLocatorId) {
					throw new Error('A linked original cannot be replaced by a conformed ingest derivative.');
				}
				canonicalVideoFile = await ffmpeg.conformVideoToCfr(canonicalVideoFile, {
					rate: timingProbe.rate,
					signal: importOptions.signal,
				});
				const conformedProbe = createFfmpegVideoTimingProbe(ffmpeg);
				timingProbe = await probeVideoTiming(canonicalVideoFile, {
					probes: [conformedProbe, createContainerVideoTimingProbe()]
						.filter((probe): probe is NonNullable<typeof probe> => Boolean(probe)),
					fallbackRate: timingProbe.rate,
					signal: importOptions.signal,
				});
				if (timingProbe.decision !== 'timing-asset') {
					throw new Error('The conformed video output did not expose exact frame timing.');
				}
				conformedAtIngest = true;
			}
			extractor = await createAudioEditorVideoFrameExtractor(canonicalVideoFile, {
				signal: importOptions.signal,
				...(timingProbe.decision === 'timing-asset' ? { timing: timingProbe.timing } : {}),
			});
			const trackName = stripExtension(file.name) || `Video ${startingVideoTrackCount + 1}`;
			prepared = {
				startingProjectId, startingProjectToken,
				sampleRate, timingProbe, canonicalVideoFile, conformedAtIngest,
				metadataDurationFrames: Math.max(1, Math.round(extractor.metadata.durationSeconds * sampleRate)),
				videoSourceId: createStableId('video-source'),
				videoClipId: createStableId('video-clip'),
				binItemId: createStableId('bin-item'),
				trackName,
				sourceName: file.name || `${trackName}.mp4`,
			};
		} catch (error) {
			const cleanupErrors: unknown[] = [];
			try { await releaseUnusedLinkedVideoLocator(); } catch (cleanupError) { cleanupErrors.push(cleanupError); }
			try { extractor?.dispose(); } catch (cleanupError) { cleanupErrors.push(cleanupError); }
			if (cleanupErrors.length) {
				throw new AggregateError([error, ...cleanupErrors], 'Video import preparation and cleanup failed.', {
					cause: error,
				});
			}
			throw error;
		}
		const {
			startingProjectId, startingProjectToken, sampleRate, metadataDurationFrames, videoSourceId, videoClipId,
			binItemId, trackName, sourceName, timingProbe, canonicalVideoFile, conformedAtIngest,
		} = prepared;
		const videoMimeType = importedVideoMimeType(canonicalVideoFile.type, conformedAtIngest ? '' : sourceName);
		const requireImportProjectCurrent = (): ImportVideoProject => {
			throwIfImportAborted(importOptions.signal);
			try { assertProject(startingProjectToken); } catch (error) {
				throw new Error('The project changed during video import.', { cause: error });
			}
			const project = getProject();
			if (project?.id !== startingProjectId) {
				throw new Error('The project changed during video import.');
			}
			return project;
		};
		let audioSourceId: string | null = null;
		let audioClipId = null;
		let canonicalAudio = null;
		let audioDecodeNotice: string | null = null;
		let audioContentIdentity: ImportedAudioContentIdentity | null = null;
		let selectedAudioStreamIndex: number | undefined;
		let originalAudioSampleRate = sampleRate, decodedAudioSampleRate = sampleRate;
		const publications: { media: OwnedMediaAssetPublication | null; timing: OwnedMediaAssetPublication | null;
			timingIndex: VideoTimingIndex | null } = { media: null, timing: null, timingIndex: null };
		let audioPersisted = false;
		let derivativesScheduled = false;
		let timingLease: VideoTimingIndexLease | null = null;
		let linkedBinding: Awaited<ReturnType<typeof store.bindLinkedVideoOriginal>> | null = null;
		let pendingPublication: Promise<{ error: unknown } | null> | null = null;
		const linkedProjectId = startingProjectId;
		try {
			const activeProject = requireImportProjectCurrent();
			const sequenceId = activeProject.primarySequenceId || 'main-sequence';
			const sequence = activeProject.sequences?.find((candidate) => candidate.id === sequenceId)
				|| { id: sequenceId, rate: { num: 30, den: 1 } };
			const {
				sourceDurationFrames: durationFrames,
				sequenceStartFrame, sequenceEndFrame, timelineStartFrame, timelineDurationFrames,
			} = planVideoImportTiming({
				metadataDurationFrames, sampleRate,
				timingIndex: timingProbe.decision === 'timing-asset' ? timingProbe.timing : null,
				timelineStartFrame: importOptions.timelineStartFrame,
				sequenceRate: sequence.rate,
			});
			let sourceContentSha256 = '';
			let timingAsset: Awaited<ReturnType<typeof publishVideoTimingAsset>>['reference'] | null = null;
			// Independent durable video and playable audio preparation overlap. Observe
			// publication failures immediately and join both paths before any rollback.
			pendingPublication = (async () => {
				if (!linkedVideoLocatorId) {
					const published = await publishImportedVideo(
						store,
						videoSourceId,
						canonicalVideoFile,
						{
							name: sourceName,
							mimeType: videoMimeType,
							width: extractor.metadata.width,
							height: extractor.metadata.height,
							durationSeconds: extractor.metadata.durationSeconds,
						},
						importOptions.signal,
					);
					sourceContentSha256 = published.sha256;
					publications.media = published.publication;
				} else sourceContentSha256 = await digestImportedVideoFile(canonicalVideoFile, importOptions.signal);
				if (timingProbe.decision === 'timing-asset') {
					const published = await publishVideoTimingAsset(store, sourceContentSha256, timingProbe.timing);
					timingAsset = published.reference;
					publications.timing = published.publication;
					publications.timingIndex = published.index;
				}
			})().then(() => null, (error: unknown) => ({ error }));

			const hasAudio = timingProbe.characteristics.audioStreams?.some(() => true);
			if (hasAudio !== false) {
				try {
					const context = await engine.getAudioContext({ resume: false });
					const { decodedAudio, declaredAudioSampleRate, programmeFrameCount, selectedAudioStreamIndex: decodedStreamIndex } = await decodeImportedVideoAudio({
						file: canonicalVideoFile,
						projectSampleRate: sampleRate, nativeContextSampleRate: context.sampleRate ?? sampleRate,
						durationSeconds: timelineDurationFrames / sampleRate,
						hasAudio,
						signal: importOptions.signal,
						inspectEncodedSampleRate: inspectEncodedAudioSampleRate,
						decodeNative: (encoded, rate = sampleRate) => engine.decodeAudioData(encoded, { sampleRate: rate }),
						decodeContainerAudio: runtime.decodeContainerAudio,
						decodeFfmpeg: async (video, options) => ffmpeg.decode(video, options),
					});
					const decodedChannels = decodedAudio?.channels?.length
						? decodedAudio.channels
						: decodedAudio?.numberOfChannels
							? audioBufferChannels(decodedAudio)
							: null;
					if (decodedChannels?.length) {
						selectedAudioStreamIndex = decodedStreamIndex;
						originalAudioSampleRate = declaredAudioSampleRate || decodedAudio.sampleRate || sampleRate; decodedAudioSampleRate = decodedAudio.sampleRate;
						const decodedBuffer = await bufferFromChannels(
							decodedChannels,
							decodedAudio.sampleRate,
							context,
							copy,
						);
						const resampled = await canonicalizeBuffer(decodedBuffer, context, sampleRate, copy, { preserveChannels: true });
						canonicalAudio = fitAudioBufferToFrames(resampled, programmeFrameCount ?? timelineDurationFrames, context);
					}
				} catch {
					throwIfImportAborted(importOptions.signal);
					canonicalAudio = null;
					const template = typeof copy?.videoAudioDecodeFailed === 'string'
						? copy.videoAudioDecodeFailed
						: 'The audio from {file} could not be decoded. The video was imported without audio.';
					audioDecodeNotice = template.replace('{file}', () => sourceName);
				}
			}

			if (canonicalAudio) {
				await preflightStorage(
					canonicalAudio.length * canonicalAudio.numberOfChannels * Float32Array.BYTES_PER_ELEMENT,
					'import',
				);
				audioSourceId = createStableId('source');
				audioClipId = createStableId('clip');
				const writer = createImportedAudioContentIdentityWriter(await store.beginSourceWrite(audioSourceId, {
					name: `${trackName} Audio`,
					mimeType: 'audio/x-soundscaper-extracted',
					sampleRate: canonicalAudio.sampleRate,
					channelCount: canonicalAudio.numberOfChannels,
					chunkFrames: SOURCE_CHUNK_FRAMES,
				}), SOURCE_CHUNK_FRAMES);
				try {
					await writeBuffer(writer, canonicalAudio);
					await writer.commit({
						sampleRate: canonicalAudio.sampleRate,
						channelCount: canonicalAudio.numberOfChannels,
					});
					audioContentIdentity = writer.contentIdentity(canonicalAudio.length);
					audioPersisted = true;
				} catch (error) {
					await rollbackImportedAudioContentIdentityWriter(
						writer, () => store.deleteSource(String(audioSourceId)), error,
					);
				}
				cacheSourceBuffer(audioSourceId, canonicalAudio);
			}
			const publicationFailure = await pendingPublication;
			if (publicationFailure) throw publicationFailure.error;

			const sourceRate = timingProbe.decision === 'timing-asset' ? timingProbe.nominalRate : timingProbe.rate;
			const sourceFrameCount = timingProbe.decision === 'timing-asset'
				? timingProbe.timing.frameCount
				: Math.max(1, sampleFrameToVideoFrame(durationFrames, sourceRate, sampleRate, 'enclosingEnd'));
			// Report an extracted stream when the inventory or packet decoder identifies it.
			const reportedStreams = timingProbe.characteristics.audioStreams;
			const extractedIndex = selectedAudioStreamIndex ?? (reportedStreams?.length === 1 ? reportedStreams[0]?.index : undefined);
			const extractedStream = canonicalAudio ? reportedStreams?.find(stream => stream.index === extractedIndex) : null;
			const characteristics = normalizeVideoSourceCharacteristics({
				...timingProbe.characteristics,
				extractedAudioStreamIndex: extractedStream ? extractedStream.index : null,
			}, { rate: sourceRate });
			const videoSource: ImportVideoSource = attachExternalMedia({
				kind: 'video',
				id: videoSourceId,
				storageKey: videoSourceId,
				name: sourceName,
				mimeType: videoMimeType,
				sampleFrameCount: durationFrames,
				sampleRate,
				width: extractor.metadata.width,
				height: extractor.metadata.height,
				frameRate: sourceRate,
				sourceFrameCount,
				contentSha256: sourceContentSha256,
				timingAsset,
				timingDecision: timingProbe.decision === 'timing-asset'
					? {
						mode: conformedAtIngest ? 'conform-cfr-at-ingest' : 'exact',
						rate: sourceRate,
						backend: timingProbe.backend,
					}
					: { mode: 'conform-cfr-at-ingest', rate: sourceRate, reason: timingProbe.reason, failures: timingProbe.failures },
				characteristics,
				videoCodec: characteristics.videoCodec ?? (conformedAtIngest ? 'h264' : 'unknown'),
				audioCodec: canonicalAudio
					? extractedStream?.codec ?? (conformedAtIngest ? 'aac' : 'unknown')
					: null,
				hasAudio: Boolean(canonicalAudio),
				posterStorageKey: null,
				thumbnailStorageKey: null,
				opaqueExtensions: {}, ...(importOptions.sourceProvenance ? { provenance: importOptions.sourceProvenance } : {}),
			}, conformedAtIngest ? null : importOptions.externalMedia, 'video');
			if (canonicalAudio && !audioContentIdentity) throw new Error(
				'Extracted audio content identity is unavailable after persistence.');
			const audioSource = canonicalAudio && audioContentIdentity ? attachExternalMedia({
				kind: 'audio',
				sampleFormat: 'float32',
				chunkFrames: SOURCE_CHUNK_FRAMES,
				id: audioSourceId,
				storageKey: audioSourceId,
				name: `${trackName} Audio`,
				mimeType: 'audio/x-soundscaper-extracted',
				frameCount: canonicalAudio.length,
				channelCount: canonicalAudio.numberOfChannels,
				sampleRate: canonicalAudio.sampleRate,
				originalSampleRate: originalAudioSampleRate,
				contentSha256: audioContentIdentity.contentSha256,
				byteLength: audioContentIdentity.byteLength,
				opaqueExtensions: { originVideoSourceId: videoSourceId,
					...(selectedAudioStreamIndex === undefined ? {} : { videoAudioProgramme: {
						streamIndex: selectedAudioStreamIndex, pictureFrameCount: timelineDurationFrames,
					} }) },
				...(importOptions.sourceProvenance ? { provenance: importOptions.sourceProvenance } : {}),
			}, conformedAtIngest || !importOptions.externalMedia ? null : { ...importOptions.externalMedia, decodeSampleRate: decodedAudioSampleRate }, 'video-audio') : null;
			const videoClip = {
				kind: 'video',
				id: videoClipId,
				sourceId: videoSourceId,
				title: trackName,
				sequenceId,
				sequenceStartFrame,
				sequenceFrameCount: sequenceEndFrame - sequenceStartFrame,
				sourceInFrame: 0,
				sourceFrameCount,
				trimStartFrames: 0,
				trimEndFrames: 0,
				groupId: null,
				color: 'auto',
				speedRatio: 1,
				avLinkId: null,
				binItemId: importOptions.destination === 'project-bin' ? binItemId : null,
				opaqueExtensions: {},
			};
			const audioClip = audioSource ? {
				kind: 'audio',
				id: audioClipId,
				sourceId: audioSourceId,
				title: `${trackName} Audio`,
				timelineStartFrame,
				sourceStartFrame: 0,
				sourceDurationFrames: timelineDurationFrames,
				durationFrames: timelineDurationFrames,
				trimStartFrames: 0,
				trimEndFrames: 0,
				groupId: null,
				avLinkId: null,
				binItemId: importOptions.destination === 'project-bin' ? binItemId : null,
			} : null;
			const commands: Parameters<typeof commit>[0][] = [createAddSourceCommand(videoSource)];
			if (audioSource) commands.push(createAddSourceCommand(audioSource));
			let selectedTrackId = null;
			if (importOptions.destination === 'project-bin') {
				commands.push({ type: 'project-bin/add', clip: videoClip });
				if (audioClip) commands.push({ type: 'project-bin/add', clip: audioClip });
			} else {
				const currentProject = requireImportProjectCurrent();
				const target = importOptions.trackId ? findTrack(currentProject, importOptions.trackId) : null;
				const laneGroupId = target?.laneGroupId || createStableId('media-lane');
				let videoTrack = target?.type === 'video' ? target : null;
				let audioTrack = target?.type === 'audio' ? target : null;
				if (target?.laneGroupId) {
					videoTrack ||= currentProject.tracks.find((track) => (
						track.type === 'video' && track.laneGroupId === target.laneGroupId
					)) || null;
					audioTrack ||= currentProject.tracks.find((track) => (
						track.type === 'audio' && track.laneGroupId === target.laneGroupId
					)) || null;
				}
				if (!videoTrack || !audioTrack) {
					const videoTrackId = createStableId('video-track');
					const audioTrackId = createStableId('track');
					const index = typeof importOptions.trackIndex === 'number' && Number.isSafeInteger(importOptions.trackIndex)
						? importOptions.trackIndex
						: currentProject.tracks.length;
					commands.push({
						...createAddTrackCommand({
							type: 'video',
							id: videoTrackId,
							name: trackName,
							laneGroupId,
						}),
						index,
					}, {
						...createAddTrackCommand({
							type: 'audio',
							id: audioTrackId,
							name: `${trackName} Audio`,
							laneGroupId,
							armed: false,
						}, sampleRate),
						index: index + 1,
					});
					videoTrack = { id: videoTrackId, type: 'video' };
					audioTrack = { id: audioTrackId, type: 'audio' };
				}
				selectedTrackId = videoTrack.id;
				const avLinkId = audioClip ? createStableId('av-link') : null;
				commands.push(createAddClipCommand(videoTrack.id, { ...videoClip, avLinkId }));
				if (audioClip) commands.push(createAddClipCommand(audioTrack.id, { ...audioClip, avLinkId }));
			}
			requireImportProjectCurrent();
			if (linkedVideoLocatorId) {
				linkedBinding = await store.bindLinkedVideoOriginal(
					linkedProjectId,
					videoSource,
					linkedVideoLocatorId,
					{ expectedLocatorRevision: linkedVideoLocatorRevision, expectedSnapshot: file },
				);
			}
			requireImportProjectCurrent();
			if (publications.timingIndex) timingLease = acquireVideoTimingIndex(videoSource, publications.timingIndex);
			commit({ type: 'batch', commands }, {
				selectTrackId: selectedTrackId,
				selectClipId: videoClipId,
			});
			try {
				runtime.scheduleDerivatives({
					source: videoSource, projectToken: startingProjectToken, extractor,
					durationSeconds: durationFrames / sampleRate, linkedBinding,
					timingLease: timingLease ?? undefined,
					audio: canonicalAudio && audioSource && audioSourceId
						? { sourceId: audioSourceId, contentSha256: audioSource.contentSha256, channels: audioBufferChannels(canonicalAudio) } : null,
				});
				derivativesScheduled = true;
			} catch { /* The playable import is already committed; derivatives are disposable. */ }

			try { warnEnvelope(); } catch { /* The canonical import is already committed. */ }
			return Object.freeze({
				destination: importOptions.destination,
				sourceId: videoSourceId,
				audioSourceId,
				clipId: videoClipId,
				audioClipId,
				trackId: selectedTrackId,
				...(audioDecodeNotice ? { notice: audioDecodeNotice } : {}),
			});
		} catch (error) {
			await pendingPublication;
			const currentProject = getProject();
			const canonicalSourceLanded = currentProject?.id === startingProjectId
				&& currentProject.sources?.some((source) => source.id === videoSourceId);
			if (canonicalSourceLanded) throw error;
			const cleanupErrors: unknown[] = [];
			try { await revokeVideoVisual(videoSourceId); } catch (cleanupError) { cleanupErrors.push(cleanupError); }
			let releaseLinkedLocator = !linkedBinding;
			if (linkedBinding) {
				try {
					releaseLinkedLocator = await store.unlinkLinkedVideoOriginal(
						linkedProjectId, videoSourceId, linkedBinding.bindingToken,
					);
				} catch (cleanupError) {
					releaseLinkedLocator = false;
					cleanupErrors.push(cleanupError);
				}
			}
			if (audioSourceId) {
				sourceBuffers.delete(audioSourceId);
				sourcePeaks.delete(audioSourceId);
				if (audioPersisted) {
					try { await store.deleteSource(audioSourceId); } catch (cleanupError) { cleanupErrors.push(cleanupError); }
				}
			}
			if (publications.timing) {
				try { await publications.timing.discardIfCurrent(); } catch (cleanupError) { cleanupErrors.push(cleanupError); }
			}
			if (publications.media) {
				try { await publications.media.discardIfCurrent(); } catch (cleanupError) { cleanupErrors.push(cleanupError); }
			}
			if (releaseLinkedLocator) {
				try { await releaseUnusedLinkedVideoLocator(); } catch (cleanupError) { cleanupErrors.push(cleanupError); }
			}
			if (cleanupErrors.length) {
				throw new AggregateError([error, ...cleanupErrors], 'Video import and rollback both failed.', {
					cause: error,
				});
			}
			throw error;
		} finally {
			if (!derivativesScheduled) {
				timingLease?.release();
				try { extractor.dispose(); } catch { /* Disposable import helper. */ }
			}
		}
	}
	return importVideoFile;
}

function importedVideoMimeType(type: string, name: string): string {
	if (/^video\/matroska(?:;|$)/iu.test(type)) return 'video/x-matroska';
	if (type.startsWith('video/')) return type;
	if (/\.mkv$/iu.test(name)) return 'video/x-matroska';
	if (/\.mov$/iu.test(name)) return 'video/quicktime';
	if (/\.webm$/iu.test(name)) return 'video/webm';
	return 'video/mp4';
}

function throwIfImportAborted(signal?: AbortSignal): void {
	if (!signal?.aborted) return;
	if (signal.reason !== undefined) throw signal.reason;
	throw new DOMException('Video import was cancelled.', 'AbortError');
}
