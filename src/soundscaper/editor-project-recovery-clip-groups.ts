/* SPDX-License-Identifier: AGPL-3.0-only */

import { externalMediaForSource } from '../common/editor/desktop-external-media.ts';
import { isClipFadeShape } from '../common/editor/clip-fade-shape.ts';
import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import { projectSafeInteger, validateProjectEnvelope } from '../common/editor/project-validation-primitives.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';

type DataRecord = Record<string, unknown>;
type Admission = (path: string, update: (draft: DataRecord) => void, relationships?: boolean, reportFailure?: boolean) => boolean;
type OmittedEnvelopeTail = Readonly<{ firstSlot: number; lastSlot: number }>;
type OwnedClip = Readonly<{
	clip: DataRecord;
	index: number;
	restoredAudioKind?: true;
	restoredLinearFadeIn?: true;
	restoredLinearFadeOut?: true;
	restoredSourceStart?: true;
	restoredTimelineBinMarker?: true;
	restoredAnchor?: true;
	restoredTitle?: true;
	omittedEnvelopeTail?: OmittedEnvelopeTail;
}>;
interface SavedClipRecoveryEvidence {
	readonly saved: DataRecord;
	readonly sampleRate: number;
	readonly tempoMap: unknown;
	hasVerifiedAudio(id: string): boolean;
	infersAudioTrack(track: DataRecord): boolean;
}
/** Rebuild relationships that cannot pass document validation one member at a time. */
export function restoreSoundscaperRecoveryClipGroups(
	raw: DataRecord,
	acceptedTracks: ReadonlySet<string>,
	attempt: Admission,
	note: (path: string, reason: string) => void,
	clipSlots?: readonly number[],
	evidence?: SavedClipRecoveryEvidence,
): void {
	const tracks = records(raw.tracks).filter(track => acceptedTracks.has(String(track.id)));
	restoreRecoveryLaneGroupAssignments(tracks, attempt);
	const ownerByClipId = new Map<unknown, unknown>();
	const ambiguousOwners = new Set<unknown>();
	for (const track of tracks) for (const id of values(track.clipIds)) {
		if (ownerByClipId.has(id) && ownerByClipId.get(id) !== track.id) ambiguousOwners.add(id);
		else ownerByClipId.set(id, track.id);
	}
	const orderedByTrack = new Map(tracks.map(track => [track.id, values(track.clipIds)]));
	const savedClips = values(raw.clips);
	let clipsById: ReadonlyMap<unknown, DataRecord | null> | undefined;
	let savedClipEvidence: ReturnType<typeof createSavedTimelineClipEvidence> | undefined;
	let exactTempo: boolean | undefined;
	const admitsAudioClock = (anchor: unknown) => evidence !== undefined && evidence.sampleRate === evidence.saved.sampleRate
		&& (anchor === 'sample' || (anchor === 'musical' && (exactTempo ??= sameProjectSnapshot(evidence.saved.tempoMap, evidence.tempoMap))));
	const clips = savedClips.map((value, position): OwnedClip | null => {
		const clip = record(value);
		if (!clip || !ownerByClipId.has(clip.id) || ambiguousOwners.has(clip.id)) return null;
		const index = clipSlots?.[position] ?? position;
		const missingKind = !Object.hasOwn(clip, 'kind');
		const recoveredKind = missingKind ? 'audio' : clip.kind;
		const restoreLinearFadeIn = clip.kind === 'audio' && clip.fadeInShape !== undefined && !isClipFadeShape(clip.fadeInShape);
		const restoreLinearFadeOut = clip.kind === 'audio' && clip.fadeOutShape !== undefined && !isClipFadeShape(clip.fadeOutShape);
		const envelope = clip.kind === 'audio' ? repairClipEnvelopeExtent(clip) : null;
		const missingSourceStart = recoveredKind === 'audio' && !Object.hasOwn(clip, 'sourceStartFrame');
		const missingAudioAnchor = recoveredKind === 'audio' && !Object.hasOwn(clip, 'anchor');
		const missingBinMarker = !Object.hasOwn(clip, 'binItemId');
		const missingTitle = !Object.hasOwn(clip, 'title');
		const original = evidence && (missingKind || missingSourceStart || missingAudioAnchor || missingBinMarker || missingTitle)
			? (savedClipEvidence ??= createSavedTimelineClipEvidence(evidence.saved, evidence.infersAudioTrack))(clip, recoveredKind, index, ownerByClipId.get(clip.id)) : null;
		const verifiedAudio = recoveredKind === 'audio' && original && (original.missingKind || missingSourceStart || original.missingAnchor || original.missingTitle)
			&& evidence?.hasVerifiedAudio(original.sourceId);
		const sourceStart = original && missingSourceStart && verifiedAudio
			? recoverSourceStart(original.clip, original.source) : null;
		const title = original?.missingTitle && missingTitle && typeof original.source.name === 'string'
			&& (verifiedAudio || (clip.kind === 'video' && evidence?.sampleRate === evidence?.saved.sampleRate
				&& canRetitleRetainedPicture(original.source)))
			? original.source.name : null;
		const restoreTimelineBinMarker = original?.missingBinMarker === true;
		const proposedAnchor = original?.missingAnchor && missingAudioAnchor && verifiedAudio ? savedAudioClipAnchor(original.clip) : null;
		const anchor = admitsAudioClock(proposedAnchor) ? proposedAnchor : null;
		const restoreAudioKind = missingKind && original?.missingKind && verifiedAudio && admitsAudioClock(anchor ?? original.clip.anchor);
		if (restoreAudioKind || restoreLinearFadeIn || restoreLinearFadeOut || envelope || sourceStart !== null || restoreTimelineBinMarker || anchor || title !== null) {
			clipsById ??= exactRecordIdIndex(records(savedClips));
			if (clipsById.get(clip.id) === clip) {
				const repaired = { ...clip };
				if (restoreAudioKind) repaired.kind = 'audio';
				// An omitted shape uses the existing Linear fade.
				if (restoreLinearFadeIn) delete repaired.fadeInShape;
				if (restoreLinearFadeOut) delete repaired.fadeOutShape;
				if (envelope) repaired.envelope = envelope.points;
				if (sourceStart !== null) repaired.sourceStartFrame = sourceStart;
				if (restoreTimelineBinMarker) repaired.binItemId = null;
				if (anchor) repaired.anchor = anchor;
				if (title !== null) repaired.title = title;
				return { clip: repaired, index, ...(restoreAudioKind ? { restoredAudioKind: true } : {}),
					...(restoreLinearFadeIn ? { restoredLinearFadeIn: true } : {}),
					...(restoreLinearFadeOut ? { restoredLinearFadeOut: true } : {}),
					...(envelope ? { omittedEnvelopeTail: envelope.omittedTail } : {}),
					...(sourceStart !== null ? { restoredSourceStart: true } : {}),
					...(restoreTimelineBinMarker ? { restoredTimelineBinMarker: true } : {}), ...(anchor ? { restoredAnchor: true } : {}),
					...(title !== null ? { restoredTitle: true } : {}) };
			}
		}
		return { clip, index };
	});
	const owned = clips.filter(clip => clip !== null);
	if (owned.length && owned.length === clips.length && admit(owned, false, false)) return;
	const byLink = new Map<string, OwnedClip[]>();
	for (const entry of owned) {
		const link = entry.clip.avLinkId;
		if (typeof link !== 'string' || !link) continue;
		const group = byLink.get(link);
		if (group) group.push(entry);
		else byLink.set(link, [entry]);
	}
	const consumed = new Set<number>();
	const independent: OwnedClip[] = [];
	for (const [position, entry] of clips.entries()) {
		const index = clipSlots?.[position] ?? position;
		if (consumed.has(index)) continue;
		if (!entry) {
			flushIndependentClips();
			note(`clips[${String(index)}]`, ambiguousOwners.has(record(savedClips[position])?.id)
				? 'Removed a clip whose owning track is ambiguous.' : 'Removed a clip without a valid owning track.');
			continue;
		}
		const link = typeof entry.clip.avLinkId === 'string' ? byLink.get(entry.clip.avLinkId) : undefined;
		if (!link) {
			independent.push(entry);
			consumed.add(index);
			continue;
		}
		flushIndependentClips();
		for (const member of link) consumed.add(member.index);
		if (admit(link, false)) continue;
		// If its other member is genuinely damaged, retain a valid independent
		// recording with an explicit reported link removal rather than losing both.
		for (const member of link) admit([member], true);
	}
	flushIndependentClips();

	function flushIndependentClips(): void {
		admitIndependentRange(0, independent.length);
		independent.length = 0;
	}

	function admitIndependentRange(start: number, end: number): void {
		if (end - start <= 8) {
			for (let index = start; index < end; index += 1) admit([independent[index]!], false);
			return;
		}
		if (admit(independent.slice(start, end), false, false)) return;
		// Admit the earlier prefix first so later conflicting clip IDs still lose admission.
		const middle = start + Math.floor((end - start) / 2);
		admitIndependentRange(start, middle);
		admitIndependentRange(middle, end);
	}

	function admit(block: readonly OwnedClip[], detach: boolean, reportFailure = true): boolean {
		const accepted = attempt(`clips[${String(block[0]!.index)}]`, draft => {
			const additions = block.map(({ clip }) => detach ? { ...clip, avLinkId: null } : clip);
			draft.clips = [...values(draft.clips), ...additions];
			const additionsByTrack = new Map<unknown, unknown[]>();
			for (const clip of additions) {
				const owner = ownerByClipId.get(clip.id);
				const ids = additionsByTrack.get(owner);
				if (ids) ids.push(clip.id);
				else additionsByTrack.set(owner, [clip.id]);
			}
			draft.tracks = records(draft.tracks).map(track => {
				if (!Object.hasOwn(track, 'clipIds')) return track;
				const added = additionsByTrack.get(track.id);
				if (!added) return track;
				const admitted = new Set([...values(track.clipIds), ...added]);
				return { ...track, clipIds: orderedByTrack.get(track.id)?.filter(id => admitted.has(id)) ?? [] };
			});
		}, true, reportFailure);
		if (accepted) for (const { clip, index, restoredAudioKind, restoredLinearFadeIn, restoredLinearFadeOut, restoredSourceStart, restoredTimelineBinMarker,
			restoredAnchor, restoredTitle, omittedEnvelopeTail } of block) {
			if (restoredAudioKind) note(`clips[${String(index)}].kind`, 'Restored the missing audio clip kind from its verified source and saved track.');
			if (restoredLinearFadeIn) note(`clips[${String(index)}].fadeInShape`, 'Restored the linear incoming fade after finding an invalid shape.');
			if (restoredLinearFadeOut) note(`clips[${String(index)}].fadeOutShape`, 'Restored the linear outgoing fade after finding an invalid shape.');
			if (restoredSourceStart) note(`clips[${String(index)}].sourceStartFrame`, 'Restored the missing source start from exact audio trim bounds.');
			if (restoredTimelineBinMarker) note(`clips[${String(index)}].binItemId`, 'Restored the missing Project Bin field to its timeline value.');
			if (restoredAnchor) note(`clips[${String(index)}].anchor`, 'Restored the missing audio clip anchor from its saved timing coordinates.');
			if (restoredTitle) note(`clips[${String(index)}].title`,
				`Restored the missing ${clip.kind === 'video' ? 'picture' : 'audio'} clip title from its verified source name.`);
			if (omittedEnvelopeTail) {
				const { firstSlot, lastSlot } = omittedEnvelopeTail;
				const slots = firstSlot === lastSlot ? String(firstSlot) : `${String(firstSlot)}..${String(lastSlot)}`;
				note(`clips[${String(index)}].envelope[${slots}]`, 'Removed envelope data outside the saved clip extent.');
			}
		}
		return accepted;
	}
}

