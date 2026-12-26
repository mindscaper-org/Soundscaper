/* SPDX-License-Identifier: AGPL-3.0-only */

import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import { digestBytes } from '../common/media/bytes.ts';
import { canonicalMediaContentBlob, digestMediaContent } from '../common/media/content-digest.ts';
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
	readonly originalDigests: WeakMap<Blob, string>;
	readonly timingReferences: Map<string, Readonly<VideoTimingAssetReference>>;
	readonly verifiedOriginals?: Set<string>;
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
	if (!blob.size || (typeof source.contentSha256 === 'string'
		&& await verifiedVideoDigest(stored, blob, evidence?.originalDigests) !== source.contentSha256)) return false;
	if (source.timingAsset == null) return true;
	let reference: Readonly<VideoTimingAssetReference>;
	try { reference = normalizeVideoTimingAssetReference(source.timingAsset); } catch { return false; }
	if (typeof source.contentSha256 === 'string' && source.contentSha256 !== reference.sourceSha256) return false;
	const storedTiming = await loadMediaAsset(reference.storageKey);
	if (!storedTiming) return false;
	let timingBlob: Blob;
	try { timingBlob = canonicalMediaContentBlob(storedTiming); } catch { return false; }
	if (timingBlob.size !== reference.byteLength) return false;
	// An interrupted file read cannot establish that the saved timing bytes are corrupt.
	const timingBytes = new Uint8Array(await timingBlob.arrayBuffer());
	const prior = evidence?.timingReferences.get(reference.storageKey);
	try {
		// Each body is read and hashed again. An exact previously admitted reference needs no second timing index.
		if (prior && sameProjectSnapshot(prior, reference)) {
			return timingBytes.byteLength === reference.byteLength && digestBytes(timingBytes) === reference.sha256;
		}
		validateVideoTimingAssetBytes(reference, timingBytes);
		evidence?.timingReferences.set(reference.storageKey, reference);
		return true;
	} catch { return false; }
}

async function verifiedVideoDigest(stored: unknown, blob: Blob, videoDigests?: WeakMap<Blob, string>): Promise<string> {
	// An exact immutable stored Blob can share its digest. File snapshots and linked originals require fresh reads.
	const immutable = stored instanceof Blob && Object.getPrototypeOf(stored) === Blob.prototype ? stored : undefined;
	const remembered = immutable && videoDigests?.get(immutable);
	if (remembered !== undefined) return remembered;
	const digest = await digestMediaContent(blob);
	if (immutable) videoDigests?.set(immutable, digest);
	return digest;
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
