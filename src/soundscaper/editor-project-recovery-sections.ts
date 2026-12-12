/* SPDX-License-Identifier: AGPL-3.0-only */

import { normalizeLoudness } from '../common/editor/broadcast-wave-normalization.ts';
import type { BextLoudnessField } from '../common/editor/broadcast-wave.ts';
import { normalizeCartMetadata } from '../common/editor/cart-metadata.ts';
import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import { normalizeIxmlMetadata, parseIxmlPayload } from '../common/editor/ixml.ts';
import { createMasteringSequenceV23, MASTERING_SEQUENCE_LIMITS, type MasteringSequenceV23 } from '../common/editor/mastering-sequence.ts';
import type { ProjectRecoveryReasonCode } from '../common/editor/project-recovery-reason.ts';
import { projectSafeInteger } from '../common/editor/project-validation-primitives.ts';
import { isSequenceDropFrameRate } from '../common/editor/sequence-timecode.ts';
import { SESSION_SNAPSHOT_LIMIT, SESSION_SNAPSHOT_NAME_LIMIT, sessionSnapshotName } from '../common/editor/session-snapshots.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import { SUBPROJECT_LIMIT } from '../common/editor/subprojects.ts';
import { AUDIO_EDITOR_TIMELINE_ANNOTATION_COLORS, AUDIO_EDITOR_TIMELINE_ANNOTATION_LIMITS } from '../common/editor/timeline-annotation.ts';
import { TRACK_PLAYLIST_LIMIT, trackPlaylistName } from '../common/editor/track-playlist-records.ts';
import { repairSoundscaperRecoveryTakeMedia } from './editor-project-recovery-takes.ts';
import { repairTempoEventRates, repairTrailingSignatureDenominators } from './editor-project-recovery-timing.ts';
import type { SoundscaperProjectRecoveryChange } from './editor-project-recovery-types.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from './editor-project.ts';

type DataRecord = Record<string, unknown>;
type Admission = (path: string, update: (draft: DataRecord) => void, relationships?: boolean, reportFailure?: boolean) => boolean;
type RepairCollectionItem = (item: unknown, path: string, admit: (candidate: unknown) => boolean) => boolean;
type PlaylistOmission = Required<SoundscaperProjectRecoveryChange>;
type BinPairMember = Readonly<{ index: number; clip: DataRecord; restoredLink?: true }>;
const ALTERNATIVES = ['subprojects', 'trackPlaylists', 'sessionSnapshots'] as const;
const BEXT_LOUDNESS_FIELDS = ['loudnessValue', 'loudnessRange', 'maxTruePeakLevel', 'maxMomentaryLoudness', 'maxShortTermLoudness'] as const satisfies readonly BextLoudnessField[];

/** Restore independent fields when one damaged field keeps a complete section from being admitted. */
export function restoreRecoveryRecord(section: 'metadata' | 'master' | 'view', value: unknown, attempt: Admission,
	note: (path: string, reason: string) => void,
): void {
	const saved = record(value);
	const base = saved && { ...saved };
	if (section === 'metadata' && base) for (const key of ALTERNATIVES) delete base[key];
	if (attempt(section, draft => { draft[section] = base ?? value; }, false, !base) || !base) return;
	for (const [key, field] of Object.entries(base)) {
		const path = `${section}.${key}`;
		const restore = (draft: DataRecord, candidate: unknown): void => { draft[section] = { ...record(draft[section]), [key]: candidate }; };
		const repaired = section === 'metadata' && key === 'bext' ? repairBextLoudness(field) : null;
		if (repaired && attempt(path, draft => { restore(draft, repaired.bext); }, false, false)) {
			for (const measurement of repaired.cleared) note(`${path}.${measurement}`, 'Cleared an invalid Broadcast Wave loudness measurement.');
			continue;
		}
		const ixml = section === 'metadata' && key === 'ixml' ? repairIxmlSyncPointCounts(field) : null;
		if (ixml && attempt(path, draft => { restore(draft, ixml.value); }, false, false)) {
			for (const index of ixml.slots) note(`${path}.syncPoints[${String(index)}].sampleCount`, 'Restored an invalid iXML sync point count from the saved recorder XML.');
			continue;
		}
		const cart = section === 'metadata' && key === 'cart' ? repairCartPostTimers(field) : null;
		if (cart && attempt(path, draft => { restore(draft, cart.value); }, false, false)) {
			for (const index of cart.omitted) note(`${path}.postTimers[${String(index)}]`, 'Omitted an invalid CART post timer.');
			continue;
		}
		attempt(path, draft => { restore(draft, field); });
	}
}