function restoreRecoveryLaneGroupAssignments(tracks: readonly DataRecord[], attempt: Admission): void {
	const groups = new Map<string, unknown[]>();
	for (const track of tracks) {
		if (typeof track.laneGroupId !== 'string' || !track.laneGroupId) continue;
		const members = groups.get(track.laneGroupId) ?? [];
		members.push(track.id);
		groups.set(track.laneGroupId, members);
	}
	const pairs = [...groups].filter(([, members]) => members.length === 2);
	let paired = false;
	// A repeated saved track can join competing groups. Preserve sequential ownership for it.
	if (pairs.length > 1 && new Set(tracks.map(track => track.id)).size === tracks.length) {
		const assignments = new Map<unknown, string>();
		for (const [group, members] of pairs) for (const id of members) assignments.set(id, group);
		paired = attempt('tracks.laneGroupId', draft => assign(draft, assignments), true, false);
	}
	for (const [group, members] of groups) {
		if (paired && members.length === 2) continue;
		const assignments = new Map(members.map(id => [id, group]));
		attempt(`tracks.laneGroupId[${group}]`, draft => assign(draft, assignments), true);
	}

	function assign(draft: DataRecord, assignments: ReadonlyMap<unknown, string>): void {
		draft.tracks = records(draft.tracks).map(track => {
			const laneGroupId = assignments.get(track.id);
			return laneGroupId === undefined ? track : { ...track, laneGroupId };
		});
	}
}

