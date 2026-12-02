/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	clipNeedsTimePitchRender as legacyClipNeedsTimePitchRender,
} from '../../clip-time-pitch-cache.js';
import { hasCoreEditingProjectAuthority } from '../../project-schema-version.ts';
import { clipTimePitchPlaybackProjection } from '../../clip-time-pitch-playback-projection.ts';
import { throwIfAborted } from '../shared/app-helpers.ts';
import { admitTimePitchCacheProject } from './internal/time-pitch-cache-project-admission.ts';
import type { OwnedStateWriteScope } from '../shared/owned-state.ts';
import type { AudioBufferLike } from './source-audio.ts';
import type { ProjectVisualClip, ProjectVisualProject, ProjectVisualSource } from '../document/project-visual-types.ts';
import type { ControllerTransportState } from '../transport/transport-state.ts';
import type {
	EditorControllerLifetime,
	EditorProjectToken,
} from '../shared/lifecycle.ts';

export interface ClipTimePitchCacheEntry extends Readonly<Record<string, unknown>> {
	readonly cacheKey: string;
	readonly sampleRate: number;
	readonly channels?: Float32Array[];
	readonly audioBuffer?: AudioBufferLike;
	readonly stale?: boolean;
	readonly pending?: Promise<ClipTimePitchCacheEntry>;
}

export interface ClipTimePitchCachePort {
	retainClipIds?(clipIds: readonly string[]): void;
	prepareCommittedOutput(
		clip: ProjectVisualClip,
		source: ProjectVisualSource,
		options?: Readonly<{ signal?: AbortSignal | null; projectSampleRate?: number }>,
	): Promise<ClipTimePitchCacheEntry>;
	resolveForPlayback(
		clip: ProjectVisualClip,
		source: ProjectVisualSource,
		options?: Readonly<{ signal?: AbortSignal | null; projectSampleRate?: number; immutableInputs?: boolean }>,
	): Promise<ClipTimePitchCacheEntry>;
	getCommitted?(cacheKey: string): ClipTimePitchCacheEntry | undefined;
	loadCommittedChannels(
		entry: ClipTimePitchCacheEntry,
		options?: Readonly<{ signal?: AbortSignal | null }>,
	): Promise<Float32Array[]>;
	attachAudioBuffer?(cacheKey: string, buffer: AudioBufferLike): void;
}

export interface ClipTimePitchPlaybackState {
	readonly recordingStarting: boolean; readonly recordingAdmissionPending?: boolean;
	readonly recorder: unknown;
}

export type ClipTimePitchPreparationState = Pick<ControllerTransportState,
	'playbackCacheAbort' | 'playbackCacheGeneration' | 'playbackCacheRefreshAbort'
>;
export type ClipTimePitchPreparationWriteScope = OwnedStateWriteScope<
	ClipTimePitchPreparationState,
	ClipTimePitchPreparationState
>;

export interface ClipTimePitchRenderEngine {
	setSourceResolver?(resolver: unknown): void;
	setChunkSources?(sources: ReadonlyMap<string, unknown>): void;
	dispose(): PromiseLike<void> | void;
}

export interface ClipTimePitchPair {
	readonly clip: ProjectVisualClip;
	readonly source: ProjectVisualSource;
}

export interface ClipTimePitchCacheServiceDependencies<
	RenderEngine extends ClipTimePitchRenderEngine = ClipTimePitchRenderEngine,
> {
	readonly lifetime: Pick<EditorControllerLifetime, 'assertActive'>;
	readonly state: ClipTimePitchPlaybackState;
	readonly playbackCacheState: ClipTimePitchPreparationWriteScope;
	readonly cache: ClipTimePitchCachePort;
	readonly sourceResolver: unknown;
	readonly sourceChunkProviders: ReadonlyMap<string, unknown>;
	getProject(): ProjectVisualProject;
	readImmutableProject?(): ProjectVisualProject | null;
	captureProject(projectId: string): EditorProjectToken;
	assertProject(token: EditorProjectToken): void;
	createBufferFromChannels(
		channels: readonly Float32Array[],
		sampleRate: number,
	): Promise<AudioBufferLike>;
	createRenderEngine(options: Readonly<{ sourceResolver: unknown }>): RenderEngine;
	applyProjectToPlaybackEngine(project: ProjectVisualProject): Promise<unknown>;
	getPlaybackState(): string;
	handleError(error: unknown): void;
}

export interface ClipTimePitchCacheService<
	RenderEngine extends ClipTimePitchRenderEngine = ClipTimePitchRenderEngine,