function repairBextLoudness(value: unknown): Readonly<{ bext: DataRecord; cleared: readonly BextLoudnessField[] }> | null {
	const bext = record(value);
	if (bext?.version !== 2) return null;
	const cleared = BEXT_LOUDNESS_FIELDS.filter(field => !canonicalBextLoudness(bext[field], field));
	if (!cleared.length) return null;
	return { bext: { ...bext, ...Object.fromEntries(cleared.map(field => [field, null])) }, cleared };
}

function canonicalBextLoudness(value: unknown, field: BextLoudnessField): boolean {
	if (value === null) return true;
	if (typeof value !== 'number') return false;
	try { return Object.is(value, normalizeLoudness(value, field)); }
	catch { return false; }
}

/** Use the saved recorder XML when it agrees with every undamaged projected field. */
function repairIxmlSyncPointCounts(value: unknown): Readonly<{ value: DataRecord; slots: readonly number[] }> | null {
	const saved = record(value);
	if (typeof saved?.rawXml !== 'string' || !saved.rawXml || !Array.isArray(saved.syncPoints)) return null;
	const points: readonly unknown[] = saved.syncPoints;
	const slots: number[] = [];
	for (const [index, value] of points.entries()) {
		const point = record(value);
		if (!point) return null;
		try { normalizeIxmlMetadata({ syncPoints: [{ sampleCount: point.sampleCount as string }] }); }
		catch { slots.push(index); }
	}
	if (!slots.length) return null;
	try {
		const parsed = parseIxmlPayload(new TextEncoder().encode(saved.rawXml));
		if (parsed.syncPoints.length !== points.length) return null;
		const syncPoints = points.slice();
		for (const index of slots) syncPoints[index] = { ...record(points[index]), sampleCount: parsed.syncPoints[index]!.sampleCount };
		const repaired = { ...saved, syncPoints };
		return sameProjectSnapshot(repaired, parsed) ? { value: repaired, slots } : null;
	} catch { return null; }
}

/** Isolate malformed post timers within the original eight-slot CART inventory. */
function repairCartPostTimers(value: unknown): Readonly<{ value: DataRecord; omitted: readonly number[] }> | null {
	const cart = record(value);
	if (!Array.isArray(cart?.postTimers) || cart.postTimers.length > 8) return null;
	const timers: readonly unknown[] = cart.postTimers;
	const retained: DataRecord[] = [];
	const omitted: number[] = [];
	for (const [index, value] of timers.entries()) {
		const timer = record(value);
		if (!timer) return null;
		try {
			normalizeCartMetadata({ postTimers: [{ usage: timer.usage as string, value: timer.value as number }] });
			retained.push(timer);
		} catch { omitted.push(index); }
	}
	return omitted.length ? { value: { ...cart, postTimers: retained }, omitted } : null;
}

/** Use the disabled default only when the saved loop bounds admit unchanged. */
export function restoreRecoveryLoop(value: unknown, attempt: Admission, note: (path: string, reason: string) => void): void {
	const loop = record(value);
	if (loop && typeof loop.enabled !== 'boolean' && attempt('loop', draft => {
		draft.loop = { ...loop, enabled: false };
	}, false, false)) {
		note('loop.enabled', 'Disabled an invalid loop flag while preserving the saved range.');
		return;
	}
	attempt('loop', draft => { draft.loop = value; });
}