/** Restore each missing lane identity only when verified linked clips establish the saved relationship. */
export function repairSoundscaperRecoveryMediaLanes(saved: DataRecord, retainedSources: unknown,
	hasVerifiedAudio: (id: string) => boolean,
): Readonly<{ project: SoundscaperProject; slots: readonly number[] }> | null {
	const tracks = values(saved.tracks).map(record);
	const missing = tracks.flatMap((track, index) => track && (track.type === 'audio' || track.type === 'video')
		&& !Object.hasOwn(track, 'laneGroupId') ? [{ track, index }] : []);
	if (!missing.length) return null;
	const sourcesById = exactRecordIdIndex(records(retainedSources));
	if (!records(saved.sources).every(source => sourcesById.get(source.id))) return null;
	const sequences = records(saved.sequences);
	const clipsById = exactRecordIdIndex(records(saved.clips));
	const repaired = tracks.slice();
	try {
		for (const { track, index } of missing) {
			const partner = tracks[index + (track.type === 'video' ? 1 : -1)];
			if (!partner || partner.type !== (track.type === 'video' ? 'audio' : 'video') || typeof partner.laneGroupId !== 'string'
				|| typeof track.id !== 'string' || typeof partner.id !== 'string') return null;
			if (!sequences.some(sequence => {
				const owners = values(sequence.trackIds);
				return owners.includes(track.id) && owners.includes(partner.id);
			})) return null;
			const videoTrack = track.type === 'video' ? track : partner;
			const audioTrack = track.type === 'audio' ? track : partner;
			const audioByLink = exactRecordIdIndex(values(audioTrack.clipIds).flatMap(id => {
				const clip = clipsById.get(id);
				return clip?.kind === 'audio' && typeof clip.avLinkId === 'string' ? [{ id: clip.avLinkId, clip }] : [];
			}));
			const verifiedPair = values(videoTrack.clipIds).some(id => {
				const picture = clipsById.get(id);
				if (picture?.kind !== 'video' || typeof picture.id !== 'string' || typeof picture.avLinkId !== 'string') return false;
				const audio = audioByLink.get(picture.avLinkId)?.clip;
				const original = sourcesById.get(picture.sourceId);
				return typeof audio?.id === 'string' && typeof audio.sourceId === 'string' && hasVerifiedAudio(audio.sourceId)
					&& original?.kind === 'video' && typeof original.contentSha256 === 'string' && !externalMediaForSource(original);
			});
			if (!verifiedPair) return null;
			repaired[index] = { ...track, laneGroupId: partner.laneGroupId };
		}
		const project = { ...saved, tracks: repaired };
		return validateSoundscaperProject(project) ? { project, slots: missing.map(({ index }) => index) } : null;
	} catch { return null; }
}

