/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ControllerProjectRuntime } from '../common/editor/controller/document/project-runtime.ts';
import { exportSequenceProject } from '../common/editor/export-sequence-project.ts';
import { brandRuntimeProjectProjection, isRuntimeProjectProjection, type RuntimeClipProject } from '../common/editor/runtime-clip-projection.ts';
import { inheritTrackFolderMediaStateProjectionV12, projectTrackFolderMediaStateV12 } from '../common/editor/track-folder-media-runtime.ts';
import type { VideoDeliveryAudioLayout } from '../common/editor/video-delivery-audio-layout.ts';
import type { VideoDeliveryQuality } from '../common/editor/video-delivery-quality.ts';
import {
	createVideoKeyframeExportInventory,
	type VideoKeyframeExportInventory,
} from '../common/editor/video-keyframe-export-inventory.ts';
import {
	createVideoKeyframeExportPlanV7,
	type VideoKeyframeExportPlanV7,
} from '../common/editor/video-keyframe-export-plan-v7.ts';
import type { VideoCanvasFit } from '../common/editor/video-canvas-fit.ts';
import { resolveExactVideoExportCanvas, resolveVideoExportRange } from '../common/editor/video-export.js';
import { isNonArrayObject } from '../common/foundation/non-array-object.ts';
import { isSafeIntegerInRange } from '../common/foundation/safe-integer-range.ts';

export interface SoundscaperVideoKeyframeExportPlanRequest {
	readonly format: 'mp4' | 'webm' | 'mov';
	readonly range?: unknown;
	readonly includeAudio: boolean;
	readonly canvas?: unknown;
	readonly quality?: unknown;
	readonly audioLayout?: unknown;
	readonly bundledAudioCodec?: 'aac' | 'ac3';
	readonly captions?: unknown;
}

interface ExactCanvas {
	readonly width: number;
	readonly height: number;
	readonly frameRate: Readonly<{ readonly num: number; readonly den: number }>;
	readonly fit: VideoCanvasFit;
	readonly backgroundColor: string;
	readonly referenceClipId: string | null;
	readonly referenceSourceId: string | null;
}

/** Build one exact V7 plan from selected Soundscaper baseline runtime authority. */
export function createSoundscaperVideoKeyframeExportPlan(
	runtime: Pick<ControllerProjectRuntime, 'projectForRuntimeConsumers'>,
	project: Readonly<Record<string, unknown>>,
	request: SoundscaperVideoKeyframeExportPlanRequest,
): VideoKeyframeExportPlanV7 {
	return buildSoundscaperVideoKeyframeExportPlan(request, () => runtime.projectForRuntimeConsumers(project));
}

/** Plan delivery from the fresh detached runtime projection verified by the export strategy. */
export function planSoundscaperVideoRuntimeProjection(
	runtimeProject: Readonly<Record<string, unknown>>,
	request: SoundscaperVideoKeyframeExportPlanRequest,
	folderProjection?: Readonly<Record<string, unknown>>,
): VideoKeyframeExportPlanV7 {
	return buildSoundscaperVideoKeyframeExportPlan(request, () => runtimeProject, folderProjection);
}

function buildSoundscaperVideoKeyframeExportPlan(
	request: SoundscaperVideoKeyframeExportPlanRequest,
	projectForPlan: () => Readonly<Record<string, unknown>>,
	folderProjection?: Readonly<Record<string, unknown>>,
): VideoKeyframeExportPlanV7 {
	if (request.captions != null) {
		throw new RangeError('The Soundscaper keyed desktop video path cannot deliver captions.');
	}
	if (request.format !== 'mp4' && request.format !== 'webm' && request.format !== 'mov') {
		throw new RangeError('Soundscaper keyed video format must be mp4, webm, or mov.');
	}
	let runtimeProject = projectForPlan();
	const needsSequenceScope = Array.isArray(runtimeProject.sequences) && runtimeProject.sequences.length > 1;
	if (needsSequenceScope || (Array.isArray(runtimeProject.trackFolders) && runtimeProject.trackFolders.length > 0)) {
		const mediaProject = folderProjection ?? projectTrackFolderMediaStateV12(runtimeProject);
		const selected = needsSequenceScope
			? inheritTrackFolderMediaStateProjectionV12(mediaProject, exportSequenceProject(mediaProject)) : mediaProject;
		runtimeProject = selected !== runtimeProject && isRuntimeProjectProjection(runtimeProject)
			? brandRuntimeProjectProjection(selected as RuntimeClipProject) : selected;
	}
	const range = resolveVideoExportRange(runtimeProject, (request.range ?? 'project'));
	const inventory = createVideoKeyframeExportInventory({
		project: runtimeProject, startFrame: range.startFrame, endFrame: range.endFrame,
	}, { allowEmptyPicture: true });
	const options = { ...canvasRequest(request.canvas), range };
	const canvas = resolveSoundscaperCanvas(runtimeProject, inventory, options);
	assertSoundscaperVideoKeyframeExportCanvasAuthority(canvas, inventory);
	return createVideoKeyframeExportPlanV7({
		format: request.format,
		sampleRate: positiveInteger(runtimeProject.sampleRate, 'project.sampleRate'),
		range,
		canvas: {
			width: canvas.width, height: canvas.height, frameRate: canvas.frameRate,
			fit: canvas.fit, pixelFormat: 'yuv420p', backgroundColor: canvas.backgroundColor,
			referenceClipId: canvas.referenceClipId, referenceSourceId: canvas.referenceSourceId,
		},
		activeClipIds: inventory.activeClipIds,
		activeSourceIds: inventory.activeSourceIds,
		sources: inventory.project.sources,
		includeAudio: request.includeAudio,
		...(!!request.bundledAudioCodec && { bundledAudioCodec: request.bundledAudioCodec }),
		...(request.quality !== undefined && { quality: request.quality as VideoDeliveryQuality }),
		...(request.audioLayout !== undefined && {
			audioLayout: request.audioLayout as VideoDeliveryAudioLayout,
		}),
	});
}

