/* SPDX-License-Identifier: AGPL-3.0-only */

import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import { canonicalMediaContentBlob, digestMediaContent, MEDIA_CONTENT_DIGEST_CHUNK_BYTES } from '../common/media/content-digest.ts';
import { digestBytes } from '../common/media/bytes.ts';
import { normalizeSourceFrameRate } from '../common/editor/sequence-timecode.ts';
import { sourceCharacteristicsCanonicallyEqual } from '../common/editor/source-characteristics-canonical-equivalence.ts';
import { validateVideoSourceCharacteristicsV14 } from '../common/editor/source-characteristics-v14.ts';
import { isMissingMediaAssetError } from '../common/editor/storage/media-asset-load-repository.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import { compareRationals, normalizeRational, type Rational } from '../common/editor/timeline-time.ts';
import { normalizeVideoSourceCharacteristics } from '../common/editor/video-source-characteristics.ts';
import { decodeVideoTimingAsset, validateVideoTimingAssetBytes } from '../common/editor/video-timing-asset.ts';
import {
	normalizeVideoTimingAssetReference, VIDEO_TIMING_ASSET_ENCODING, VIDEO_TIMING_ASSET_MAXIMUM_BYTES, type VideoTimingAssetReference,
} from '../common/editor/video-timing-asset-reference.ts';
type DataRecord = Readonly<Record<string, unknown>>;
const VIDEO_PREVIEW_STORAGE_KEYS = ['posterStorageKey', 'thumbnailStorageKey'] as const;
const TIMING_SUMMARY_FIELDS = ['byteLength', 'frameCount', 'timescale', 'finalFrameDurationTicks'] as const;
type TimingSummary = Pick<VideoTimingAssetReference, typeof TIMING_SUMMARY_FIELDS[number]>;

export interface SoundscaperRecoveryVideoStore {
	loadMediaAsset?(storageKey: string): PromiseLike<unknown>;
	getLinkedOriginalBinding?(projectId: string, sourceId: string): PromiseLike<unknown>;
	resolveLinkedVideoOriginal?(projectId: string, source: unknown): PromiseLike<Readonly<{ blob?: unknown }> | null>;
}

export interface SoundscaperRecoveryVideoEvidence {
	readonly timingReferences: Map<string, Readonly<VideoTimingAssetReference>>;
	readonly verifiedOriginals?: Set<string>;
	readonly sourceRepairs?: Map<string, SoundscaperRecoveryVideoSourceRepair>;
}

export interface SoundscaperRecoveryVideoSourceRepair {
	readonly timing: Readonly<VideoTimingAssetReference> | null;
	readonly codecs: RecoveryReportedCodecs | null;
	readonly rate: RecoveryVideoRateRepair | null;
}

type RecoveryReportedCodecs = Readonly<{ videoCodec?: string; audioCodec?: string }>;
type RecoveryVideoRateRepair = Readonly<{ field: 'frameRate' | 'timingDecision.rate'; value: Rational }>;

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
	const missingKind = !Object.hasOwn(source, 'kind');
	if (missingKind && (!stored || source.timingAsset == null)) return false;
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
	const rate = recoverableVideoRate(source);
	if (rate === null) return false;
	const codecs = recoverableReportedCodecs(rate?.field === 'frameRate' ? { ...source, frameRate: rate.value } : source);
	if (source.timingAsset == null) {
		if (savedDigest === null) {
			if (rate) return false;
			await readLegacyVideoBody(blob);
		} else if ((codecs || rate) && typeof source.id === 'string') {
			evidence?.sourceRepairs?.set(source.id, { timing: null, codecs, rate: rate ?? null });
		}
		return true;
	}
	const timing = record(source.timingAsset);
	if (!timing) return false;
	const managedExact = stored && record(source.timingDecision)?.mode === 'exact';
	const missingFrameCount = !Object.hasOwn(source, 'sourceFrameCount');
	const missingSummary = TIMING_SUMMARY_FIELDS.some(field => !Object.hasOwn(timing, field));
	if ((missingKind || missingFrameCount || missingSummary) && !managedExact) return false;
	if (savedDigest === null) {
		// A saved exact clock can identify its managed original even when the source has lost its own digest.
		if (!managedExact || Object.hasOwn(source, 'contentSha256') || await digestMediaContent(blob) !== timing.sourceSha256) return false;
	} else if (savedDigest !== timing.sourceSha256) return false;
	const reference = await verifyRecoveryTiming(timing, missingSummary, loadMediaAsset, evidence?.timingReferences);
	if (!reference || (!missingFrameCount && source.sourceFrameCount !== reference.frameCount)) return false;
	const repairedTiming = savedDigest === null || missingKind || missingFrameCount || missingSummary ? reference : null;
	if ((repairedTiming || codecs || rate) && typeof source.id === 'string') {
		evidence?.sourceRepairs?.set(source.id, { timing: repairedTiming, codecs, rate: rate ?? null });
	}
	return true;
}

