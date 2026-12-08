/* SPDX-License-Identifier: AGPL-3.0-only */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

import {
	normalizeVideoMotionAnalysisReferenceV1,
	normalizeVideoProcessorStackV1,
	type VideoMotionAnalysisReferenceV1,
	type VideoProcessorStackV1,
} from '../common/editor/video-motion-model-v27.ts';
import { videoMotionAnalysisSettingsMatchV1 } from '../common/editor/video-motion-analysis-body-v1.ts';
import type {
	VideoMotionAnalysisFrameStreamV1,
	VideoMotionAnalysisFrameV1,
	VideoMotionAnalysisProgressV1,
	VideoMotionAnalysisResultV1,
} from '../common/editor/video-motion-analysis-v27.ts';
import {
	snapshotFramescaperOwnedFinishingCommandFinishing,
} from './editor-project-finishing-finishing-command.ts';
import { assertFramescaperProjectIdentity } from './editor-project-identity.ts';

export type FramescaperMotionAnalysisProgress = FramescaperMotionAnalysisProgressFinishing;
export type FramescaperMotionAnalysisTarget = FramescaperMotionAnalysisTargetFinishing;
export const framescaperMotionAnalysisActionsFor = framescaperMotionAnalysisActionsFinishingFor;

export type FramescaperMotionAnalysisPhaseFinishing = 'decoding' | 'tracking' | 'publishing' | 'complete';

export interface FramescaperMotionAnalysisProgressFinishing {
	readonly phase: FramescaperMotionAnalysisPhaseFinishing;
	readonly completed: number;
	readonly total: number;
	readonly unmatchedPairs?: number;
}

export interface FramescaperMotionAnalysisTargetFinishing {
	readonly stackId: string;
	readonly sourceId: string;
	readonly sourceName: string;
	readonly startFrame: number;
	readonly endFrame: number;
	readonly analysisId: string;
	readonly freshness: 'missing' | 'current' | 'stale';
	readonly reference?: VideoMotionAnalysisReferenceV1;
	readonly trackingConflict?: true;
}

export interface FramescaperMotionAnalysisFrameRequestFinishing {
	readonly projectId: string;
	readonly source: Readonly<Record<string, unknown>>;
	readonly startFrame: number;
	readonly endFrame: number;
	readonly signal?: AbortSignal;
	readonly onProgress: (progress: FramescaperMotionAnalysisProgressFinishing) => void;
}

export type FramescaperMotionAnalysisFrameProviderFinishing = (
	request: FramescaperMotionAnalysisFrameRequestFinishing,
) => PromiseLike<readonly VideoMotionAnalysisFrameV1[] | VideoMotionAnalysisFrameStreamV1>
	| readonly VideoMotionAnalysisFrameV1[] | VideoMotionAnalysisFrameStreamV1;

interface MotionAnalysisOwnerFinishing {
	readonly project: unknown;
	readonly actions: Readonly<{
		readonly edit: Readonly<{ commit(command: unknown): PromiseLike<unknown> | unknown }>;
	}>;
}

interface MotionAnalysisStoreFinishing {
	getMediaAssetMetadata(key: string): PromiseLike<Readonly<Record<string, unknown>> | null>;
	beginMediaAssetWrite(
		key: string,
		metadata: Readonly<Record<string, unknown>>,
		options: Readonly<{
			readonly expectedBytes: number;
			readonly expectedSha256: string;
			readonly signal?: AbortSignal;
		}>,
	): PromiseLike<MotionAnalysisWriterFinishing>;
}

interface MotionAnalysisWriterFinishing {
	readonly maximumChunkBytes: number;
	readonly bytesWritten: number;
	write(
		bytes: Uint8Array,
		options?: Readonly<{ readonly signal?: AbortSignal }>,
	): PromiseLike<void>;
	commitOwned(options?: Readonly<{ readonly signal?: AbortSignal }>): PromiseLike<MotionAnalysisPublicationFinishing>;
	abort(): PromiseLike<void>;
}

interface MotionAnalysisPublicationFinishing {
	readonly metadata: Readonly<Record<string, unknown>>;
	discardIfCurrent(): PromiseLike<boolean>;
}