> {
	projectTimePitchPairs(project: ProjectVisualProject | null | undefined): readonly ClipTimePitchPair[];
	projectHasTimePitchClips(project: ProjectVisualProject | null | undefined): boolean;
	createCacheAwareRenderEngine(): RenderEngine;
	disposeRenderEngines(): Promise<void>;
	materializeTimePitchCacheEntry(
		entry: ClipTimePitchCacheEntry,
		signal?: AbortSignal | null,
	): Promise<ClipTimePitchCacheEntry>;
	prepareCommittedTimePitchCaches(
		project: unknown,
		signal?: AbortSignal | null,
		options?: Readonly<{ clipIds: readonly string[] }>,
	): Promise<readonly ClipTimePitchCacheEntry[]>;
	preparePlaybackTimePitchCaches(
		project: ProjectVisualProject,
		signal: AbortSignal,
	): Promise<readonly Promise<ClipTimePitchCacheEntry>[]>;
	beginPlaybackCachePreparation(
		project: unknown,
		options?: Readonly<{ abortController?: AbortController | null; waitForFresh?: boolean }>,
	): Promise<readonly Promise<ClipTimePitchCacheEntry>[]>;
	cancelPlaybackCachePreparation(): boolean;
	isPlaybackCachePreparationPending(): boolean;
	hasPlaybackCachePreparation(): boolean;
}

export function createClipTimePitchCacheService<
	RenderEngine extends ClipTimePitchRenderEngine = ClipTimePitchRenderEngine,