/** Restore each authoritative clock with a matching legacy projection. */
export function restoreRecoveryTiming(raw: DataRecord, attempt: Admission, note: (path: string, reason: string) => void): void {
	const fields = ['tempoMap', 'signatureMap'] as const;
	const timingPath = 'tempo, tempoMap, signatureMap';
	const restoreMaps = (draft: DataRecord): void => { for (const field of fields) draft[field] = raw[field]; };
	if (attempt(timingPath, draft => {
		restoreMaps(draft);
		draft.tempo = raw.tempo;
	}, false, false)) return;

	const detected = record(raw.tempo)?.detected === true;
	const projectLegacyTiming = (draft: DataRecord) => {
		// The factory derives the compatibility values. Admission still tests the exact saved maps.
		const project = createSoundscaperProject({ id: String(draft.id), sampleRate: Number(draft.sampleRate),
			tempo: { detected }, tempoMap: draft.tempoMap, signatureMap: draft.signatureMap,
		});
		draft.tempo = project.tempo;
		return project;
	};
	if (attempt(timingPath, draft => {
		restoreMaps(draft);
		projectLegacyTiming(draft);
	}, false, false)) {
		note('tempo', 'Rebuilt the legacy tempo and signature values from the authoritative timing maps.');
		return;
	}
	for (const field of fields) {
		const restoreField = (draft: DataRecord): void => {
			draft[field] = raw[field];
			projectLegacyTiming(draft);
		};
		if (attempt(field, restoreField, false, false)) continue;
		const repaired = field === 'tempoMap' ? repairTempoEventRates(raw.tempoMap) : repairTrailingSignatureDenominators(raw.signatureMap);
		if (repaired && attempt(field, draft => {
			// Check the original positions, IDs and other fields before omitting any events.
			draft[field] = repaired.withHeldEvents;
			const proof = projectLegacyTiming(draft);
			validateSoundscaperProject({ ...proof, [field]: repaired.withHeldEvents });
			draft[field] = repaired.retained;
		}, false, false)) {
			const property = field === 'tempoMap' ? 'bpm' : 'denominator';
			const reason = field === 'tempoMap' ? 'Omitted a tempo event with an invalid BPM and held the previous tempo.'
				: 'Omitted a trailing signature event with an invalid denominator and held the previous meter.';
			for (const slot of repaired.omitted) note(`${field}.events[${String(slot)}].${property}`, reason);
			for (const slot of repaired.normalized ?? []) {
				note(`tempoMap.events[${String(slot)}].bpm`, 'Reduced an equivalent tempo fraction without changing its BPM.');
			}
			continue;
		}
		attempt(field, restoreField);
	}
}

/** Restore valid runs in order. These collections reference already admitted owners. */
export function restoreRecoveryCollection(field: 'timelineAnnotations' | 'automationLanes' | 'masteringSequences', value: unknown, attempt: Admission,
	repairItem?: RepairCollectionItem,
): void {
	if (!Array.isArray(value) || !value.length) return;
	const items: readonly unknown[] = value;
	const admit = (start: number, end: number, reportFailure: boolean): boolean => attempt(`${field}[${String(start)}]`, draft => {
		const current = draft[field] as readonly unknown[];
		draft[field] = [...current, ...items.slice(start, end)];
	}, false, reportFailure);
	if (items.length === 1) { restoreItem(0); return; }
	if (admit(0, items.length, false)) return;
	restoreRange(0, items.length);

	function restoreItem(index: number): void {
		if (repairItem) {
			if (admit(index, index + 1, false)) return;
			const path = `${field}[${String(index)}]`;
			if (repairItem(items[index], path, candidate => attempt(path, draft => {
				draft[field] = [...draft[field] as readonly unknown[], candidate];
			}, false, false))) return;
		}
		admit(index, index + 1, true);
	}

	function restoreRange(start: number, end: number): void {
		// Small runs use individual admission to bound extra attempts on heavily damaged lists.
		if (end - start <= 8) {
			for (let index = start; index < end; index += 1) restoreItem(index);
			return;
		}
		const middle = start + Math.floor((end - start) / 2);
		if (!admit(start, middle, false)) restoreRange(start, middle);
		if (!admit(middle, end, false)) restoreRange(middle, end);
	}
}

