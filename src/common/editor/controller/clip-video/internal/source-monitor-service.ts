/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	SOURCE_MONITOR_NO_MARKS,
	clampSourceFrame,
	markSourceIn,
	markSourceOut,
	mediaSecondsToSourceFrame,
	normalizeSourceMonitorMarks,
	resolveSourceMonitorPoints,
	sourceFrameToMediaSeconds,
	sourceMonitorTimecodeLabel,
	stepSourceFrame,
	type SourceMonitorMarks,
	type SourceMonitorPoints,
} from '../../../source-monitor-model.ts';
import { normalizeSourceFrameRate } from '../../../sequence-timecode.ts';
import type { RationalRate } from '../../../timeline-time.ts';
import type { EditorControllerLifetime } from '../../shared/lifecycle.ts';

/**
 * The source monitor: one video source open on its own frame grid.
 *
 * Which source is open, where its playhead sits, and what is marked are working
 * choices rather than facts about the document, so they live here beside edit
 * targeting and folder selection and are never persisted. Reopening a project
 * owes the user no scrub position.
 *
 * Source identity follows the live document. An immutable command generation
 * can retain the resolved source while its playhead and marks change.
 */

type DataRecord = Readonly<Record<string, unknown>>;

export interface SourceMonitorServiceDependencies {
	readonly lifetime: Pick<EditorControllerLifetime, 'assertActive'>;
	/** The command projection: the same document every edit resolves against. */
	getProject(): DataRecord;
	readonly immutableProjectGenerations?: boolean;
	publishProjectState(): void;
}

export interface SourceMonitorView {
	/** Changes only when an explicit open begins a new stopped viewing session. */
	readonly openRevision: number;
	readonly binItemId: string | null;
	readonly sourceId: string | null;
	readonly sourceName: string | null;
	readonly frameRate: RationalRate | null;
	readonly sourceFrameCount: number;
	readonly positionFrame: number;
	readonly markIn: number | null;
	readonly markOut: number | null;
	readonly timecodeLabel: string | null;
	/** Where a media element's clock goes to show this frame. */
	readonly mediaSeconds: number;
}

export interface SourceMonitorOpenOptions {
	readonly positionFrame?: number | null;
	readonly markIn?: number | null;
	readonly markOut?: number | null;
}

export interface SourceMonitorService {
	view(): SourceMonitorView;
	open(binItemId: string, options?: SourceMonitorOpenOptions): SourceMonitorView;
	openSource(sourceId: string, options?: SourceMonitorOpenOptions): SourceMonitorView;
	close(): SourceMonitorView;
	seek(frame: number): SourceMonitorView;
	seekMediaTime(seconds: number): SourceMonitorView;
	step(frameDelta: number): SourceMonitorView;
	markIn(frame?: number | null): SourceMonitorView;
	markOut(frame?: number | null): SourceMonitorView;
	clearMarks(): SourceMonitorView;
	/** The source points an edit from this bin item reads, or null for another item. */
	points(binItemId: string | null, sequencePointCount: number): SourceMonitorPoints | null;
}

const EMPTY_VIEW: SourceMonitorView = Object.freeze({
	openRevision: 0,
	binItemId: null,
	sourceId: null,
	sourceName: null,
	frameRate: null,
	sourceFrameCount: 0,
	positionFrame: 0,
	markIn: null,
	markOut: null,
	timecodeLabel: null,
	mediaSeconds: 0,
});

interface OpenSource {
	readonly source: DataRecord;
	readonly sourceFrameCount: number;
	readonly binItemId: string | null;
}

