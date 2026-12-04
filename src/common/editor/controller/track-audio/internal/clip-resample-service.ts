/* SPDX-License-Identifier: AGPL-3.0-only */

import { hasCoreEditingProjectAuthority } from '../../../project-schema-version.ts'; import { createLocalizedError, setLocalizedStatus } from '../../../../i18n/presentation-message.ts';

import { createAddClipCommand, createAddSourceCommand } from '../../../commands/factories.ts';
import type { AudioEditorCommand } from '../../../commands/protocol.ts';
import { scaleSampleFrame } from '../../../timeline-time.ts';
import { remapAudioWarpSourceWindow } from '../../../audio-warp-source-window.ts';
import { resampledClipSourceStretchFields } from '../../../clip-source-stretch-memory.ts';
import { removeMidiClipData } from '../../../midi-model.ts';
import { remappedRexLoopExtensions } from '../../../rex/rex-source-clock.ts';
import type { StageClipSourceClockRewrite } from '../../../clip-source-timing.ts';
import { commitSourceFormatRewrite } from './source-selection-format-commit.ts';
import { resampledClipSelectionCommands } from './resampled-clip-selection.ts';
import { clipPcmFormat, convertPcmPrecision, pcmBytesPerSample, reinterpretPcmChannels, storedPcmFormat, type ClipPcmFormat, type StoredPcmFormat } from './clip-pcm-format.ts';
import { assertClipCanReinterpret, reinterpretedClipCommands } from './clip-reinterpret-commands.ts';
import type { DerivedSourceService } from './derived-audio/derived-source-service.ts';
import {
	isCurrentAssertion,
	type EditorControllerLifetime,
	type EditorProjectToken,
	type EditorTaskScope,
} from '../../shared/lifecycle.ts';
import {
	findControllerClip,
	findControllerClipTrack,
	findControllerSource,
	type ControllerClip,
	type ControllerProject,
	type ControllerSource,
	type ControllerTrack,
	type DerivedSourceRecord,
} from '../track-domain-types.ts';

const CLIP_RESAMPLE_TASK = 'clip-resample';

export interface ClipResampleRequest {
	readonly sampleRate?: unknown;
	readonly sampleFormat?: ClipPcmFormat;
}

interface ClipResampleCopy {
	readonly v2Required: string;
	readonly audioClipNotFound: string;
	readonly resamplingClip: string;
	readonly audacityProcessing: string;
	readonly done: string;
}

interface CommitSelection {
	readonly selectTrackId?: string | null;
	readonly selectClipId?: string | null;
}

export interface ClipResampleServiceDependencies {
	readonly stageSourceSelectionClockRewrite?: StageClipSourceClockRewrite;
	readonly lifetime: Pick<EditorControllerLifetime, 'assertActive' | 'startTask'>;
	readonly copy: ClipResampleCopy;
	readonly derivedSources: DerivedSourceService;
	getProject(): ControllerProject;
	getSelectedClipId(): string | null;
	editingBlocked(): boolean;
	captureProject(): EditorProjectToken;
	assertProject(token: EditorProjectToken): void;
	commit(command: AudioEditorCommand, selection?: CommitSelection, behavior?: Readonly<{ microfadeNewClips: boolean }>): unknown;
	normalizeProjectSampleRate(value: unknown): number;
	preflightStorage(bytes: number, category: 'effect'): Promise<unknown>;
	setProcessing(processing: boolean): void;
	setStatus(message: string, state?: string, localization?: import('../../../../i18n/presentation-message.ts').LocalizedPresentationMessage): void;
	publish(): void;
	resampleChannels(
		channels: Float32Array[],
		inputSampleRate: number,
		outputSampleRate: number,
		outputFrames: number,
	): Float32Array[] | Promise<Float32Array[]>;
}

export interface ClipResampleService {
	resampleClip(clipId?: string | null, request?: ClipResampleRequest): Promise<string | null>;
	reinterpretClip(clipId?: string | null, request?: ClipResampleRequest): Promise<string | null>;
}

/**
 * Rewrite one clip onto a resampled replacement of its source.
 *
 * Trims and source offsets are stored in source frames, so every one of them
 * has to be scaled by the rate ratio; leaving them alone would silently move
 * the clip's content when the frame grid underneath it changed. The clip is
 * removed and re-added rather than patched so the scaled fields land as one
 * validated clip record.
 */