/** Use the saved clip and owners before recovery removes any conflicting rows. */
function createSavedTimelineClipEvidence(saved: DataRecord, infersAudioTrack: (track: DataRecord) => boolean) {
	const clips = values(saved.clips);
	const clipsById = exactRecordIdIndex(records(clips));
	const tracks = records(saved.tracks);
	const tracksById = exactRecordIdIndex(tracks);
	const ownersByClipId = exactRecordIdIndex(tracks.flatMap(track => values(track.clipIds).map(id => ({ id, track }))));
	const savedSources = values(saved.sources);
	const sourceIds = new Set<unknown>();
	for (const clip of clipsById.values()) if (clip) sourceIds.add(clip.sourceId);
	const timelineSources: DataRecord[] = [];
	for (const value of savedSources) {
		const source = record(value);
		if (source && sourceIds.has(source.id)) timelineSources.push(source);
	}
	const sourcesById = exactRecordIdIndex(timelineSources);
	let binIds: Set<unknown> | undefined;
	return (clip: DataRecord, kind: unknown, index: number, ownerId: unknown) => {
		if ((kind !== 'audio' && kind !== 'video') || typeof clip.id !== 'string' || typeof clip.sourceId !== 'string') return null;
		const savedClip = clipsById.get(clip.id);
		const owner = ownersByClipId.get(clip.id)?.track;
		const source = sourcesById.get(clip.sourceId);
		if (!savedClip || savedClip !== clips[index] || savedClip.sourceId !== clip.sourceId
			|| !owner || owner.id !== ownerId || tracksById.get(ownerId) !== owner
			|| (owner.type !== kind && !(kind === 'audio' && infersAudioTrack(owner)))
			|| source?.kind !== kind) return null;
		const missingBinMarker = !Object.hasOwn(savedClip, 'binItemId');
		const missingKind = kind === 'audio' && !Object.hasOwn(savedClip, 'kind');
		const missingAnchor = kind === 'audio' && !Object.hasOwn(savedClip, 'anchor');
		const missingTitle = !Object.hasOwn(savedClip, 'title');
		const uniqueTimelineId = (missingKind || missingBinMarker || missingAnchor || missingTitle)
			&& !(binIds ??= new Set(records(record(saved.projectBin)?.clips).map(item => item.id))).has(clip.id);
		return { clip: savedClip, source, sourceId: clip.sourceId,
			missingKind: missingKind && uniqueTimelineId,
			missingBinMarker: missingBinMarker && uniqueTimelineId, missingAnchor: missingAnchor && uniqueTimelineId,
			missingTitle: missingTitle && uniqueTimelineId };
	};
}