function recoverableVideoRate(source: DataRecord): RecoveryVideoRateRepair | null | undefined {
	const decision = record(source.timingDecision);
	if (!decision) return undefined;
	const missingFrameRate = !Object.hasOwn(source, 'frameRate');
	const missingDecisionRate = !Object.hasOwn(decision, 'rate');
	if (!missingFrameRate && !missingDecisionRate) return undefined;
	if ((missingFrameRate && missingDecisionRate) || (decision.mode !== 'exact' && decision.mode !== 'conform-cfr-at-ingest')) return null;
	const saved = record(missingFrameRate ? decision.rate : source.frameRate);
	const { sampleRate } = source;
	if (typeof saved?.num !== 'number' || typeof saved.den !== 'number' || typeof sampleRate !== 'number') return null;
	try {
		const value = normalizeRational({ num: saved.num, den: saved.den });
		if (value.num <= 0 || value.num !== saved.num || value.den !== saved.den || compareRationals(value, sampleRate) > 0) return null;
		return { field: missingFrameRate ? 'frameRate' : 'timingDecision.rate', value };
	} catch { return null; }
}

function recoverableReportedCodecs(source: DataRecord): RecoveryReportedCodecs | null {
	const needVideo = !Object.hasOwn(source, 'videoCodec');
	const needAudio = !Object.hasOwn(source, 'audioCodec');
	if (!needVideo && !needAudio) return null;
	const characteristics = record(source.characteristics);
	const videoCodec = needVideo ? characteristics?.videoCodec : null;
	const { audioStreams, extractedAudioStreamIndex } = characteristics ?? {};
	const stream = needAudio && typeof extractedAudioStreamIndex === 'number' && Array.isArray(audioStreams)
		? (audioStreams as readonly unknown[]).find(value => record(value)?.index === extractedAudioStreamIndex) : null;
	const audioCodec = record(stream)?.codec;
	const codecs = {
		...(typeof videoCodec === 'string' ? { videoCodec } : {}),
		...(typeof audioCodec === 'string' ? { audioCodec } : {}),
	};
	if (!codecs.videoCodec && !codecs.audioCodec) return null;
	try { validateVideoSourceCharacteristicsV14({ sources: [{ ...source, kind: 'video', ...codecs }] }); }
	catch { return null; }
	return codecs;
}