export function createSourceMonitorService(
	dependencies: SourceMonitorServiceDependencies,
): Readonly<SourceMonitorService> {
	let binItemId: string | null = null;
	let sourceId: string | null = null;
	let projectId: unknown;
	let positionFrame = 0;
	let openRevision = 0;
	let marks: SourceMonitorMarks = SOURCE_MONITOR_NO_MARKS;
	let binding: Readonly<{ sources: readonly unknown[]; id: string; source: DataRecord | null }> | null = null;
	let binBinding: Readonly<{ clips: readonly unknown[]; itemId: string; sourceId: string; present: boolean }> | null = null;

	function findVideoSource(project: DataRecord, id: string): DataRecord | null {
		const inventory = project.sources;
		if (!Array.isArray(inventory)) { binding = null; return null; }
		const sources: readonly unknown[] = inventory;
		if (binding?.sources === sources && binding.id === id) return binding.source;
		const source = sources.find((candidate): candidate is DataRecord => (
			isRecord(candidate) && String(candidate.id) === id && candidate.kind === 'video'
		)) ?? null;
		if (dependencies.immutableProjectGenerations) binding = { sources, id, source };
		return source;
	}

	function liveBinItemId(project: DataRecord, itemId: string | null, monitoredSourceId: string): string | null {
		const clips: unknown = isRecord(project.projectBin) ? project.projectBin.clips : null;
		if (itemId === null || !Array.isArray(clips)) { binBinding = null; return null; }
		if (binBinding?.clips === clips && binBinding.itemId === itemId && binBinding.sourceId === monitoredSourceId) {
			return binBinding.present ? itemId : null;
		}
		const item = clips.find((candidate: unknown): candidate is DataRecord => isRecord(candidate) && candidate.kind === 'video'
			&& String(candidate.binItemId ?? candidate.id) === itemId);
		const present = item !== undefined && String(item.sourceId) === monitoredSourceId;
		if (dependencies.immutableProjectGenerations) binBinding = { clips, itemId, sourceId: monitoredSourceId, present };
		return present ? itemId : null;
	}

	/** The open source as the document currently describes it, or null. */
	function open(): OpenSource | null {
		if (sourceId === null) return null;
		const project = dependencies.getProject();
		if (projectId !== project.id) {
			binItemId = null; sourceId = null; positionFrame = 0;
			binding = null;
			binBinding = null;
			marks = SOURCE_MONITOR_NO_MARKS;
			return null;
		}
		const source = findVideoSource(project, sourceId);
		if (!source) return null;
		const count = Number(source.sourceFrameCount);
		if (!Number.isSafeInteger(count) || count <= 0) return null;
		return { source, sourceFrameCount: count, binItemId: liveBinItemId(project, binItemId, sourceId) };
	}

	function view(): SourceMonitorView {
		dependencies.lifetime.assertActive();
		return currentView();
	}

	function currentView(opened = open()): SourceMonitorView {
		if (!opened) return EMPTY_VIEW;
		const rate = normalizeSourceFrameRate(opened.source.frameRate);
		const position = clampSourceFrame(positionFrame, opened.sourceFrameCount);
		// The view reports only marks the media can still hold, on the same rule
		// the edit reads them by.
		const stated = normalizeSourceMonitorMarks(marks, opened.sourceFrameCount);
		return Object.freeze({
			openRevision,
			binItemId: opened.binItemId,
			sourceId,
			sourceName: typeof opened.source.name === 'string' ? opened.source.name : null,
			frameRate: rate,
			sourceFrameCount: opened.sourceFrameCount,
			positionFrame: position,
			markIn: stated.markIn,
			markOut: stated.markOut,
			timecodeLabel: sourceMonitorTimecodeLabel(opened.source, position),
			mediaSeconds: sourceFrameToMediaSeconds(position, rate, opened.source),
		});
	}

	function published(opened?: OpenSource): SourceMonitorView {
		const next = currentView(opened);
		dependencies.publishProjectState();
		return next;
	}

	function adopt(
		nextBinItemId: string | null,
		nextSourceId: string,
		options: SourceMonitorOpenOptions,
	): SourceMonitorView {
		const project = dependencies.getProject();
		const source = findVideoSource(project, nextSourceId);
		if (!source) throw new ReferenceError(`Unknown video source: ${nextSourceId}.`);
		const count = Number(source.sourceFrameCount);
		if (!Number.isSafeInteger(count) || count <= 0) {
			throw new RangeError(`Video source ${nextSourceId} has no frames to monitor.`);
		}
		projectId = project.id;
		binItemId = nextBinItemId;
		sourceId = nextSourceId;
		positionFrame = clampSourceFrame(options.positionFrame ?? 0, count);
		marks = normalizedOpenMarks(options, count);
		openRevision += 1;
		return published();
	}

	function mutate(change: (opened: OpenSource) => boolean | void): SourceMonitorView {
		dependencies.lifetime.assertActive();
		const opened = open();
		if (!opened) return EMPTY_VIEW;
		return change(opened) === false ? currentView(opened) : published(opened);
	}

	return Object.freeze({
		view,

		open(nextBinItemId: string, options: SourceMonitorOpenOptions = {}): SourceMonitorView {
			dependencies.lifetime.assertActive();
			const item = requireBinVideoClip(dependencies.getProject(), nextBinItemId);
			return adopt(String(item.binItemId ?? item.id), String(item.sourceId), options);
		},

		/**
		 * Open a source directly, remembering the bin item that carries it when
		 * there is one: match-frame arrives with a source, and an edit needs the
		 * item to find the audio that belongs with it.
		 */
		openSource(nextSourceId: string, options: SourceMonitorOpenOptions = {}): SourceMonitorView {
			dependencies.lifetime.assertActive();
			const item = binVideoClips(dependencies.getProject())
				.find((clip) => String(clip.sourceId) === nextSourceId) ?? null;
			return adopt(item ? String(item.binItemId ?? item.id) : null, nextSourceId, options);
		},

		close(): SourceMonitorView {
			dependencies.lifetime.assertActive();
			binItemId = null;
			sourceId = null;
			positionFrame = 0;
			binding = null;
			binBinding = null;
			marks = SOURCE_MONITOR_NO_MARKS;
			return published();
		},

		seek: (frame: number) => mutate((opened) => {
			positionFrame = clampSourceFrame(frame, opened.sourceFrameCount);
		}),
		seekMediaTime: (seconds: number) => mutate((opened) => {
			const frame = mediaSecondsToSourceFrame(seconds, normalizeSourceFrameRate(opened.source.frameRate), opened.sourceFrameCount, opened.source);
			if (frame === positionFrame) return false;
			positionFrame = frame;
		}),

		step: (frameDelta: number) => mutate((opened) => {
			positionFrame = stepSourceFrame(positionFrame, frameDelta, opened.sourceFrameCount);
		}),

		markIn: (frame?: number | null) => mutate((opened) => {
			marks = markSourceIn(marks, frame ?? positionFrame, opened.sourceFrameCount);
		}),

		markOut: (frame?: number | null) => mutate((opened) => {
			marks = markSourceOut(marks, frame ?? positionFrame, opened.sourceFrameCount);
		}),

		clearMarks: () => mutate(() => {
			marks = SOURCE_MONITOR_NO_MARKS;
		}),

		points(requestedBinItemId: string | null, sequencePointCount: number): SourceMonitorPoints | null {
			dependencies.lifetime.assertActive();
			const opened = open();
			// Marks belong to the item they were set on. Editing a different item
			// reads no marks at all rather than borrowing somebody else's range.
			if (!opened || opened.binItemId === null || opened.binItemId !== requestedBinItemId) return null;
			return resolveSourceMonitorPoints(marks, opened.sourceFrameCount, sequencePointCount);
		},
	});
}

