/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAssistanceAssetReferenceV1, type AssistanceTranscriptAssetReferenceV1 } from '../common/editor/assistance/assistance-asset-reference-v1.ts';
import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import { serializeScapeProjectDocument } from '../common/editor/scape-project-document.ts';
import { PcmStorageCorruptionError } from '../common/editor/wavpack/pcm.js';
import { isSoundscaperRecoveryBlockedFailure } from './editor-project-recovery-evidence.ts';
import type { SoundscaperProjectRecoveryStore } from './editor-project-recovery-types.ts';
import { createDigest as createScapeDigest, hex as scapeHex } from '../common/media/bytes.ts';
import type { SourcePcmChunk } from '../common/editor/storage/source-read-repository.ts';
import { LinkedOriginalContentUnavailableError } from '../common/editor/storage/linked-original-content-unavailable-error.ts';
import { LinkedOriginalRegistryUnavailableError } from '../common/editor/storage/linked-original-registry-unavailable.ts';
import { OWNED_SOURCE_PCM_MAXIMUM_DEPENDENCY_COUNT } from '../common/editor/storage/owned-source-pcm-read-session.ts';
import { SAMPLE_BLOCK_SOURCE_STORAGE } from '../common/editor/storage/sample-block-source.ts';
import { createSoundscaperNativePluginState, type SoundscaperNativePluginStateBody } from './editor-native-plugin-state.ts';
import { createLegacyRecoveryModelWaveLookup, createRecoveryModelWaveVerifier } from './editor-project-recovery-model-wave.ts';

import {
	repairSoundscaperRecoveryVideoPreviewKeys, repairSoundscaperRecoveryVideoTimecode, soundscaperRecoveryVideoAvailable,
	type SoundscaperRecoveryVideoEvidence,
	type SoundscaperRecoveryVideoStore,
} from './editor-project-recovery-video.ts';

type MediaReadStore = Pick<SoundscaperProjectRecoveryStore, 'readSourceChunks' | 'getSourceMetadata'> & SoundscaperRecoveryVideoStore;
type SourceAdmission = (path: string, update: (draft: Record<string, unknown>) => void, relationships: false, reportFailure: boolean) => boolean;
export interface SoundscaperRecoveryAudioSourceRepair {
	readonly kind?: 'audio';
	readonly frameCount?: number;
}
interface RecoveryMediaVerification {
	readonly video?: SoundscaperRecoveryVideoEvidence;
	readonly audioSourceRepairs?: Map<string, SoundscaperRecoveryAudioSourceRepair>;
}
const NATIVE_LITTLE_ENDIAN = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1;

export function createNativeBodyKindRepair(items: readonly unknown[],
	evidence: { hasVerifiedNativePluginStateBody?(body: Readonly<SoundscaperNativePluginStateBody>): boolean },
) {
	let byInstanceId: ReadonlyMap<unknown, { readonly state: Record<string, unknown> } | null> | undefined;
	return (item: unknown): Record<string, unknown> | null => {
		const state = record(item);
		const body = record(state?.stateBody);
		if (typeof state?.instanceId !== 'string' || !body || Object.hasOwn(body, 'kind')) return null;
		byInstanceId ??= exactRecordIdIndex(items.map(record).flatMap(row => row ? [{ id: row.instanceId, state: row }] : []));
		if (byInstanceId.get(state.instanceId)?.state !== state) return null;
		const candidate = { ...state, stateBody: { ...body, kind: 'native-plugin-state' } };
		try {
			const admitted = createSoundscaperNativePluginState(candidate);
			return evidence.hasVerifiedNativePluginStateBody?.(admitted.stateBody) ? candidate : null;
		} catch { return null; }
	};
}

export function repairAudioTranscriptTiming(reference: Record<string, unknown>,
	evidence: { hasVerifiedAudioTranscript?(reference: Readonly<AssistanceTranscriptAssetReferenceV1>): boolean },
): Record<string, unknown> | null {
	const candidate = { ...reference, sourceVideoTimingSha256: null };
	try {
		const admitted = createAssistanceAssetReferenceV1(candidate);
		return admitted.kind === 'transcript-v1' && evidence.hasVerifiedAudioTranscript?.(admitted) ? candidate : null;
	} catch { return null; }
}