/** Restore verified Project Bin clips, admitting a pair together when a missing bin link marker needs repair. */
export function restoreSoundscaperRecoveryProjectBin(saved: readonly unknown[], clips: readonly unknown[], slots: readonly number[],
	attempt: Admission, note: (path: string, reason: string) => void,
): void {
	const setClips = (draft: DataRecord, items: readonly unknown[]): void => {
		draft.projectBin = { ...record(draft.projectBin), clips: items };
	};
	if (clips.length > 1 && attempt('projectBin.clips', draft => { setClips(draft, clips); }, false, false)) return;
	const repairs = recoverableBinPairs(saved, new Set(slots));
	const paired = new Set<number>();
	const admittedSlots: number[] = [];
	for (const [position, clip] of clips.entries()) {
		const slot = slots[position]!;
		if (paired.has(slot)) continue;
		const path = `projectBin.clips[${String(slot)}]`;
		const append = (draft: DataRecord, additions: readonly unknown[]): void => {
			const current = record(draft.projectBin)?.clips as readonly unknown[];
			setClips(draft, [...current, ...additions]);
		};
		const pair = repairs.get(slot);
		if (pair && attempt(path, draft => { append(draft, pair.map(member => member.clip)); }, false, false)) {
			for (const { index, restoredLink } of pair) {
				paired.add(index);
				admittedSlots.push(index);
				if (restoredLink) note(`projectBin.clips[${String(index)}].avLinkId`, 'Restored the empty timeline link field for a verified Project Bin pair.');
			}
			continue;
		}
		if (attempt(path, draft => { append(draft, [clip]); })) admittedSlots.push(slot);
	}
	if (!admittedSlots.some((slot, position) => position > 0 && admittedSlots[position - 1]! > slot)) return;
	const originalOrder = admittedSlots.map((slot, position) => ({ slot, position })).sort((left, right) => left.slot - right.slot);
	attempt('projectBin.clips', draft => {
		const current = record(draft.projectBin)?.clips as readonly unknown[];
		setClips(draft, originalOrder.map(({ position }) => current[position]));
	});
}

function recoverableBinPairs(saved: readonly unknown[], availableSlots: ReadonlySet<number>): ReadonlyMap<number, readonly BinPairMember[]> {
	const records = saved.map(record);
	const byId = exactRecordIdIndex(records.filter(clip => clip !== null));
	const byItem = new Map<string, BinPairMember[]>();
	for (const [index, clip] of records.entries()) {
		if (typeof clip?.binItemId !== 'string' || !clip.binItemId) continue;
		const member = { index, clip };
		const item = byItem.get(clip.binItemId);
		if (item) item.push(member);
		else byItem.set(clip.binItemId, [member]);
	}
	const repairs = new Map<number, readonly BinPairMember[]>();
	for (const members of byItem.values()) {
		if (members.length !== 2 || !members.some(({ clip }) => clip.kind === 'video') || !members.some(({ clip }) => clip.kind === 'audio')) continue;
		if (!members.every(({ index, clip }) => availableSlots.has(index) && typeof clip.id === 'string'
			&& byId.get(clip.id) === clip && (clip.avLinkId === null || !Object.hasOwn(clip, 'avLinkId')))) continue;
		if (members.every(({ clip }) => Object.hasOwn(clip, 'avLinkId'))) continue;
		const pair = members.map<BinPairMember>(member => Object.hasOwn(member.clip, 'avLinkId') ? member : {
			...member, clip: { ...member.clip, avLinkId: null }, restoredLink: true,
		});
		repairs.set(members[0]!.index, pair);
	}
	return repairs;
}