function resolveSoundscaperCanvas(
	project: Readonly<Record<string, unknown>>,
	inventory: VideoKeyframeExportInventory,
	options: Readonly<Record<string, unknown>>,
): ExactCanvas {
	if (inventory.activeClipIds.length === 0) {
		// Derive the canvas from the sequence's picture geometry for a background-only range.
		const canvas = resolveExactVideoExportCanvas(project, { ...options, range: undefined });
		if (canvas.referenceClipId === null || canvas.referenceSourceId === null) {
			throw new RangeError('Video keyframe export range has no visible video clip.');
		}
		return { ...canvas, referenceClipId: null, referenceSourceId: null };
	}
	const canvasProject = activePictureCanvasProject(project, inventory, options);
	return resolveExactVideoExportCanvas(canvasProject, options);
}

function activePictureCanvasProject(
	project: Readonly<Record<string, unknown>>,
	inventory: VideoKeyframeExportInventory,
	options: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
	if (!isRuntimeProjectProjection(project) || typeof options.isTrackVisible === 'function'
		|| (Array.isArray(project.trackFolders) && project.trackFolders.length > 0)) return project;
	if (project.clips.length === inventory.activeClipIds.length && Array.isArray(project.sources)
		&& project.sources.length === inventory.activeSourceIds.length) return project;
	const remaining = new Set(inventory.activeClipIds);
	const tracks: Readonly<Record<string, unknown>>[] = [];
	for (const track of project.tracks) {
		const candidate = track as Readonly<Record<string, unknown>>;
		if (candidate.type !== 'video' || !Array.isArray(candidate.clipIds)) continue;
		let clipIds: string[] | undefined;
		for (const id of candidate.clipIds as readonly unknown[]) {
			if (typeof id !== 'string' || !remaining.delete(id)) continue;
			(clipIds ??= []).push(id);
			if (remaining.size === 0) break;
		}
		if (clipIds) tracks.push({ ...candidate, clipIds });
		if (remaining.size === 0) break;
	}
	if (remaining.size > 0) return project;
	// Retain the admitted picture tracks in their authored order for canvas reference selection.
	const { timelineAnnotations: _timelineAnnotations, ...canvasFields } = project;
	return brandRuntimeProjectProjection({
		...canvasFields, ...inventory.project, tracks, projectBin: { clips: [] },
	});
}

/** Refuse a canvas reference spliced from independently active IDs. */
export function assertSoundscaperVideoKeyframeExportCanvasAuthority(
	canvas: ExactCanvas,
	inventory: VideoKeyframeExportInventory,
): void {
	if (inventory.activeClipIds.length === 0 && inventory.activeSourceIds.length === 0
		&& canvas.referenceClipId === null && canvas.referenceSourceId === null) return;
	if (canvas.referenceClipId === null || canvas.referenceSourceId === null
		|| !inventory.activeClipIds.includes(canvas.referenceClipId)
		|| !inventory.activeSourceIds.includes(canvas.referenceSourceId)) {
		throw new RangeError('A Soundscaper keyed export requires one active canvas reference clip/source pair.');
	}
	const clip = inventory.project.clips.find((candidate) => candidate.id === canvas.referenceClipId);
	if (clip?.sourceId !== canvas.referenceSourceId) {
		throw new Error('The Soundscaper canvas reference clip does not bind its active reference source.');
	}
}

function canvasRequest(value: unknown): Readonly<Record<string, unknown>> {
	if (value === undefined) return {};
	if (!isNonArrayObject(value)) {
		throw new TypeError('Soundscaper keyed video canvas must be a record.');
	}
	return value as Readonly<Record<string, unknown>>;
}

function positiveInteger(value: unknown, name: string): number {
	if (typeof value !== 'number' || !isSafeIntegerInRange(value, 1)) {
		throw new RangeError(`${name} must be a positive safe integer.`);
	}
	return value;
}