export interface FramescaperMotionAnalysisActionsFinishing {
	targets(): readonly FramescaperMotionAnalysisTargetFinishing[];
	checkBody(reference: VideoMotionAnalysisReferenceV1): Promise<'available' | 'missing' | 'invalid'>;
	analyze(request: Readonly<{
		readonly processorStackId: string;
		readonly startFrame: number;
		readonly endFrame: number;
		readonly signal?: AbortSignal;
		readonly onProgress?: (progress: FramescaperMotionAnalysisProgressFinishing) => void;
	}>): Promise<VideoMotionAnalysisReferenceV1>;
}

export const MAXIMUM_FRAMESCAPER_MOTION_ANALYSIS_FRAMES = 4_096;
const RUNTIMES = new WeakMap<object, FramescaperMotionAnalysisActionsFinishing>();

export function createFramescaperMotionAnalysisActionsFinishing(options: Readonly<{
	readonly owner: MotionAnalysisOwnerFinishing;
	readonly store: MotionAnalysisStoreFinishing;
	readonly frameProvider: FramescaperMotionAnalysisFrameProviderFinishing;
}>): FramescaperMotionAnalysisActionsFinishing {
	if (!options.owner || typeof options.owner !== 'object'
		|| typeof options.owner.actions?.edit?.commit !== 'function') {
		throw new TypeError('Selected finishing motion analysis requires a controller owner.');
	}
	if (!options.store || typeof options.store.getMediaAssetMetadata !== 'function'
		|| typeof options.store.beginMediaAssetWrite !== 'function') {
		throw new TypeError('Selected finishing motion analysis requires an exact asset store.');
	}
	if (typeof options.frameProvider !== 'function') {
		throw new TypeError('Selected finishing motion analysis requires a frame provider.');
	}
	let active = false;
	const runtime: FramescaperMotionAnalysisActionsFinishing = Object.freeze({
		targets: () => targets(options.owner.project),
		checkBody: async (reference: VideoMotionAnalysisReferenceV1) => {
			const metadata = await options.store.getMediaAssetMetadata(reference.storageKey);
			if (metadata === null) return 'missing' as const;
			try {
				assertExistingBody(metadata, reference);
				return 'available' as const;
			} catch { return 'invalid' as const; }
		},
		analyze: async (request: Parameters<FramescaperMotionAnalysisActionsFinishing['analyze']>[0]) => {
			if (active) throw new Error('A selected finishing motion analysis is already running.');
			active = true;
			try {
				return await executeAnalysis(options, request);
			} finally {
				active = false;
			}
		},
	});
	return runtime;
}

export function bindFramescaperMotionAnalysisActionsFinishing(
	owner: object,
	runtime: FramescaperMotionAnalysisActionsFinishing,
): void {
	if (!owner || typeof owner !== 'object') throw new TypeError('A finishing motion-analysis owner is required.');
	RUNTIMES.set(owner, runtime);
}

export function framescaperMotionAnalysisActionsFinishingFor(
	owner: unknown,
): FramescaperMotionAnalysisActionsFinishing | null {
	return owner && (typeof owner === 'object' || typeof owner === 'function')
		? RUNTIMES.get(owner as object) ?? null : null;
}

async function executeAnalysis(
	options: Readonly<{
		readonly owner: MotionAnalysisOwnerFinishing;
		readonly store: MotionAnalysisStoreFinishing;
		readonly frameProvider: FramescaperMotionAnalysisFrameProviderFinishing;
	}>,
	request: Readonly<{
		readonly processorStackId: string;
		readonly startFrame: number;
		readonly endFrame: number;
		readonly signal?: AbortSignal;
		readonly onProgress?: (progress: FramescaperMotionAnalysisProgressFinishing) => void;
	}>,
): Promise<VideoMotionAnalysisReferenceV1> {
	throwIfAborted(request.signal);
	const initial = projectRecord(options.owner.project);
	const projectId = stableId(initial.id, 'finishing project ID');
	const stack = stackById(initial, request.processorStackId);
	if (enabledTrackers(stack) !== 1) throw new RangeError('Motion analysis requires exactly one enabled tracking processor.');
	const source = sourceById(initial, stack.sourceId);
	const range = analysisRange(request.startFrame, request.endFrame, source);
	const existing = analysisForStack(initial, stack);
	const analysisId = existing?.id ?? newAnalysisId(stack.id);
	const onProgress = (value: FramescaperMotionAnalysisProgressFinishing): void => {
		try { request.onProgress?.(Object.freeze({ ...value })); }
		catch { /* Progress observers cannot own analysis or publication. */ }
	};
	onProgress({ phase: 'decoding', completed: 0, total: range.endFrame - range.startFrame });
	const frames = await options.frameProvider({
		projectId, source,
		...range,
		...(request.signal ? { signal: request.signal } : {}),
		onProgress,
	});
	throwIfAborted(request.signal);
	assertCurrent(options.owner.project, projectId, source, stack, existing);
	const analysisModule = await import('../common/editor/video-motion-analysis-v27.ts');
	const result = await analysisModule.analyzeVideoMotionV1({
		analysisId,
		inputSha256: digest(source.contentSha256, 'finishing motion-analysis source digest'),
		processorStack: stack,
		frames,
		...(request.signal ? { signal: request.signal } : {}),
		onProgress: (value: VideoMotionAnalysisProgressV1) => {
			onProgress({ phase: value.phase, completed: value.completed, total: value.total });
		},
	});
	throwIfAborted(request.signal);
	assertCurrent(options.owner.project, projectId, source, stack, existing);
	return publishAnalysis(options, result, existing, source, stack, projectId, request.signal, onProgress);
}

