/* SPDX-License-Identifier: AGPL-3.0-only */

import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import { canonicalMediaContentBlob, digestMediaContent, MEDIA_CONTENT_DIGEST_CHUNK_BYTES } from '../common/media/content-digest.ts';
import { normalizeSourceFrameRate } from '../common/editor/sequence-timecode.ts';
import { sourceCharacteristicsCanonicallyEqual } from '../common/editor/source-characteristics-canonical-equivalence.ts';
import { validateVideoSourceCharacteristicsV14 } from '../common/editor/source-characteristics-v14.ts';
import { isMissingMediaAssetError } from '../common/editor/storage/media-asset-load-repository.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import { normalizeVideoSourceCharacteristics } from '../common/editor/video-source-characteristics.ts';
import { normalizeVideoTimingAssetReference, validateVideoTimingAssetBytes, type VideoTimingAssetReference } from '../common/editor/video-timing-asset.ts';
type DataRecord = Readonly<Record<string, unknown>>;
const VIDEO_PREVIEW_STORAGE_KEYS = ['posterStorageKey', 'thumbnailStorageKey'] as const;

export interface SoundscaperRecoveryVideoStore {
	loadMediaAsset?(storageKey: string): PromiseLike<unknown>;
	getLinkedOriginalBinding?(projectId: string, sourceId: string): PromiseLike<unknown>;
	resolveLinkedVideoOriginal?(projectId: string, source: unknown): PromiseLike<Readonly<{ blob?: unknown }> | null>;
}

export interface SoundscaperRecoveryVideoEvidence {
	readonly timingReferences: Map<string, Readonly<VideoTimingAssetReference>>;
	readonly verifiedOriginals?: Set<string>;
	readonly managedTimingRepairs?: Map<string, Readonly<VideoTimingAssetReference>>;
}

export interface SoundscaperRecoveryVideoClipRepair {
	readonly position: number;
	readonly index: number;
	readonly clip: DataRecord & Readonly<{ id: string; sequenceId: string; kind: 'video' }>;
	readonly rate: unknown;
	readonly fields: readonly ('kind' | 'sequenceId')[];
}

/** Restore absent picture fields from the verified original and exact saved hierarchy. */
export function repairSoundscaperRecoveryVideoClipOwnership(
	saved: DataRecord, retained: DataRecord, clipSlots: readonly number[], verifiedOriginals: ReadonlySet<string>,
	inferVideoTrack: (track: DataRecord) => boolean,
): readonly SoundscaperRecoveryVideoClipRepair[] {
	const clips = values(retained.clips);
	const candidates: { index: number; clip: DataRecord; missingKind: boolean; missingSequence: boolean }[] = [];
	for (const [index, value] of clips.entries()) {
		const clip = record(value);
		if (!clip || typeof clip.sourceId !== 'string' || !verifiedOriginals.has(clip.sourceId)) continue;
		const missingKind = !Object.hasOwn(clip, 'kind');
		const missingSequence = !Object.hasOwn(clip, 'sequenceId');
		if ((missingKind && (missingSequence || typeof clip.sequenceId === 'string')) || (clip.kind === 'video' && missingSequence)) {
			candidates.push({ index, clip, missingKind, missingSequence });
		}
	}
	if (!candidates.length) return [];
	const savedClips = values(saved.clips);
	const clipIds = new Set(candidates.map(({ clip }) => clip.id));
	const clipsById = indexSavedCandidates(savedClips, clipIds);
	const tracks = values(saved.tracks);
	const tracksByClip = savedOwnersByMember(tracks, 'clipIds', clipIds);
	const trackIds = new Set(Array.from(tracksByClip.values(), owner => owner?.ownerId));
	const sequencesByTrack = savedOwnersByMember(saved.sequences, 'trackIds', trackIds);
	const sequencesById = exactRecordIdIndex(values(saved.sequences).map(record).filter(sequence => sequence !== null));
	const tracksById = candidates.some(({ missingKind }) => missingKind)
		? indexSavedCandidates(tracks, trackIds) : null;
	const repairs: SoundscaperRecoveryVideoClipRepair[] = [];
	for (const { index, clip, missingKind, missingSequence } of candidates) {
		const savedIndex = clipSlots[index]!;
		// A lost body may remove a competing clip from the retained project.
		if (typeof clip.id !== 'string' || clipsById.get(clip.id) !== savedClips[savedIndex]) continue;
		const trackId = tracksByClip.get(clip.id)?.ownerId;
		const sequenceId = sequencesByTrack.get(trackId)?.ownerId;
		const sequence = sequencesById.get(sequenceId);
		if (typeof sequenceId !== 'string' || !sequence) continue;
		const fields: ('kind' | 'sequenceId')[] = [];
		if (missingKind) {
			const track = tracksById?.get(trackId);
			if (!track || (track.type !== 'video' && !inferVideoTrack(track)) || (!missingSequence && clip.sequenceId !== sequenceId)) continue;
			fields.push('kind');
		}
		if (missingSequence) fields.push('sequenceId');
		repairs.push({ position: index, index: savedIndex, rate: sequence.rate, fields,
			clip: { ...clip, id: clip.id, kind: 'video', sequenceId } });
	}
	return repairs;
}