/** Restore verified source rows in saved order, splitting damaged runs before trying individual repairs. */
export function restoreSoundscaperRecoverySources(sources: readonly unknown[], slots: readonly number[], attempt: SourceAdmission,
	note: (path: string, reason: string) => void, hasVerifiedAudio: (id: string) => boolean, verifiedVideoOriginals?: ReadonlySet<string>,
): void {
	if (sources.length > 1 && attempt('sources', draft => { draft.sources = sources; }, false, false)) return;
	const append = (path: string, additions: readonly unknown[], reportFailure: boolean): boolean => attempt(path, draft => {
		draft.sources = [...draft.sources as readonly unknown[], ...additions];
	}, false, reportFailure);
	restoreRange(0, sources.length, false);

	function restoreRange(start: number, end: number, tryBatch = true): void {
		if (end - start <= 8) {
			for (let index = start; index < end; index += 1) restoreSource(index);
			return;
		}
		if (tryBatch && append('sources', sources.slice(start, end), false)) return;
		const middle = start + Math.floor((end - start) / 2);
		restoreRange(start, middle);
		restoreRange(middle, end);
	}

	function restoreSource(index: number): void {
		const source = sources[index];
		const path = `sources[${String(slots[index])}]`;
		const candidate = record(source);
		// Library reads and archive import use the source ID for verified audio without a saved key.
		if (candidate?.kind === 'audio' && typeof candidate.id === 'string' && !Object.hasOwn(candidate, 'storageKey')
			&& typeof candidate.contentSha256 === 'string' && hasVerifiedAudio(candidate.id)
			&& append(path, [{ ...candidate, storageKey: candidate.id }], false)) {
			note(`${path}.storageKey`, 'Restored the missing storage key for verified audio.');
			return;
		}
		const verified = candidate?.kind === 'video' && typeof candidate.id === 'string'
			&& (verifiedVideoOriginals?.has(candidate.id) ?? typeof candidate.contentSha256 === 'string');
		const timecode = verified ? repairSoundscaperRecoveryVideoTimecode(candidate) : null;
		const preview = verified ? repairSoundscaperRecoveryVideoPreviewKeys(timecode ?? candidate) : null;
		const withPreview = preview?.source ?? timecode;
		// Both recovery readers use the source ID for an original that lacks a saved storage key.
		const restoreStorageKey = verified && !Object.hasOwn(candidate, 'storageKey') && typeof candidate.contentSha256 === 'string';
		const repaired = restoreStorageKey ? { ...(withPreview ?? candidate), storageKey: candidate.id } : withPreview;
		if (repaired && append(path, [repaired], false)) {
			if (restoreStorageKey) note(`${path}.storageKey`, 'Restored the missing storage key for verified video.');
			if (timecode) note(`${path}.characteristics.startTimecode`, 'Cleared an invalid source start timecode.');
			for (const key of preview?.cleared ?? []) note(`${path}.${key}`, 'Cleared a missing or invalid video preview storage key.');
			return;
		}
		append(path, [source], true);
	}
}