/** Restore an annotation with the ordinary automatic color if its saved identity and batch owner agree. */
export function restoreSoundscaperRecoveryAnnotations(value: unknown, attempt: Admission, note: (path: string, reason: string) => void): void {
	if (!Array.isArray(value)) return;
	const annotations: readonly unknown[] = value;
	let authority: ReturnType<typeof recoveryAnnotationAuthority> | undefined;
	restoreRecoveryCollection('timelineAnnotations', annotations, attempt, (item, path, admit) => {
		const annotation = record(item);
		if (typeof annotation?.id !== 'string' || annotations.length > AUDIO_EDITOR_TIMELINE_ANNOTATION_LIMITS.maximumAnnotations
			|| AUDIO_EDITOR_TIMELINE_ANNOTATION_COLORS.some(color => color === annotation.color)) return false;
		authority ??= recoveryAnnotationAuthority(annotations);
		if (authority.byId.get(annotation.id) !== annotation || (typeof annotation.batchId === 'string'
			&& authority.batchOwners.get(annotation.batchId) !== annotation.sequenceId)) return false;
		if (!admit({ ...annotation, color: 'auto' })) return false;
		note(`${path}.color`, 'Reset an invalid annotation color to automatic.');
		return true;
	});
}

function recoveryAnnotationAuthority(items: readonly unknown[]) {
	const rows = items.map(record).filter(row => row !== null);
	const batchOwners = new Map<string, string | null>();
	for (const { batchId, sequenceId } of rows) {
		if (typeof batchId !== 'string') continue;
		const owner = batchOwners.get(batchId);
		batchOwners.set(batchId, typeof sequenceId === 'string' && (owner === undefined || owner === sequenceId) ? sequenceId : null);
	}
	return { byId: exactRecordIdIndex(rows), batchOwners };
}

/** Recover malformed gaps while retaining the authored mastering order and region references. */
export function restoreSoundscaperRecoveryMastering(value: unknown, attempt: Admission, note: (path: string, reason: string) => void): void {
	if (!Array.isArray(value) || !value.length) return;
	const sequences: readonly unknown[] = value;
	let byId: ReadonlyMap<unknown, DataRecord | null> | undefined;
	restoreRecoveryCollection('masteringSequences', sequences, attempt, (item, path, admit) => {
		const sequence = record(item);
		if (typeof sequence?.id !== 'string' || !Array.isArray(sequence.entries)
			|| sequence.entries.length > MASTERING_SEQUENCE_LIMITS.maximumEntries) return false;
		const entries: readonly unknown[] = sequence.entries;
		const reset: number[] = [];
		const repaired = entries.map((value, index) => {
			const entry = record(value);
			const gap = entry?.gapBeforeFrames;
			if (gap == null || (typeof gap === 'number' && Number.isSafeInteger(gap)
				&& gap >= 0 && gap <= MASTERING_SEQUENCE_LIMITS.maximumGapFrames)) return value;
			reset.push(index);
			return { ...entry, gapBeforeFrames: undefined };
		});
		if (!reset.length) return false;
		byId ??= exactRecordIdIndex(sequences.map(record).filter(candidate => candidate !== null));
		if (byId.get(sequence.id) !== sequence) return false;
		let canonical: MasteringSequenceV23;
		try { canonical = createMasteringSequenceV23({ ...sequence, entries: repaired }); }
		catch { return false; }
		for (const index of reset) {
			repaired[index] = { ...record(repaired[index]), gapBeforeFrames: canonical.entries[index]!.gapBeforeFrames };
		}
		if (!admit({ ...sequence, entries: repaired })) return false;
		for (const index of reset) note(`${path}.entries[${String(index)}].gapBeforeFrames`, 'Reset an invalid mastering gap to its default.');
		return true;
	});
}