async function publishAnalysis(
	options: Readonly<{ readonly owner: MotionAnalysisOwnerFinishing; readonly store: MotionAnalysisStoreFinishing }>,
	result: VideoMotionAnalysisResultV1,
	existing: VideoMotionAnalysisReferenceV1 | null,
	expectedSource: Readonly<Record<string, unknown>>,
	expectedStack: VideoProcessorStackV1,
	projectId: string,
	signal: AbortSignal | undefined,
	onProgress: (progress: FramescaperMotionAnalysisProgressFinishing) => void,
): Promise<VideoMotionAnalysisReferenceV1> {
	onProgress({ phase: 'publishing', completed: 0, total: 1 });
	const priorBody = await options.store.getMediaAssetMetadata(result.reference.storageKey);
	throwIfAborted(signal);
	const unmatchedPairs = result.body.transforms.filter(({ transform }) => transform.inlierCount < 2).length;
	const complete = { phase: 'complete' as const, completed: 1, total: 1, unmatchedPairs };
	let created: MotionAnalysisPublicationFinishing | null = null;
	if (priorBody === null) {
		created = await writeAnalysisBody(options.store, result, signal);
	} else {
		assertExistingBody(priorBody, result.reference);
	}
	try {
		throwIfAborted(signal);
		assertCurrent(options.owner.project, projectId, expectedSource, expectedStack, existing);
		if (JSON.stringify(existing) === JSON.stringify(result.reference)) {
			onProgress(complete);
			return result.reference;
		}
		const command = snapshotFramescaperOwnedFinishingCommandFinishing({
			type: 'video-motion-analysis/set',
			motionAnalysisId: result.reference.id,
			expectedMotionAnalysis: existing,
			motionAnalysis: result.reference,
		});
		await options.owner.actions.edit.commit(command);
		onProgress(complete);
		return result.reference;
	} catch (error) {
		if (created) {
			try { await created.discardIfCurrent(); }
			catch (cleanupError) {
				throw new AggregateError(
					[error, cleanupError],
					'Motion-analysis publication and body rollback both failed.',
					{ cause: error },
				);
			}
		}
		throw error;
	}
}

async function writeAnalysisBody(
	store: MotionAnalysisStoreFinishing,
	result: VideoMotionAnalysisResultV1,
	signal: AbortSignal | undefined,
): Promise<MotionAnalysisPublicationFinishing> {
	const options = signal ? { signal } : {};
	const writer = await store.beginMediaAssetWrite(
		result.reference.storageKey,
		{
			name: `${result.reference.id}.motion.json`,
			mimeType: 'application/vnd.framescaper.motion-analysis+json',
			sha256: result.reference.sha256,
		},
		{
			expectedBytes: result.reference.byteLength,
			expectedSha256: result.reference.sha256,
			...(signal ? { signal } : {}),
		},
	);
	let publication: MotionAnalysisPublicationFinishing | null = null;
	try {
		const maximumChunkBytes = positiveInteger(
			writer.maximumChunkBytes,
			'Motion-analysis storage chunk limit',
		);
		if (writer.bytesWritten !== 0) throw new Error('A new motion-analysis writer is not empty.');
		for (let offset = 0; offset < result.bytes.byteLength; offset += maximumChunkBytes) {
			throwIfAborted(signal);
			await writer.write(result.bytes.subarray(offset, offset + maximumChunkBytes), options);
		}
		throwIfAborted(signal);
		publication = await writer.commitOwned(options);
		assertExistingBody(publication.metadata, result.reference);
		return publication;
	} catch (error) {
		try {
			if (publication) await publication.discardIfCurrent();
			else await writer.abort();
		} catch (cleanupError) {
			throw new AggregateError(
				[error, cleanupError],
				'Motion-analysis body staging and cleanup both failed.',
				{ cause: error },
			);
		}
		throw error;
	}
}