/** A descriptor-only external picture cannot supply a title before its original bytes are acquired. */
function canRetitleRetainedPicture(source: DataRecord): boolean {
	if (typeof source.contentSha256 !== 'string') return false;
	try { return externalMediaForSource(source) === null; } catch { return false; }
}

function savedAudioClipAnchor(clip: DataRecord): 'sample' | 'musical' | null {
	if (typeof clip.timelineStartFrame === 'number' && typeof clip.durationFrames === 'number'
		&& clip.musicalStartBeat === null && clip.musicalDurationBeats === null && clip.musicalExtent === 'fixedSamples') return 'sample';
	if (!Object.hasOwn(clip, 'timelineStartFrame') && record(clip.musicalStartBeat)) return 'musical';
	return null;
}

function recoverSourceStart(clip: DataRecord, source: DataRecord): number | null {
	try {
		const frames = projectSafeInteger(source.frameCount, 1, 'source.frameCount');
		const duration = projectSafeInteger(clip.sourceDurationFrames, 1, 'clip.sourceDurationFrames');
		const minimum = projectSafeInteger(clip.trimStartFrames, 0, 'clip.trimStartFrames');
		const trailing = projectSafeInteger(clip.trimEndFrames, 0, 'clip.trimEndFrames');
		// The owning validator permits starts from the leading trim through the remaining source frames.
		return minimum === frames - duration - trailing ? minimum : null;
	} catch { return null; }
}

/** Retain the verified prefix of an ordered envelope on a clip with a saved sample extent. */
function repairClipEnvelopeExtent(clip: DataRecord): Readonly<{ points: readonly unknown[]; omittedTail: OmittedEnvelopeTail }> | null {
	const duration = clip.durationFrames;
	if (typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration <= 0 || !Array.isArray(clip.envelope)
		|| (clip.anchor !== 'sample' && (clip.anchor !== 'musical' || clip.musicalExtent !== 'fixedSamples'))) return null;
	const points: readonly unknown[] = clip.envelope;
	const lastFrame = record(points.at(-1))?.frame;
	if (typeof lastFrame !== 'number' || lastFrame <= duration) return null;
	try { validateProjectEnvelope(points, 'clip.envelope'); }
	catch { return null; }
	const end = points.findIndex(point => Number(record(point)?.frame) > duration);
	// An existing endpoint fixes interpolation inside the clip independently of the trailing points.
	if (end <= 0 || record(points[end - 1])?.frame !== duration) return null;
	return { points: points.slice(0, end), omittedTail: { firstSlot: end, lastSlot: points.length - 1 } };
}

function values(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function record(value: unknown): DataRecord | null { return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null; }
function records(value: unknown): DataRecord[] { return values(value).map(record).filter((row): row is DataRecord => row !== null); }