/** Marks supplied at open time are admitted by the same rule the user's are. */
function normalizedOpenMarks(
	options: SourceMonitorOpenOptions,
	sourceFrameCount: number,
): SourceMonitorMarks {
	if (options.markIn == null && options.markOut == null) return SOURCE_MONITOR_NO_MARKS;
	const withIn = options.markIn == null
		? SOURCE_MONITOR_NO_MARKS
		: markSourceIn(SOURCE_MONITOR_NO_MARKS, options.markIn, sourceFrameCount);
	// An out is exclusive, so it is stated here as the last frame it keeps.
	return options.markOut == null
		? withIn
		: markSourceOut(withIn, clampSourceFrame(options.markOut - 1, sourceFrameCount), sourceFrameCount);
}

function requireBinVideoClip(project: DataRecord, binItemId: string): DataRecord {
	const clip = binVideoClips(project).find((candidate) => (
		String(candidate.binItemId ?? candidate.id) === binItemId || String(candidate.id) === binItemId
	));
	if (!clip) throw new ReferenceError(`The Project Bin has no video item ${binItemId}.`);
	return clip;
}

function binVideoClips(project: DataRecord): DataRecord[] {
	const bin = isRecord(project.projectBin) ? arrayOf(project.projectBin.clips) : [];
	return bin.filter((clip) => clip.kind === 'video');
}

function arrayOf(value: unknown): DataRecord[] {
	return Array.isArray(value) ? value.filter(isRecord) : [];
}

function isRecord(value: unknown): value is DataRecord {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