function targets(value: unknown): readonly FramescaperMotionAnalysisTargetFinishing[] {
	const project = projectRecord(value);
	const sources = new Map(records(project.sources, 'finishing motion-analysis sources').map((source) => [source.id, source]));
	const analyses = new Map(records(project.videoMotionAnalyses, 'finishing motion analyses')
		.map(normalizeVideoMotionAnalysisReferenceV1).map((reference) => [reference.processorStackId, reference]));
	return Object.freeze(records(project.videoProcessorStacks, 'finishing processor stacks').flatMap((value) => {
		let stack: VideoProcessorStackV1;
		try { stack = normalizeVideoProcessorStackV1(value); } catch { return []; }
		const trackers = enabledTrackers(stack);
		if (trackers === 0) return [];
		const source = sources.get(stack.sourceId);
		if (!source || source.kind !== 'video') return [];
		const sourceEndFrame = positiveInteger(source.sourceFrameCount, 'finishing video source frame count');
		const candidate = analyses.get(stack.id);
		const existing = candidate?.sourceId === stack.sourceId ? candidate : null;
		const restoreRange = existing !== null && analysisRangeIssue(existing.startFrame, existing.endFrame, sourceEndFrame) === null;
		return [Object.freeze({
			stackId: stack.id,
			sourceId: stack.sourceId,
			sourceName: typeof source.name === 'string' && source.name ? source.name : stack.sourceId,
			startFrame: restoreRange ? existing.startFrame : 0,
			endFrame: restoreRange ? existing.endFrame : Math.min(sourceEndFrame, MAXIMUM_FRAMESCAPER_MOTION_ANALYSIS_FRAMES),
			analysisId: existing?.id ?? newAnalysisId(stack.id),
			freshness: analysisFreshness(existing, source, stack),
			...(existing ? { reference: existing } : {}),
			...(trackers > 1 ? { trackingConflict: true as const } : {}),
		})];
	}));
}

function analysisFreshness(
	analysis: VideoMotionAnalysisReferenceV1 | null,
	source: Readonly<Record<string, unknown>>,
	stack: VideoProcessorStackV1,
): 'missing' | 'current' | 'stale' {
	if (analysis === null) return 'missing';
	return analysis.inputSha256 === source.contentSha256 && videoMotionAnalysisSettingsMatchV1(analysis.settingsSha256, stack)
		? 'current' : 'stale';
}

function assertCurrent(
	projectValue: unknown,
	projectId: string,
	source: Readonly<Record<string, unknown>>,
	stack: VideoProcessorStackV1,
	expectedAnalysis: VideoMotionAnalysisReferenceV1 | null,
): void {
	const project = projectRecord(projectValue);
	if (project.id !== projectId) throw new DOMException('The motion-analysis project changed before publication.', 'AbortError');
	const currentSource = sourceById(project, stack.sourceId);
	const currentStack = stackById(project, stack.id);
	const currentAnalysis = analysisForStack(project, stack);
	if (digest(currentSource.contentSha256, 'finishing motion-analysis source digest')
		!== digest(source.contentSha256, 'finishing motion-analysis source digest')
		|| JSON.stringify(currentStack) !== JSON.stringify(stack)
		|| JSON.stringify(currentAnalysis) !== JSON.stringify(expectedAnalysis)) {
		throw new Error('The selected finishing motion-analysis source, settings, or reference changed before publication.');
	}
}

function analysisForStack(
	project: Readonly<Record<string, unknown>>,
	stack: VideoProcessorStackV1,
): VideoMotionAnalysisReferenceV1 | null {
	const matches = records(project.videoMotionAnalyses, 'finishing motion analyses')
		.map(normalizeVideoMotionAnalysisReferenceV1)
		.filter((analysis) => analysis.sourceId === stack.sourceId && analysis.processorStackId === stack.id);
	if (matches.length > 1) throw new Error('A finishing processor stack has multiple motion analyses.');
	return matches[0] ?? null;
}