export function withRecoveredVideoClipOwnership(project: Record<string, unknown>, repairs: readonly SoundscaperRecoveryVideoClipRepair[]) {
	if (!repairs.length) return project;
	const clips = values(project.clips).slice();
	for (const { position, clip } of repairs) clips[position] = clip;
	return { ...project, clips };
}

/** During granular recovery, only propose pictures on their original admitted sample and sequence clocks. */
export function videoClipOwnershipAtRecoveredClocks(repairs: readonly SoundscaperRecoveryVideoClipRepair[], savedSampleRate: unknown,
	project: Readonly<{ sampleRate: number; sequences: readonly Readonly<{ id: string; rate: unknown }>[] }>,
): readonly SoundscaperRecoveryVideoClipRepair[] {
	if (!repairs.length || project.sampleRate !== savedSampleRate) return [];
	const rates = new Map(project.sequences.map(({ id, rate }) => [id, rate]));
	return repairs.filter(({ clip, rate }) => rates.has(clip.sequenceId) && sameProjectSnapshot(rate, rates.get(clip.sequenceId)));
}

/** Use the existing unreported timecode value when the other source characteristics admit unchanged. */
export function repairSoundscaperRecoveryVideoTimecode(source: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> | null {
	const characteristics = source.characteristics;
	if (source.kind !== 'video' || !characteristics || typeof characteristics !== 'object' || Array.isArray(characteristics)
		|| !('startTimecode' in characteristics) || characteristics.startTimecode == null) return null;
	const { startTimecode } = characteristics;
	try {
		const rate = normalizeSourceFrameRate(source.frameRate);
		const normalized = normalizeVideoSourceCharacteristics({ startTimecode }, { rate });
		if (sourceCharacteristicsCanonicallyEqual(startTimecode, normalized.startTimecode)) return null;
	} catch { /* The full repaired record below still has to pass source admission. */ }
	const repaired = { ...source, characteristics: { ...characteristics, startTimecode: null } };
	try { validateVideoSourceCharacteristicsV14({ sources: [repaired] }); return repaired; }
	catch { return null; }
}

/** Clear damaged local preview references without changing the authenticated picture. */
export function repairSoundscaperRecoveryVideoPreviewKeys(source: DataRecord): Readonly<{
	source: DataRecord; cleared: readonly (typeof VIDEO_PREVIEW_STORAGE_KEYS)[number][];
}> | null {
	if (source.kind !== 'video' || typeof source.contentSha256 !== 'string') return null;
	const cleared = VIDEO_PREVIEW_STORAGE_KEYS.filter(key => {
		const value = source[key];
		return value !== null && (typeof value !== 'string' || !value.trim());
	});
	if (!cleared.length) return null;
	return { source: { ...source, ...Object.fromEntries(cleared.map(key => [key, null])) }, cleared };
}

/** Preserve only readable original bytes and the timing authority those bytes require. */
export async function soundscaperRecoveryVideoAvailable(
	store: SoundscaperRecoveryVideoStore,
	project: Readonly<Record<string, unknown>>,
	source: Readonly<Record<string, unknown>>,
	evidence?: SoundscaperRecoveryVideoEvidence,
): Promise<boolean> {
	const load = store.loadMediaAsset;
	if (!load) throw new Error('Video recovery media reads are unavailable.');
	const loadMediaAsset = async (key: string): Promise<unknown> => {
		try { return await load.call(store, key); }
		catch (error) {
			if (isMissingMediaAssetError(error)) return null;
			throw error;
		}
	};
	const storageKey = typeof source.storageKey === 'string' && source.storageKey ? source.storageKey : String(source.id);
	const stored = await loadMediaAsset(storageKey);
	const bound = !stored && typeof project.id === 'string'
		&& (!store.getLinkedOriginalBinding || await store.getLinkedOriginalBinding(project.id, String(source.id)));
	const linked = bound && typeof project.id === 'string'
		? await store.resolveLinkedVideoOriginal?.(project.id, source) : null;
	const value = stored ?? linked?.blob;
	if (!value) return false;
	let blob: Blob;
	try { blob = canonicalMediaContentBlob(value); } catch { return false; }
	const savedDigest = typeof source.contentSha256 === 'string' ? source.contentSha256 : null;
	if (!blob.size || (savedDigest !== null && await digestMediaContent(blob) !== savedDigest)) return false;
	if (source.timingAsset == null) {
		if (savedDigest === null) await readLegacyVideoBody(blob);
		return true;
	}
	let reference: Readonly<VideoTimingAssetReference>;
	try { reference = normalizeVideoTimingAssetReference(source.timingAsset); } catch { return false; }
	const missingFrameCount = !Object.hasOwn(source, 'sourceFrameCount');
	if (missingFrameCount ? !stored || record(source.timingDecision)?.mode !== 'exact'
		: source.sourceFrameCount !== reference.frameCount) return false;
	if (savedDigest === null) {
		// A saved exact clock can identify its managed original even when the source has lost its own digest.
		if (!stored || Object.hasOwn(source, 'contentSha256') || record(source.timingDecision)?.mode !== 'exact'
			|| await digestMediaContent(blob) !== reference.sourceSha256) return false;
	} else if (savedDigest !== reference.sourceSha256) return false;
	const prior = evidence?.timingReferences.get(reference.storageKey);
	// This digest already identifies a clock with a verified binary header.
	if (prior && (prior.frameCount !== reference.frameCount || prior.timescale !== reference.timescale
		|| prior.finalFrameDurationTicks !== reference.finalFrameDurationTicks)) return false;
	const storedTiming = await loadMediaAsset(reference.storageKey);
	if (!storedTiming) return false;
	let timingBlob: Blob;
	try { timingBlob = canonicalMediaContentBlob(storedTiming); } catch { return false; }
	if (timingBlob.size !== reference.byteLength) return false;
	// A previously admitted clock needs a fresh digest without a full timing index.
	if (prior && sameProjectSnapshot(prior, reference)) {
		if (await digestMediaContent(timingBlob) !== reference.sha256) return false;
	} else {
		// An interrupted file read cannot establish that the saved timing bytes are corrupt.
		const timingBytes = new Uint8Array(await timingBlob.arrayBuffer());
		try { validateVideoTimingAssetBytes(reference, timingBytes); } catch { return false; }
		evidence?.timingReferences.set(reference.storageKey, reference);
	}
	if ((savedDigest === null || missingFrameCount) && typeof source.id === 'string') evidence?.managedTimingRepairs?.set(source.id, reference);
	return true;
}

/** Restore redundant source fields from the clock verified against its managed original. */
export function restoreMissingManagedVideoSourceFields(source: Record<string, unknown>, reference: VideoTimingAssetReference,
	note: (field: string, reason: string) => void,
): void {
	if (!Object.hasOwn(source, 'contentSha256')) {
		source.contentSha256 = reference.sourceSha256;
		note('contentSha256', 'Restored the original picture digest from the verified media and its timing asset.');
	}
	if (!Object.hasOwn(source, 'sourceFrameCount')) {
		source.sourceFrameCount = reference.frameCount;
		note('sourceFrameCount', 'Restored the missing picture frame count from the verified timing asset.');
	}
}

async function readLegacyVideoBody(blob: Blob): Promise<void> {
	for (let start = 0; start < blob.size; start += MEDIA_CONTENT_DIGEST_CHUNK_BYTES) {
		const end = Math.min(blob.size, start + MEDIA_CONTENT_DIGEST_CHUNK_BYTES);
		if ((await blob.slice(start, end).arrayBuffer()).byteLength !== end - start) {
			throw new Error('Stored video body ended before its reported size.');
		}
	}
}

function indexSavedCandidates(saved: readonly unknown[], candidateIds: ReadonlySet<unknown>) {
	const matching: DataRecord[] = [];
	for (const value of saved) {
		const candidate = record(value);
		if (candidate && candidateIds.has(candidate.id)) matching.push(candidate);
	}
	return exactRecordIdIndex(matching);
}

function savedOwnersByMember(value: unknown, members: 'clipIds' | 'trackIds', candidateIds: ReadonlySet<unknown>) {
	const matching: { id: unknown; ownerId: unknown }[] = [];
	for (const candidate of values(value)) {
		const owner = record(candidate);
		for (const id of values(owner?.[members])) {
			if (candidateIds.has(id)) matching.push({ id, ownerId: owner?.id });
		}
	}
	return exactRecordIdIndex(matching);
}

function values(value: unknown): readonly unknown[] { return Array.isArray(value) ? value : []; }
function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}