>(
	dependencies: ClipTimePitchCacheServiceDependencies<RenderEngine>,
): Readonly<ClipTimePitchCacheService<RenderEngine>> {
	const renderEngines = new Set<RenderEngine>();
	const inventories = new WeakMap<ProjectVisualProject, readonly ClipTimePitchPair[]>();
	return Object.freeze({
		projectTimePitchPairs,
		projectHasTimePitchClips,
		createCacheAwareRenderEngine,
		disposeRenderEngines,
		materializeTimePitchCacheEntry,
		prepareCommittedTimePitchCaches,
		preparePlaybackTimePitchCaches,
		beginPlaybackCachePreparation,
		cancelPlaybackCachePreparation,
		isPlaybackCachePreparationPending,
		hasPlaybackCachePreparation,
	});

	function projectTimePitchPairs(
		snapshot: ProjectVisualProject | null | undefined,
	): readonly ClipTimePitchPair[] {
		if (!snapshot || !hasCoreEditingProjectAuthority(snapshot)) return Object.freeze([]);
		const existing = inventories.get(snapshot);
		if (existing) return existing;
		const sourceById = new Map<string, ProjectVisualSource>();
		for (const source of snapshot.sources) {
			if (!sourceById.has(source.id)) sourceById.set(source.id, source);
		}
		const pairs: ClipTimePitchPair[] = [];
		for (const clip of snapshot.clips) {
			if (clip.kind === 'video') continue;
			const source = sourceById.get(clip.sourceId);
			if (!source) continue;
			const playbackClip = clipTimePitchPlaybackProjection(snapshot, clip, source);
			if (clipNeedsTimePitchRender(playbackClip)) pairs.push(Object.freeze({ clip: playbackClip, source }));
		}
		const inventory = Object.freeze(pairs);
		if (dependencies.readImmutableProject?.() === snapshot) inventories.set(snapshot, inventory);
		return inventory;
	}

	function projectHasTimePitchClips(
		snapshot: ProjectVisualProject | null | undefined,
	): boolean {
		return projectTimePitchPairs(snapshot).length > 0;
	}

	function createCacheAwareRenderEngine(): RenderEngine {
		dependencies.lifetime.assertActive();
		const renderEngine = dependencies.createRenderEngine({
			sourceResolver: dependencies.sourceResolver,
		});
		const disposeEngine = renderEngine.dispose.bind(renderEngine);
		let disposal: Promise<void> | null = null;
		renderEngine.dispose = () => {
			if (!disposal) {
				try {
					disposal = Promise.resolve(disposeEngine());
				} catch (error) {
					disposal = Promise.reject(error);
				}
				void disposal.then(
					() => { renderEngines.delete(renderEngine); },
					() => {},
				);
			}
			return disposal;
		};
		renderEngines.add(renderEngine);
		renderEngine.setSourceResolver?.(dependencies.sourceResolver);
		renderEngine.setChunkSources?.(dependencies.sourceChunkProviders);
		return renderEngine;
	}

	async function disposeRenderEngines(): Promise<void> {
		const results = await Promise.allSettled(
			Array.from(renderEngines, async (renderEngine) => {
				await renderEngine.dispose();
			}),
		);
		const failures = results.flatMap((result) => (
			result.status === 'rejected' ? [result.reason as unknown] : []
		));
		if (failures.length === 1) throw failures[0];
		if (failures.length > 1) {
			throw new AggregateError(failures, 'Render-engine cleanup failed');
		}
	}

	async function materializeTimePitchCacheEntry(
		entry: ClipTimePitchCacheEntry,
		signal: AbortSignal | null = null,
	): Promise<ClipTimePitchCacheEntry> {
		dependencies.lifetime.assertActive();
		const project = dependencies.getProject();
		const projectToken = dependencies.captureProject(project.id);
		return materializeOwned(entry, signal, projectToken);
	}

	async function materializeOwned(
		entry: ClipTimePitchCacheEntry,
		signal: AbortSignal | null,
		projectToken: EditorProjectToken,
	): Promise<ClipTimePitchCacheEntry> {
		assertOwned(projectToken, signal);
		const committed = dependencies.cache.getCommitted?.(entry.cacheKey) ?? entry;
		if (committed.audioBuffer) return committed;
		const channels = committed.channels ?? await dependencies.cache.loadCommittedChannels(
			committed,
			{ signal },
		);
		assertOwned(projectToken, signal);
		const buffer = await dependencies.createBufferFromChannels(channels, committed.sampleRate);
		assertOwned(projectToken, signal);
		dependencies.cache.attachAudioBuffer?.(committed.cacheKey, buffer);
		return dependencies.cache.getCommitted?.(committed.cacheKey) ?? {
			...committed,
			audioBuffer: buffer,
		};
	}

	async function prepareCommittedTimePitchCaches(
		input: unknown,
		signal: AbortSignal | null = null,
		options?: Readonly<{ clipIds: readonly string[] }>,
	): Promise<readonly ClipTimePitchCacheEntry[]> {
		dependencies.lifetime.assertActive();
		const snapshot = admitTimePitchCacheProject(input);
		const projectToken = dependencies.captureProject(snapshot.id);
		// A render draft may omit other live clips. Document/session retention,
		// rather than its temporary inventory, owns retirement of their caches.
		const entries: ClipTimePitchCacheEntry[] = [];
		const requestedIds = options ? new Set(options.clipIds) : null;
		for (const { clip, source } of projectTimePitchPairs(snapshot)) {
			if (requestedIds && !requestedIds.has(clip.id)) continue;
			assertOwned(projectToken, signal);
			const entry = await dependencies.cache.prepareCommittedOutput(clip, source, { signal, projectSampleRate: typeof snapshot.sampleRate === 'number' ? snapshot.sampleRate : undefined });
			assertOwned(projectToken, signal);
			entries.push(await materializeOwned(entry, signal, projectToken));
		}
		return Object.freeze(entries);
	}

	async function preparePlaybackTimePitchCaches(
		snapshot: ProjectVisualProject,
		signal: AbortSignal,
	): Promise<readonly Promise<ClipTimePitchCacheEntry>[]> {
		dependencies.lifetime.assertActive();
		const projectToken = dependencies.captureProject(snapshot.id);
		return preparePlaybackOwned(snapshot, signal, projectToken);
	}

	async function preparePlaybackOwned(
		snapshot: ProjectVisualProject,
		signal: AbortSignal,
		projectToken: EditorProjectToken,
	): Promise<readonly Promise<ClipTimePitchCacheEntry>[]> {
		// The incoming snapshot can omit clips that the active graph or history
		// still uses. Document/session retention owns their cache retirement.
		const refreshes: Promise<ClipTimePitchCacheEntry>[] = [];
		const immutableInputs = dependencies.readImmutableProject?.() === snapshot;
		for (const { clip, source } of projectTimePitchPairs(snapshot)) {
			assertOwned(projectToken, signal);
			const resolved = await dependencies.cache.resolveForPlayback(clip, source, { signal, immutableInputs, projectSampleRate: typeof snapshot.sampleRate === 'number' ? snapshot.sampleRate : undefined });
			assertOwned(projectToken, signal);
			await materializeOwned(resolved, signal, projectToken);
			if (resolved.stale && resolved.pending) {
				const refresh = resolved.pending.then((entry) => (
					materializeOwned(entry, signal, projectToken)
				));
				// The caller only observes refreshes this loop returns, so a later
				// iteration that throws would orphan the ones already queued.
				refresh.catch(() => undefined);
				refreshes.push(refresh);
			}
		}
		return Object.freeze(refreshes);
	}

	async function beginPlaybackCachePreparation(
		input: unknown,
		options: Readonly<{ abortController?: AbortController | null; waitForFresh?: boolean }> = {},
	): Promise<readonly Promise<ClipTimePitchCacheEntry>[]> {
		dependencies.lifetime.assertActive();
		const snapshot = admitTimePitchCacheProject(input);
		cancelPlaybackCachePreparation();
		const abort = options.abortController ?? new AbortController();
		const generation = ++dependencies.playbackCacheState.playbackCacheGeneration;
		const projectToken = dependencies.captureProject(snapshot.id);
		dependencies.playbackCacheState.playbackCacheAbort = abort;
		let refreshes: readonly Promise<ClipTimePitchCacheEntry>[] = [];
		let background = false;
		try {
			refreshes = await preparePlaybackOwned(snapshot, abort.signal, projectToken);
			assertOwned(projectToken, abort.signal);
			if (options.waitForFresh) {
				await Promise.all(refreshes);
				assertPreparationOwned(snapshot, projectToken, generation, abort.signal);
			} else if (refreshes.length) {
				background = true;
				if (generation === dependencies.playbackCacheState.playbackCacheGeneration) {
					dependencies.playbackCacheState.playbackCacheAbort = null;
					dependencies.playbackCacheState.playbackCacheRefreshAbort = abort;
				}
				void Promise.all(refreshes)
					.then(async () => {
						assertPreparationOwned(snapshot, projectToken, generation, abort.signal);
						if (!dependencies.state.recorder
							&& !(dependencies.state.recordingStarting || dependencies.state.recordingAdmissionPending)
							&& dependencies.getPlaybackState() === 'playing') {
							await dependencies.applyProjectToPlaybackEngine(dependencies.getProject());
							assertPreparationOwned(snapshot, projectToken, generation, abort.signal);
						}
					})
					.catch(handlePlaybackCacheError)
					.finally(() => {
						if (generation === dependencies.playbackCacheState.playbackCacheGeneration) {
							dependencies.playbackCacheState.playbackCacheRefreshAbort = null;
						}
					});
			}
			return refreshes;
		} finally {
			if (!background && generation === dependencies.playbackCacheState.playbackCacheGeneration) {
				dependencies.playbackCacheState.playbackCacheAbort = null;
			}
		}
	}

	function cancelPlaybackCachePreparation(): boolean {
		dependencies.playbackCacheState.playbackCacheGeneration += 1;
		const active = dependencies.playbackCacheState.playbackCacheAbort
			?? dependencies.playbackCacheState.playbackCacheRefreshAbort;
		active?.abort(new DOMException('Playback cache preparation was cancelled.', 'AbortError'));
		dependencies.playbackCacheState.playbackCacheAbort = null;
		dependencies.playbackCacheState.playbackCacheRefreshAbort = null;
		return active !== null;
	}

	function isPlaybackCachePreparationPending(): boolean {
		return dependencies.playbackCacheState.playbackCacheAbort !== null;
	}

	function hasPlaybackCachePreparation(): boolean {
		return isPlaybackCachePreparationPending() || dependencies.playbackCacheState.playbackCacheRefreshAbort !== null;
	}

	function assertOwned(projectToken: EditorProjectToken, signal: AbortSignal | null): void {
		throwIfAborted(signal);
		dependencies.lifetime.assertActive();
		dependencies.assertProject(projectToken);
	}

	function assertPreparationOwned(
		snapshot: ProjectVisualProject,
		projectToken: EditorProjectToken,
		generation: number,
		signal: AbortSignal,
	): void {
		assertOwned(projectToken, signal);
		if (generation !== dependencies.playbackCacheState.playbackCacheGeneration
			|| dependencies.getProject() !== snapshot) {
			throw new DOMException('Playback cache preparation was superseded.', 'AbortError');
		}
	}

	function handlePlaybackCacheError(error: unknown): void {
		if (!isAbortError(error)) dependencies.handleError(error);
	}
}

function clipNeedsTimePitchRender(clip: ProjectVisualClip): boolean {
	return (legacyClipNeedsTimePitchRender as (clip: ProjectVisualClip) => boolean)(clip);
}

function isAbortError(error: unknown): boolean {
	return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError';
}
