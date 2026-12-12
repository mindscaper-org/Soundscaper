/* SPDX-License-Identifier: AGPL-3.0-only */

import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';

type DataRecord = Record<string, unknown>;
type Admission = (path: string, update: (draft: DataRecord) => void, relationships?: boolean, reportFailure?: boolean) => boolean;
type OwnedClip = Readonly<{ clip: DataRecord; index: number; restoredLinearFadeIn?: true }>;

/** Rebuild relationships that cannot pass document validation one member at a time. */
export function restoreSoundscaperRecoveryClipGroups(
	raw: DataRecord,
	acceptedTracks: ReadonlySet<string>,
	attempt: Admission,
	note: (path: string, reason: string) => void,
	clipSlots?: readonly number[],
): void {
	const tracks = records(raw.tracks).filter(track => acceptedTracks.has(String(track.id)));
	const groups = new Map<string, DataRecord[]>();
	for (const track of tracks) {
		if (typeof track.laneGroupId !== 'string' || !track.laneGroupId) continue;
		const members = groups.get(track.laneGroupId) ?? [];
		members.push(track); groups.set(track.laneGroupId, members);
	}
	for (const [id, members] of groups) {
		const ids = new Set(members.map(track => track.id));
		attempt(`tracks.laneGroupId[${id}]`, draft => {
			draft.tracks = records(draft.tracks).map(track => ids.has(track.id) ? { ...track, laneGroupId: id } : track);
		}, true);
	}
	const ownerByClipId = new Map<unknown, unknown>();
	const ambiguousOwners = new Set<unknown>();
	for (const track of tracks) for (const id of values(track.clipIds)) {
		if (ownerByClipId.has(id) && ownerByClipId.get(id) !== track.id) ambiguousOwners.add(id);
		else ownerByClipId.set(id, track.id);
	}
	const orderedByTrack = new Map(tracks.map(track => [track.id, values(track.clipIds)]));
	const savedClips = values(raw.clips);
	let clipsById: ReadonlyMap<unknown, DataRecord | null> | undefined;
	const clips = savedClips.map((value, position): OwnedClip | null => {
		const clip = record(value);
		if (!clip || !ownerByClipId.has(clip.id) || ambiguousOwners.has(clip.id)) return null;
		const index = clipSlots?.[position] ?? position;
		const shape = clip.fadeInShape;
		if (clip.kind === 'audio' && shape !== undefined && (typeof shape !== 'number' || !(shape >= 0.15 && shape <= 6))) {
			clipsById ??= exactRecordIdIndex(records(savedClips));
			if (clipsById.get(clip.id) === clip) {
				// An omitted shape uses the existing Linear fade.
				const repaired = { ...clip };
				delete repaired.fadeInShape;
				return { clip: repaired, index, restoredLinearFadeIn: true };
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
		if (accepted) for (const { index, restoredLinearFadeIn } of block) {
			if (restoredLinearFadeIn) note(`clips[${String(index)}].fadeInShape`, 'Restored the linear incoming fade after finding an invalid shape.');
		}
		return accepted;
	}
}

function values(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function record(value: unknown): DataRecord | null { return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null; }
function records(value: unknown): DataRecord[] { return values(value).map(record).filter((row): row is DataRecord => row !== null); }