/** Alternatives can only be validated after their source inventory and timeline owners exist. */
export function restoreSoundscaperRecoveryAlternatives(
	value: unknown, sources: SoundscaperProject['sources'], attempt: Admission,
	note: (path: string, reason: string, reasonCode: ProjectRecoveryReasonCode) => void,
): void {
	const saved = record(value);
	if (!saved) return;
	const availableSources = new Set(sources.map(({ id }) => id));
	for (const key of ALTERNATIVES) {
		if (!Object.hasOwn(saved, key)) continue;
		const entries = saved[key];
		const path = `metadata.${key}`;
		const install = (draft: DataRecord, value: unknown): void => { draft.metadata = { ...record(draft.metadata), [key]: value }; };
		if (attempt(path, draft => { install(draft, entries); }, false, !Array.isArray(entries)) || !Array.isArray(entries)) continue;
		const snapshotsById = key === 'sessionSnapshots' && entries.length <= SESSION_SNAPSHOT_LIMIT
			? exactRecordIdIndex(entries.map(record).filter(snapshot => snapshot !== null)) : null;
		const recoverSubprojectTitle = key === 'subprojects' && entries.length <= SUBPROJECT_LIMIT
			? createSubprojectTitleRecovery(entries, sources) : null;
		const playlistOwners = key === 'trackPlaylists'
			? exactRecordIdIndex(entries.map(entry => ({ id: record(entry)?.trackId, entry }))) : null;
		for (const [index, entry] of entries.entries()) {
			const entryPath = `${path}[${String(index)}]`;
			const append = (draft: DataRecord, entry: unknown): void => {
				const current = record(draft.metadata)?.[key];
				install(draft, [...(Array.isArray(current) ? current : []), entry]);
			};
			const retitled = recoverSubprojectTitle?.(entry);
			if (retitled && attempt(entryPath, draft => { append(draft, retitled); }, false, false)) {
				note(`${entryPath}.title`, 'Restored the missing subproject title from the verified audio source.', 'data-reset');
				continue;
			}
			const snapshot = snapshotsById ? record(entry) : null;
			if (snapshot && snapshotsById?.get(snapshot.id) === snapshot) {
				const renamed = repairSessionSnapshotName(snapshot);
				if (renamed && attempt(entryPath, draft => { append(draft, renamed); }, false, false)) {
					note(`${entryPath}.name`, 'Reset an invalid session snapshot name.', 'data-reset');
					continue;
				}
			}
			const collection = key === 'trackPlaylists' ? record(entry) : null;
			const playlists: readonly unknown[] | null = Array.isArray(collection?.playlists) ? collection.playlists : null;
			const active = playlists && playlists.length <= TRACK_PLAYLIST_LIMIT
				? recoverActivePlaylistIndex(playlists, collection?.activeId) : -1;
			const activePlaylist = record(playlists?.[active]);
			const partial = collection !== null && playlists !== null && activePlaylist !== null;
			if (attempt(entryPath, draft => { append(draft, entry); }, false, !partial) || !partial) continue;
			const namedActive = repairPlaylistName(activePlaylist);
			const recoveredActive = { ...namedActive, state: null };
			const recoveredCollection = { ...collection, activeId: activePlaylist.id };
			if (!attempt(entryPath, draft => { append(draft, { ...recoveredCollection, playlists: [recoveredActive] }); })) continue;
			if (recoveredCollection.activeId !== collection.activeId) {
				note(`${entryPath}.activeId`, 'Restored the active playlist ID from its live timeline marker.', 'data-reset');
			}
			if (namedActive !== activePlaylist) {
				note(`${entryPath}.playlists[${String(active)}].name`, 'Reset an invalid active playlist name.', 'data-reset');
			}
			if (!Object.hasOwn(activePlaylist, 'state')) {
				note(`${entryPath}.playlists[${String(active)}].state`, 'Restored the live timeline marker for the active playlist.', 'data-reset');
			}
			const accepted = new Map<number, unknown>([[active, recoveredActive]]);
			const playlistsById = playlistOwners?.get(collection.trackId)?.entry === entry
				? exactRecordIdIndex(playlists.map(record).filter(playlist => playlist !== null)) : null;
			for (const [playlistIndex, playlist] of playlists.entries()) {
				if (playlistIndex === active) continue;
				const playlistPath = `${entryPath}.playlists[${String(playlistIndex)}]`;
				const dormant = record(playlist);
				const named = dormant && playlistsById?.get(dormant.id) === dormant && record(dormant.state)
					? repairPlaylistName(dormant) : playlist;
				const repaired = repairDormantPlaylist(named, availableSources, playlistPath);
				accepted.set(playlistIndex, repaired?.playlist ?? named);
				const surviving = playlists.flatMap((_, index) => accepted.has(index) ? [accepted.get(index)] : []);
				if (!attempt(playlistPath, draft => {
					const current = record(draft.metadata)?.[key] as unknown[];
					install(draft, [...current.slice(0, -1), { ...recoveredCollection, playlists: surviving }]);
				})) {
					accepted.delete(playlistIndex);
					continue;
				}
				if (named !== playlist) note(`${playlistPath}.name`, 'Reset an invalid dormant playlist name.', 'data-reset');
				for (const change of repaired?.omissions ?? []) note(change.path, change.reason, change.reasonCode);
			}
		}
	}
}