export function resampledClipCommands(
	trackId: string,
	clip: ControllerClip,
	originalSource: ControllerSource,
	replacement: ControllerSource,
	sampleRate: number,
	linkedVideo: ControllerClip | null = null,
): AudioEditorCommand[] {
	const avLinkId = typeof clip.avLinkId === 'string' && clip.avLinkId ? clip.avLinkId : null;
	if (avLinkId && (!linkedVideo || linkedVideo.kind !== 'video' || linkedVideo.avLinkId !== avLinkId)) {
		throw new RangeError(`A/V link ${avLinkId} is incomplete.`);
	}
	const ratio = sampleRate / originalSource.sampleRate;
	const sourceStartFrame = Math.min(
		replacement.frameCount - 1,
		Math.max(0, Math.round(clip.sourceStartFrame * ratio)),
	);
	const requestedDuration = Math.max(1, Math.round((clip.sourceDurationFrames || clip.durationFrames) * ratio));
	const sourceDurationFrames = Math.min(requestedDuration, replacement.frameCount - sourceStartFrame);
	const trimStartFrames = Math.min(sourceStartFrame, Math.max(0, Math.round((clip.trimStartFrames || 0) * ratio)));
	const trimEndFrames = Math.min(
		replacement.frameCount - sourceStartFrame - sourceDurationFrames,
		Math.max(0, Math.round((clip.trimEndFrames || 0) * ratio)),
	);
	const warpMap = clip.warpMap == null ? null
		: remapAudioWarpSourceWindow(clip.warpMap, clip, { sourceStartFrame, sourceDurationFrames });
	return [
		// Removal expands related membership; detach and restore this clip's links.
		...(typeof clip.groupId === 'string' && clip.groupId
			? [{ type: 'clip/ungroup' as const, clipIds: [clip.id] }]
			: []),
		...(avLinkId ? [{ type: 'clip/unlink-av' as const, clipId: clip.id }] : []),
		{ type: 'clip/remove', clipId: clip.id },
		createAddClipCommand(trackId, removeMidiClipData({
			...clip,
			...resampledClipSourceStretchFields(clip, originalSource, replacement),
			...(avLinkId ? { avLinkId: null } : {}),
			sourceId: replacement.id,
			sourceStartFrame,
			sourceDurationFrames,
			trimStartFrames,
			trimEndFrames,
			...(warpMap ? { warpMap } : {}),
		})),
		...(avLinkId && linkedVideo ? [{
			type: 'clip/link-av' as const, videoClipId: linkedVideo.id, audioClipId: clip.id, avLinkId,
		}] : []),
	];
}