async function verifyRecoveryTiming(timing: DataRecord, missingSummary: boolean, load: (key: string) => Promise<unknown>,
	references?: Map<string, Readonly<VideoTimingAssetReference>>,
): Promise<Readonly<VideoTimingAssetReference> | null> {
	const { storageKey, sha256 } = timing;
	if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(sha256)
		|| storageKey !== `video-timing-sha256:${sha256}` || timing.encoding !== VIDEO_TIMING_ASSET_ENCODING) return null;
	const prior = references?.get(storageKey);
	let reference: Readonly<VideoTimingAssetReference> | null = null;
	try {
		if (!missingSummary) reference = normalizeVideoTimingAssetReference(timing);
		else if (prior) reference = completeTimingReference(timing, prior);
	} catch { return null; }
	// This digest already identifies a clock with a verified binary header.
	if (prior && (!reference || TIMING_SUMMARY_FIELDS.some(field => prior[field] !== reference?.[field]))) return null;
	const stored = await load(storageKey);
	let blob: Blob;
	try { blob = canonicalMediaContentBlob(stored); } catch { return null; }
	if (blob.size > VIDEO_TIMING_ASSET_MAXIMUM_BYTES || (reference && blob.size !== reference.byteLength)) return null;
	// A previously admitted clock needs a fresh digest without a full timing index.
	if (prior && reference) {
		return await digestMediaContent(blob) === sha256 ? reference : null;
	}
	// An interrupted file read leaves the existing recovery decision unresolved.
	const bytes = new Uint8Array(await blob.arrayBuffer());
	try {
		if (reference) validateVideoTimingAssetBytes(reference, bytes);
		else {
			if (digestBytes(bytes) !== sha256) return null;
			const { frameCount, timescale, finalFrameDurationTicks } = decodeVideoTimingAsset(bytes);
			reference = completeTimingReference(timing, { frameCount, timescale, byteLength: bytes.byteLength,
				finalFrameDurationTicks: String(finalFrameDurationTicks) });
		}
	} catch { return null; }
	if (reference) references?.set(storageKey, reference);
	return reference;
}

function completeTimingReference(timing: DataRecord, summary: TimingSummary): Readonly<VideoTimingAssetReference> | null {
	const repaired = { ...timing };
	for (const field of TIMING_SUMMARY_FIELDS) {
		if (!Object.hasOwn(timing, field)) repaired[field] = summary[field];
		else if (timing[field] !== summary[field]) return null;
	}
	return normalizeVideoTimingAssetReference(repaired);
}

/** Restore redundant source fields supported by the verified original and its timing asset. */
export function restoreVerifiedRecoveryVideoSourceFields(source: Record<string, unknown>, repair: SoundscaperRecoveryVideoSourceRepair,
	note: (field: string, reason: string) => void,
): void {
	const { timing: reference, codecs, rate } = repair;
	if (codecs?.videoCodec && !Object.hasOwn(source, 'videoCodec')) {
		source.videoCodec = codecs.videoCodec;
		note('videoCodec', 'Restored the missing picture codec from its saved source characteristics.');
	}
	if (codecs?.audioCodec && !Object.hasOwn(source, 'audioCodec')) {
		source.audioCodec = codecs.audioCodec;
		note('audioCodec', 'Restored the missing audio codec from the saved extracted stream.');
	}
	if (rate?.field === 'frameRate') {
		source.frameRate = rate.value;
		note(rate.field, 'Restored the missing picture frame rate from its saved timing decision.');
	} else if (rate) {
		source.timingDecision = { ...record(source.timingDecision), rate: rate.value };
		note(rate.field, 'Restored the missing timing decision rate from the saved picture frame rate.');
	}
	if (!reference) return;
	if (!Object.hasOwn(source, 'kind')) {
		source.kind = 'video';
		note('kind', 'Restored the missing picture source kind from the verified original and its timing asset.');
	}
	if (!Object.hasOwn(source, 'contentSha256')) {
		source.contentSha256 = reference.sourceSha256;
		note('contentSha256', 'Restored the original picture digest from the verified media and its timing asset.');
	}
	if (!Object.hasOwn(source, 'sourceFrameCount')) {
		source.sourceFrameCount = reference.frameCount;
		note('sourceFrameCount', 'Restored the missing picture frame count from the verified timing asset.');
	}
	const timing = record(source.timingAsset);
	if (!timing) return;
	const missing = TIMING_SUMMARY_FIELDS.filter(field => !Object.hasOwn(timing, field));
	if (!missing.length) return;
	const repaired = { ...timing };
	for (const field of missing) {
		repaired[field] = reference[field];
		note(`timingAsset.${field}`, 'Restored missing picture timing metadata from the verified timing asset.');
	}
	source.timingAsset = repaired;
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