function createSubprojectTitleRecovery(entries: readonly unknown[], sources: SoundscaperProject['sources']) {
	const links = entries.map(record).filter(link => link !== null);
	const linksById = exactRecordIdIndex(links);
	const linksBySource = exactRecordIdIndex(links.map(link => ({ id: link.sourceId, link })));
	const sourcesById = exactRecordIdIndex(sources);
	return (value: unknown): DataRecord | null => {
		const link = record(value);
		if (typeof link?.id !== 'string' || typeof link.sourceId !== 'string' || Object.hasOwn(link, 'title')
			|| linksById.get(link.id) !== link || linksBySource.get(link.sourceId)?.link !== link) return null;
		const source = sourcesById.get(link.sourceId);
		// Use the publication limit for a title derived from the admitted proxy.
		const title = source?.kind === 'audio' ? source.name.slice(0, 256) : '';
		return title ? { ...link, title } : null;
	};
}

function repairSessionSnapshotName(snapshot: DataRecord): DataRecord | null {
	if (typeof snapshot.id !== 'string' || !snapshot.id) return null;
	try { sessionSnapshotName(snapshot.name); return null; }
	catch {
		const label = snapshot.id.trim().slice(0, SESSION_SNAPSHOT_NAME_LIMIT) || 'Untitled';
		return { ...snapshot, name: sessionSnapshotName(label) };
	}
}

function recoverActivePlaylistIndex(playlists: readonly unknown[], activeId: unknown): number {
	let marker = -1;
	let ambiguous = false;
	for (const [index, entry] of playlists.entries()) {
		const playlist = record(entry);
		if (playlist?.state !== null) continue;
		if (typeof activeId === 'string' && playlist.id === activeId) return index;
		if (marker === -1) marker = index;
		else ambiguous = true;
	}
	if (ambiguous || marker !== -1 || typeof activeId !== 'string') return ambiguous ? -1 : marker;
	const declared = playlists.findIndex(entry => record(entry)?.id === activeId);
	const playlist = record(playlists[declared]);
	// With no live marker, only an unambiguous declared entry missing its state can use the live timeline.
	return playlist && !Object.hasOwn(playlist, 'state')
		&& !playlists.slice(declared + 1).some(entry => record(entry)?.id === activeId) ? declared : -1;
}

function repairPlaylistName(playlist: DataRecord): DataRecord {
	try { trackPlaylistName(playlist.name); return playlist; }
	catch { return { ...playlist, name: 'Recovered playlist' }; }
}