export function createClipResampleService(
	dependencies: ClipResampleServiceDependencies,
): Readonly<ClipResampleService> {
	return Object.freeze({ resampleClip, reinterpretClip });

	/**
	 * Resample one clip, and only that clip, to a requested rate.
	 *
	 * The clip is repointed at a private derived source, so a source shared with
	 * other clips keeps its own rate for them. An explicit precision request
	 * quantizes the replacement PCM; an omitted format preserves the original
	 * declaration and existing resample callers' sample behavior.
	 */
	async function resampleClip(
		clipId: string | null = dependencies.getSelectedClipId(),
		request: ClipResampleRequest = {},
	): Promise<string | null> {
		return rewriteClip(clipId, request, false);
	}

	async function reinterpretClip(clipId: string | null = dependencies.getSelectedClipId(), request: ClipResampleRequest = {}): Promise<string | null> {
		return rewriteClip(clipId, request, true);
	}

	async function rewriteClip(clipId: string | null, request: ClipResampleRequest, reinterpret: boolean): Promise<string | null> {
		dependencies.lifetime.assertActive();
		if (dependencies.editingBlocked()) return null;
		const project = dependencies.getProject();
		if (!hasCoreEditingProjectAuthority(project)) throw createLocalizedError(Error, dependencies.copy, 'v2Required');
		const clip = findControllerClip(project, clipId);
		if (!clip || clip.kind === 'video') throw createLocalizedError(Error, dependencies.copy, 'audioClipNotFound');
		const track = findControllerClipTrack(project, clip.id);
		const source = findControllerSource(project, clip.sourceId);
		if (!track || !source) throw createLocalizedError(Error, dependencies.copy, 'audioClipNotFound');
		if (track.locked) throw new RangeError('A locked track cannot change its clip format.');
		const sampleRate = dependencies.normalizeProjectSampleRate(request.sampleRate ?? source.sampleRate);
		const sampleFormat = request.sampleFormat === undefined ? storedPcmFormat(source.sampleFormat) : clipPcmFormat(request.sampleFormat);
		if (sampleRate === source.sampleRate && (request.sampleFormat === undefined || request.sampleFormat === (source.sampleFormat ?? 'float32'))) return clip.id;
		if (reinterpret) assertClipCanReinterpret(clip);
		return runResample(track, clip, source, sampleRate, sampleFormat, request.sampleFormat !== undefined, reinterpret);
	}

	async function runResample(
		track: ControllerTrack,
		clip: ControllerClip,
		source: ControllerSource,
		sampleRate: number,
		sampleFormat: StoredPcmFormat,
		convertPrecision: boolean,
		reinterpret: boolean,
	): Promise<string | null> {
		const linkedVideo = typeof clip.avLinkId === 'string'
			? dependencies.getProject().clips.find((candidate) => candidate.id !== clip.id && candidate.avLinkId === clip.avLinkId) ?? null
			: null;
		const outputFrames = reinterpret ? source.frameCount * pcmBytesPerSample(storedPcmFormat(source.sampleFormat)) / pcmBytesPerSample(sampleFormat) : Math.max(1, scaleSampleFrame(
			source.frameCount, source.sampleRate, sampleRate, 'point',
		));
		if (!Number.isSafeInteger(outputFrames) || outputFrames < 1) throw new RangeError('Reinterpret requires complete PCM frames at the selected bit depth.');
		if (reinterpret) reinterpretedClipCommands(track.id, clip, source, { ...source, id: 'pending-reinterpret', sampleRate, frameCount: outputFrames });
		const estimatedBytes = outputFrames * source.channelCount * Float32Array.BYTES_PER_ELEMENT;
		const ownership = {
			project: dependencies.captureProject(),
			task: dependencies.lifetime.startTask(CLIP_RESAMPLE_TASK),
		};
		dependencies.setProcessing(true);
		setLocalizedStatus(dependencies.setStatus, dependencies.copy, (!reinterpret && dependencies.copy.resamplingClip ? "resamplingClip" : "audacityProcessing"));
		dependencies.publish();
		let record: DerivedSourceRecord | null = null;
		try {
			await dependencies.preflightStorage(estimatedBytes, 'effect');
			assertOwned(ownership);
			const input = await dependencies.derivedSources.sourceChannelsForEdit(source);
			assertOwned(ownership);
			const converted = reinterpret ? reinterpretPcmChannels(input, source.sampleFormat, sampleFormat)
				: sampleRate === source.sampleRate ? input : await dependencies.resampleChannels(input, source.sampleRate, sampleRate, outputFrames);
			assertOwned(ownership);
			const channels = !reinterpret && convertPrecision ? convertPcmPrecision(converted, clipPcmFormat(sampleFormat)) : converted;
			const loopExtensions = remappedRexLoopExtensions(source, reinterpret ? source.frameCount : source.sampleRate,
				reinterpret ? outputFrames : sampleRate, outputFrames);
			record = await dependencies.derivedSources.persistDerivedSource(
				{ ...source, ...loopExtensions, sampleRate, ...(convertPrecision ? { sampleFormat } : {}), originalSampleRate: source.originalSampleRate || source.sampleRate },
				channels,
				`${source.name || clip.title} (${sampleRate} Hz)`,
				reinterpret ? 'reinterpreted-source' : 'resampled-source',
			);
			assertOwned(ownership);
			const replacement = record.source;
			commitSourceFormatRewrite(dependencies.stageSourceSelectionClockRewrite, [{ clipIds: [clip.id],
				previousSourceId: source.id, sourceId: replacement.id, frameCount: replacement.frameCount,
				numerator: reinterpret ? replacement.frameCount : sampleRate,
				denominator: reinterpret ? source.frameCount : source.sampleRate }], () => dependencies.commit({
				type: 'batch',
				commands: [
					createAddSourceCommand(replacement),
					...(reinterpret ? reinterpretedClipCommands(track.id, clip, source, replacement)
						: resampledClipCommands(track.id, clip, source, replacement, sampleRate, linkedVideo)),
					...resampledClipSelectionCommands(dependencies.getProject().selection, [clip.id]),
				],
			}, { selectTrackId: track.id, selectClipId: clip.id }, { microfadeNewClips: false }));
			setLocalizedStatus(dependencies.setStatus, dependencies.copy, "done", undefined, 'success');
			return clip.id;
		} catch (error) {
			if (record) await dependencies.derivedSources.rollbackDerivedSources([record]);
			throw error;
		} finally {
			if (taskIsCurrent(ownership.task)) {
				dependencies.setProcessing(false);
				if (projectIsCurrent(ownership.project)) dependencies.publish();
				ownership.task.finish();
			}
		}
	}

	function assertOwned(ownership: Readonly<{ task: EditorTaskScope; project: EditorProjectToken }>): void {
		ownership.task.assertCurrent();
		dependencies.assertProject(ownership.project);
	}

	function projectIsCurrent(token: EditorProjectToken): boolean {
		return isCurrentAssertion(() => dependencies.assertProject(token));
	}

	function taskIsCurrent(task: EditorTaskScope): boolean {
		return isCurrentAssertion(() => task.assertCurrent());
	}
}