function stackById(project: Readonly<Record<string, unknown>>, stackId: string): VideoProcessorStackV1 {
	const id = stableId(stackId, 'finishing processor stack ID');
	const value = records(project.videoProcessorStacks, 'finishing processor stacks').find((item) => item.id === id);
	if (!value) throw new ReferenceError(`finishing processor stack ${id} is unavailable.`);
	return normalizeVideoProcessorStackV1(value);
}

function sourceById(
	project: Readonly<Record<string, unknown>>,
	sourceId: string,
): Readonly<Record<string, unknown>> {
	const value = records(project.sources, 'finishing motion-analysis sources').find(({ id }) => id === sourceId);
	if (!value || value.kind !== 'video') throw new ReferenceError(`finishing video source ${sourceId} is unavailable.`);
	return structuredClone(value);
}

function analysisRange(startValue: number, endValue: number, source: Readonly<Record<string, unknown>>) {
	const startFrame = nonNegativeInteger(startValue, 'Motion-analysis start frame');
	const endFrame = positiveInteger(endValue, 'Motion-analysis end frame');
	const sourceEnd = positiveInteger(source.sourceFrameCount, 'finishing video source frame count');
	const issue = analysisRangeIssue(startFrame, endFrame, sourceEnd);
	if (issue === 'short' || issue === 'outside') {
		throw new RangeError('The motion-analysis range requires at least two contained source frames.');
	}
	if (issue === 'long') {
		throw new RangeError(`A selected finishing motion-analysis run is limited to ${String(MAXIMUM_FRAMESCAPER_MOTION_ANALYSIS_FRAMES)} frames.`);
	}
	return Object.freeze({ startFrame, endFrame });
}

export function analysisRangeIssue(startFrame: number, endFrame: number, sourceEnd: number): 'short' | 'long' | 'outside' | null {
	if (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame) || startFrame < 0 || endFrame > sourceEnd) return 'outside';
	if (endFrame - startFrame < 2) return 'short';
	if (endFrame - startFrame > MAXIMUM_FRAMESCAPER_MOTION_ANALYSIS_FRAMES) return 'long';
	return null;
}

function assertExistingBody(
	metadata: Readonly<Record<string, unknown>>,
	reference: VideoMotionAnalysisReferenceV1,
): void {
	const size = metadata.size ?? metadata.byteLength;
	if (size !== reference.byteLength || metadata.sha256 !== reference.sha256) {
		throw new Error('The existing digest-addressed motion-analysis body is corrupt or conflicting.');
	}
}

function enabledTrackers(stack: VideoProcessorStackV1): number {
	return stack.processors.filter(({ kind, enabled }) => kind === 'tracking' && enabled).length;
}

function newAnalysisId(stackId: string): string {
	if (stackId.length <= 119) return `analysis:${stackId}`;
	return `analysis-hash:${bytesToHex(sha256(new TextEncoder().encode(stackId)))}`;
}

function projectRecord(value: unknown): Readonly<Record<string, unknown>> {
	assertFramescaperProjectIdentity(value);
	const project = record(value, 'Selected finishing motion-analysis project');
	return project;
}

function records(value: unknown, name: string): Readonly<Record<string, unknown>>[] {
	if (!Array.isArray(value)) throw new TypeError(`${name} must be an array.`);
	return value.map((item) => record(item, name));
}

function record(value: unknown, name: string): Readonly<Record<string, unknown>> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${name} must be an object.`);
	return value as Readonly<Record<string, unknown>>;
}

function stableId(value: unknown, name: string): string {
	if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value)) {
		throw new TypeError(`${name} is invalid.`);
	}
	return value;
}

function digest(value: unknown, name: string): string {
	if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) throw new TypeError(`${name} is invalid.`);
	return value;
}

function nonNegativeInteger(value: unknown, name: string): number {
	if (!Number.isSafeInteger(value) || Number(value) < 0) throw new RangeError(`${name} must be non-negative.`);
	return Number(value);
}

function positiveInteger(value: unknown, name: string): number {
	const result = nonNegativeInteger(value, name);
	if (result < 1) throw new RangeError(`${name} must be positive.`);
	return result;
}

function throwIfAborted(signal?: AbortSignal): void {
	if (!signal?.aborted) return;
	throw signal.reason ?? new DOMException('Motion analysis was cancelled.', 'AbortError');
}