function repairDormantPlaylist(value: unknown, availableSources: ReadonlySet<string>, path: string):
	Readonly<{ playlist: DataRecord; omissions: readonly PlaylistOmission[] }> | null {
	const playlist = record(value);
	const state = record(playlist?.state);
	if (!state || !Array.isArray(state.clips) || !Array.isArray(state.takeGroups)) return null;
	const omissions: PlaylistOmission[] = [];
	const savedClips: readonly unknown[] = state.clips;
	const records = savedClips.map(record);
	const clipById = exactRecordIdIndex(records.filter(clip => clip !== null));
	const clips = savedClips.filter((_, index) => {
		const clip = records[index];
		const sourceId = clip?.sourceId;
		const clipPath = `${path}.state.clips[${String(index)}]`;
		if (typeof sourceId === 'string' && !availableSources.has(sourceId)) {
			omissions.push({ path: clipPath, reason: 'Removed a playlist clip whose media is unavailable.', reasonCode: 'clip-media-unavailable' });
			return false;
		}
		// A beat extent has no saved frame duration, and a duplicate ID cannot identify a clip to omit.
		if (clip?.kind !== 'audio' || typeof clip.id !== 'string' || !clip.id || clipById.get(clip.id) !== clip
			|| (clip.anchor !== 'sample' && (clip.anchor !== 'musical' || clip.musicalExtent !== 'fixedSamples'))) return true;
		try { projectSafeInteger(clip.durationFrames, 1, `${clipPath}.durationFrames`); }
		catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			omissions.push({ path: clipPath, reason: `Removed an invalid playlist clip: ${message}`, reasonCode: 'data-reset' });
			return false;
		}
		return true;
	});
	const takeGroups = repairSoundscaperRecoveryTakeMedia(state.takeGroups, availableSources, `${path}.state.takeGroups`,
		(path, reason, reasonCode) => { omissions.push({ path, reason, reasonCode }); });
	if (!omissions.length || (!clips.length && !takeGroups.length)) return null;
	return { playlist: { ...playlist, state: { ...state, clips, takeGroups } }, omissions };
}

/** Restore surviving sequence clocks before any track is admitted. */
export function restoreSoundscaperRecoverySequences(raw: DataRecord, attempt: Admission, note: (path: string, reason: string) => void): void {
	const rows: readonly unknown[] = Array.isArray(raw.sequences) ? raw.sequences : [];
	const empty = rows.map(value => {
		const sequence = record(value);
		return sequence ? { ...sequence, trackIds: [], trackNodes: [] } : value;
	});
	if (attempt('sequences', draft => { draft.sequences = empty; draft.primarySequenceId = raw.primarySequenceId; }, false, empty.length === 0)) return;
	let restored = false;
	let byId: ReadonlyMap<unknown, DataRecord | null> | undefined;
	const append = (draft: DataRecord, sequence: unknown): void => {
		draft.sequences = restored ? [...(draft.sequences as unknown[]), sequence] : [sequence];
		const id = record(sequence)?.id;
		if (!restored || id === raw.primarySequenceId) draft.primarySequenceId = id;
	};
	for (const [index, item] of empty.entries()) {
		const path = `sequences[${String(index)}]`;
		const sequence = record(item);
		const rate = record(sequence?.rate);
		if (typeof sequence?.id === 'string' && !Object.hasOwn(sequence, 'dropFrame') && typeof rate?.num === 'number'
			&& typeof rate.den === 'number' && !isSequenceDropFrameRate({ num: rate.num, den: rate.den })) {
			byId ??= exactRecordIdIndex(empty.map(record).filter(candidate => candidate !== null));
			if (byId.get(sequence.id) === sequence && attempt(path, draft => { append(draft, { ...sequence, dropFrame: false }); }, false, false)) {
				note(`${path}.dropFrame`, 'Restored the missing non-drop flag for the saved sequence rate.');
				restored = true;
				continue;
			}
		}
		if (attempt(path, draft => { append(draft, item); })) restored = true;
	}
}

function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}