/** Read canonical PCM and original video. Only confirmed missing/corrupt media may be omitted. */
export async function readSoundscaperRecoveryAvailableMediaSources(
	store: MediaReadStore, project: unknown, availability = new Map<string, boolean>(), evidence: RecoveryMediaVerification = {},
): Promise<ReadonlySet<string>> {
	serializeScapeProjectDocument(project);
	const available = new Set<string>();
	const document = record(project);
	if (!document || !Array.isArray(document.sources)) return available;
	const sources: unknown[] = document.sources;
	const legacyBitDepthFor = createLegacyRecoveryModelWaveLookup(document);
	const { video, audioSourceRepairs } = evidence;
	for (const value of sources) {
		const source = record(value);
		if (!source || typeof source.id !== 'string') continue;
		const missingKind = !Object.hasOwn(source, 'kind');
		const isVideo = source.kind === 'video' || (missingKind && source.timingAsset != null
			&& record(source.timingDecision)?.mode === 'exact');
		const missingAudioKind = missingKind && typeof source.contentSha256 === 'string'
			&& !Object.hasOwn(source, 'sampleFrameCount') && source.timingAsset == null;
		if (source.kind !== 'audio' && !isVideo && !missingAudioKind) continue;
		const storageKey = typeof source.storageKey === 'string' && source.storageKey ? source.storageKey : source.id;
		let cacheKey: string | null = null;
		try {
			if (isVideo) {
				if (await soundscaperRecoveryVideoAvailable(store, document, source, video)) {
					available.add(source.id);
					if (typeof source.contentSha256 === 'string' || video?.managedTimingRepairs?.has(source.id)) {
						video?.verifiedOriginals?.add(source.id);
					}
				}
				continue;
			}
			const legacyWaveBitDepth = missingAudioKind ? null : legacyBitDepthFor(source);
			const metadata = record(await store.getSourceMetadata(storageKey));
			const storedFrameCount = metadata?.frameCount ?? metadata?.frameLength;
			const missingFrameCount = !Object.hasOwn(source, 'frameCount');
			const frameCount = missingFrameCount ? storedFrameCount : source.frameCount;
			// The existing PCM reader interprets legacy metadata without a rate as 48 kHz.
			if (!metadata || (metadata.sampleRate ?? 48_000) !== source.sampleRate
				|| !positiveSafeFrameCount(frameCount) || storedFrameCount !== frameCount
				|| ((missingFrameCount || missingAudioKind) && (metadata.id !== storageKey || typeof source.contentSha256 !== 'string'))
				|| metadata.channelCount !== source.channelCount) {
				throw new PcmStorageCorruptionError('Source PCM metadata differs from its saved geometry.', 'PCM_RECORD_GEOMETRY');
			}
			const audioGeneration = recoveryAudioGeneration(metadata, storageKey);
			if (audioGeneration !== null) {
				cacheKey = JSON.stringify(['audio', storageKey, frameCount, source.channelCount,
					source.sampleRate, source.contentSha256, source.timingAsset, legacyWaveBitDepth, audioGeneration]);
			}
			const previous = cacheKey === null ? undefined : availability.get(cacheKey);
			if (previous === false) continue;
			if (previous === undefined) {
				let frames = 0;
				let nextIndex = 0;
				const digest = typeof source.contentSha256 === 'string' ? createRecoveryPcmDigest() : null;
				const legacyWave = legacyWaveBitDepth === null ? null : await createRecoveryModelWaveVerifier(source, legacyWaveBitDepth);
				for await (const chunk of store.readSourceChunks(storageKey)) {
					if (chunk.index !== nextIndex || chunk.frames < 1 || !Number.isSafeInteger(chunk.frames)
						|| chunk.channels.length !== source.channelCount
						|| chunk.channels.some((channel) => channel.length !== chunk.frames)) {
						throw new PcmStorageCorruptionError('Source PCM geometry is invalid.', 'PCM_RECORD_GEOMETRY');
					}
					frames += chunk.frames;
					if (frames > frameCount) throw new PcmStorageCorruptionError('Source PCM exceeds its saved extent.', 'PCM_RECORD_GEOMETRY');
					digest?.write(chunk);
					legacyWave?.write(chunk.channels);
					nextIndex += 1;
				}
				if (frames !== frameCount) throw new PcmStorageCorruptionError('Source PCM is incomplete.', 'PCM_RECORD_GEOMETRY');
				if (digest && digest.hex() !== source.contentSha256 && !legacyWave?.matches()) {
					throw new PcmStorageCorruptionError('Source PCM does not match its saved digest.', 'PCM_RECORD_DIGEST');
				}
				if (cacheKey !== null) availability.set(cacheKey, true);
			}
			available.add(source.id);
			if (missingAudioKind || missingFrameCount) audioSourceRepairs?.set(source.id, {
				...(missingAudioKind ? { kind: 'audio' } : {}),
				...(missingFrameCount ? { frameCount } : {}),
			});
		} catch (error) {
			const unavailable = unavailableReadFailure(error);
			if (unavailable) throw unavailable;
			if (!isConfirmedMediaDamage(error)
				&& (isVideo || !await isConfirmedPcmDependencyDamage(store, storageKey, error))) throw error;
			if (cacheKey !== null) availability.set(cacheKey, false);
		}
	}
	return available;
}

export function restoreVerifiedRecoveryAudioSourceFields(source: Record<string, unknown>, repair: SoundscaperRecoveryAudioSourceRepair,
	note: (field: string, reason: string) => void,
): void {
	if (repair.kind === 'audio' && !Object.hasOwn(source, 'kind')) {
		source.kind = 'audio';
		note('kind', 'Restored the missing audio source kind from verified PCM.');
	}
	if (source.kind === 'audio' && repair.frameCount !== undefined && !Object.hasOwn(source, 'frameCount')) {
		source.frameCount = repair.frameCount;
		note('frameCount', 'Restored the missing audio frame count from verified PCM packets.');
	}
}

async function isConfirmedPcmDependencyDamage(store: Pick<MediaReadStore, 'getSourceMetadata'>,
	storageKey: string, error: unknown,
): Promise<boolean> {
	const diagnostic = 'Copy-on-write source dependency ';
	if (!(error instanceof Error)) return false;
	const missing = error.message.startsWith(diagnostic) && error.message.endsWith(' is missing.');
	const incomplete = error.message === 'Incomplete sample-block backing PCM.';
	if (!missing && !incomplete) return false;
	const visited = new Set<string>();
	let id = storageKey;
	while (!visited.has(id) && visited.size < OWNED_SOURCE_PCM_MAXIMUM_DEPENDENCY_COUNT) {
		visited.add(id);
		const metadata = await store.getSourceMetadata(id);
		if (metadata === null) return missing && id !== storageKey && error.message === `${diagnostic}${id} is missing.`;
		const source = record(metadata);
		if (source?.id !== id || (source.storage !== 'copy-on-write' && source.storage !== SAMPLE_BLOCK_SOURCE_STORAGE)
			|| typeof source.baseSourceId !== 'string' || !source.baseSourceId) return false;
		if (incomplete && source.storage === SAMPLE_BLOCK_SOURCE_STORAGE) {
			if (visited.size >= OWNED_SOURCE_PCM_MAXIMUM_DEPENDENCY_COUNT) return false;
			const pool = record(await store.getSourceMetadata(source.baseSourceId));
			return pool?.id === source.baseSourceId && sampleBlockExceedsPool(source, pool);
		}
		id = source.baseSourceId;
	}
	return false;
}

function sampleBlockExceedsPool(source: Record<string, unknown>, pool: Record<string, unknown>): boolean {
	const sourceFrames = source.frameCount ?? source.frameLength;
	const poolFrames = pool.frameCount ?? pool.frameLength;
	const channels = source.sampleBlockChannels;
	if (pool.channelCount !== 1 || pool.baseSourceId != null || pool.storage === 'copy-on-write'
		|| pool.storage === SAMPLE_BLOCK_SOURCE_STORAGE || !positiveSafeFrameCount(poolFrames) || !positiveSafeFrameCount(sourceFrames)
		|| !Array.isArray(channels) || channels.length !== source.channelCount) return false;
	// Audacity allows implicit tail silence. Confirm a stored span actually requests PCM beyond the pool.
	return (channels as readonly unknown[]).some(channel => Array.isArray(channel) && (channel as readonly unknown[]).some(value => {
		const block = record(value);
		const start = block?.start;
		const poolStart = block?.poolStartFrame;
		const frameCount = block?.frameCount;
		if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0 || !positiveSafeFrameCount(frameCount)
			|| typeof poolStart !== 'number' || !Number.isSafeInteger(poolStart) || poolStart < 0) return false;
		const requested = Math.min(frameCount, sourceFrames - start);
		return requested > 0 && poolStart > poolFrames - requested;
	}));
}

function positiveSafeFrameCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function recoveryAudioGeneration(metadata: Record<string, unknown> | null, storageKey: string): readonly unknown[] | null {
	// An unversioned record or a source with a separate base has no complete generation witness here.
	if (metadata?.id !== storageKey || metadata.baseSourceId != null
		|| typeof metadata.sourceToken !== 'string' || !metadata.sourceToken) return null;
	return [metadata.sourceToken, metadata.mediaChunkToken, metadata.mediaContentToken, metadata.mediaContentDigestVersion,
		metadata.storage, metadata.path, metadata.pcmEncodingVersion, metadata.chunkFrames];
}

/** The canonical source identity hashes each little-endian packet header and planar sample bits. */
function createRecoveryPcmDigest() {
	const digest = createScapeDigest();
	const header = new Uint8Array(4);
	const headerView = new DataView(header.buffer);
	return {
		write(chunk: SourcePcmChunk) {
			headerView.setUint32(0, chunk.frames, true);
			digest.update(header);
			for (const channel of chunk.channels) {
				if (NATIVE_LITTLE_ENDIAN) {
					digest.update(new Uint8Array(channel.buffer, channel.byteOffset, channel.byteLength));
					continue;
				}
				const bits = new Uint32Array(channel.buffer, channel.byteOffset, channel.length);
				const bytes = new Uint8Array(channel.byteLength);
				const view = new DataView(bytes.buffer);
				for (const [index, value] of bits.entries()) view.setUint32(index * 4, value, true);
				digest.update(bytes);
			}
		},
		hex: () => scapeHex(digest.digest()),
	};
}

function isConfirmedMediaDamage(error: unknown): boolean {
	if (isSoundscaperRecoveryBlockedFailure(error)) return false;
	if (error instanceof PcmStorageCorruptionError) return true;
	if (error instanceof LinkedOriginalContentUnavailableError) return true;
	if (!(error instanceof Error)) return false;
	return error.name === 'NotFoundError' || ('code' in error && error.code === 'ENOENT')
		|| /^(?:The requested (?:local )?audio source (?:could not be found|is missing)\.|Source storage chunk \d+ (?:is missing|does not exist)\.|The local audio source (?:is truncated|contains an invalid chunk)\.|The immutable source dependency graph contains a cycle\.|A derived source replacement points beyond its base source\.|The OPFS PCM packet is truncated\.)$/u.test(error.message);
}

function unavailableReadFailure(error: unknown): Error | null {
	const seen = new Set<unknown>();
	let current = error;
	while (current instanceof Error && !seen.has(current)) {
		seen.add(current);
		if (current instanceof LinkedOriginalRegistryUnavailableError || isSoundscaperRecoveryBlockedFailure(current) || current.name === 'TimeoutError'
			|| /(?:storage|database|worker|codec client|PCM generation|OPFS file|PCM read view).*?(?:unavailable|closed|changed|released|failed|not initialized)/iu.test(current.message)) return current;
		current = current.cause;
	}
	return null;
}
function record(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
