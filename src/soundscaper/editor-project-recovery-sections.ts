/* SPDX-License-Identifier: AGPL-3.0-only */

import { normalizeLoudness } from '../common/editor/broadcast-wave-normalization.ts';
import type { BextLoudnessField } from '../common/editor/broadcast-wave.ts';
import { normalizeCartMetadata } from '../common/editor/cart-metadata.ts';
import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import { normalizeIxmlMetadata, parseIxmlPayload } from '../common/editor/ixml.ts';
import { createMasteringSequenceV23, MASTERING_SEQUENCE_LIMITS, type MasteringSequenceV23 } from '../common/editor/mastering-sequence.ts';
import { validateProjectMasteringSequence } from '../common/editor/mastering-sequence-regions.ts';
import type { ProjectRecoveryReasonCode } from '../common/editor/project-recovery-reason.ts';
import { isSequenceDropFrameRate } from '../common/editor/sequence-timecode.ts';
import { SESSION_SNAPSHOT_LIMIT, SESSION_SNAPSHOT_NAME_LIMIT, sessionSnapshotName } from '../common/editor/session-snapshots.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import { SUBPROJECT_LIMIT } from '../common/editor/subprojects.ts';
import { AUDIO_EDITOR_TIMELINE_ANNOTATION_COLORS, AUDIO_EDITOR_TIMELINE_ANNOTATION_LIMITS } from '../common/editor/timeline-annotation.ts';
import { TRACK_PLAYLIST_LIMIT } from '../common/editor/track-playlist-records.ts';
import { repairRecoveryPlaylistName, restoreRecoveryDormantPlaylists } from './editor-project-recovery-dormant-playlists.ts';
import { repairTempoEvents, repairTrailingSignatureEvents } from './editor-project-recovery-timing.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from './editor-project.ts';

type DataRecord = Record<string, unknown>;
type Admission = (path: string, update: (draft: DataRecord) => void, relationships?: boolean, reportFailure?: boolean) => boolean;
type RepairCollectionItem = (item: unknown, path: string, admit: (candidate: unknown) => boolean) => boolean;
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
		const repaired = field === 'tempoMap' ? repairTempoEvents(raw.tempoMap) : repairTrailingSignatureEvents(raw.signatureMap);
		if (repaired && attempt(field, draft => {
			// Check the original positions, IDs and other fields before omitting any events.
			draft[field] = repaired.withHeldEvents;
			const proof = projectLegacyTiming(draft);
			validateSoundscaperProject({ ...proof, [field]: repaired.withHeldEvents });
			draft[field] = repaired.retained;
		}, false, false)) {
			for (const slot of repaired.omitted) {
				const property = field === 'tempoMap' ? 'bpm' : repaired.omittedNumerators?.has(slot) ? 'numerator' : 'denominator';
				const reason = field === 'tempoMap' ? 'Omitted a tempo event with an invalid BPM and held the previous tempo.'
					: `Omitted a trailing signature event with an invalid ${property} and held the previous meter.`;
				note(`${field}.events[${String(slot)}].${property}`, reason);
			}
			for (const slot of repaired.normalized ?? []) {
				note(`tempoMap.events[${String(slot)}].bpm`, 'Reduced an equivalent tempo fraction without changing its BPM.');
			}
			if (repaired.reordered) note('tempoMap.events', 'Restored the original order of tempo events from their saved beat positions.');
			continue;
		}
		attempt(field, restoreField);
	}
}

/** Restore valid runs in order. These collections reference already admitted owners. */
export function restoreRecoveryCollection(
	field: 'timelineAnnotations' | 'automationLanes' | 'masteringSequences' | 'metadata.sessionSnapshots', value: unknown, attempt: Admission,
	repairItem?: RepairCollectionItem,
): void {
	if (!Array.isArray(value) || !value.length) return;
	const items: readonly unknown[] = value;
	const append = (draft: DataRecord, additions: readonly unknown[]): void => {
		if (field === 'metadata.sessionSnapshots') {
			const metadata = record(draft.metadata);
			const current: readonly unknown[] = Array.isArray(metadata?.sessionSnapshots) ? metadata.sessionSnapshots : [];
			draft.metadata = { ...metadata, sessionSnapshots: [...current, ...additions] };
		} else draft[field] = [...draft[field] as readonly unknown[], ...additions];
	};
	const admit = (start: number, end: number, reportFailure: boolean): boolean => attempt(`${field}[${String(start)}]`, draft => {
		append(draft, items.slice(start, end));
	}, false, reportFailure);
	if (items.length === 1) { restoreItem(0); return; }
	if (admit(0, items.length, false)) return;
	restoreRange(0, items.length);

	function restoreItem(index: number): void {
		if (repairItem) {
			if (admit(index, index + 1, false)) return;
			const path = `${field}[${String(index)}]`;
			if (repairItem(items[index], path, candidate => attempt(path, draft => {
				append(draft, [candidate]);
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
	const append = (draft: DataRecord, additions: readonly unknown[]): void => {
		const current = record(draft.projectBin)?.clips as readonly unknown[];
		setClips(draft, [...current, ...additions]);
	};
	const admittedSlots: number[] = [];
	const admitRange = (start: number, end: number, reportFailure: boolean): boolean => {
		if (!attempt(`projectBin.clips[${String(slots[start])}]`, draft => { append(draft, clips.slice(start, end)); }, false, reportFailure)) return false;
		if (repairs.size) for (let index = start; index < end; index += 1) admittedSlots.push(slots[index]!);
		return true;
	};
	if (repairs.size === 0) {
		restoreRange(0, clips.length);
		return;
	}
	const paired = new Set<number>();
	let runStart = 0;
	for (const [position] of clips.entries()) {
		const slot = slots[position]!;
		const pair = repairs.get(slot);
		if (!pair && !paired.has(slot)) continue;
		restoreRange(runStart, position, true);
		runStart = position + 1;
		if (paired.has(slot)) continue;
		const path = `projectBin.clips[${String(slot)}]`;
		if (pair && attempt(path, draft => { append(draft, pair.map(member => member.clip)); }, false, false)) {
			for (const { index, restoredLink } of pair) {
				paired.add(index);
				admittedSlots.push(index);
				if (restoredLink) note(`projectBin.clips[${String(index)}].avLinkId`, 'Restored the empty timeline link field for a verified Project Bin pair.');
			}
			continue;
		}
		admitRange(position, position + 1, true);
	}
	restoreRange(runStart, clips.length, true);
	if (!admittedSlots.some((slot, position) => position > 0 && admittedSlots[position - 1]! > slot)) return;
	const originalOrder = admittedSlots.map((slot, position) => ({ slot, position })).sort((left, right) => left.slot - right.slot);
	attempt('projectBin.clips', draft => {
		const current = record(draft.projectBin)?.clips as readonly unknown[];
		setClips(draft, originalOrder.map(({ position }) => current[position]));
	});

	function restoreRange(start: number, end: number, tryWhole = false): void {
		if (end - start <= 8) {
			for (let index = start; index < end; index += 1) admitRange(index, index + 1, true);
			return;
		}
		if (tryWhole && admitRange(start, end, false)) return;
		const middle = start + Math.floor((end - start) / 2);
		if (!admitRange(start, middle, false)) restoreRange(start, middle);
		if (!admitRange(middle, end, false)) restoreRange(middle, end);
	}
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

/** Restore annotation defaults only when the saved identity and batch owner agree. */
export function restoreSoundscaperRecoveryAnnotations(value: unknown, attempt: Admission, note: (path: string, reason: string) => void): void {
	if (!Array.isArray(value)) return;
	const annotations: readonly unknown[] = value;
	let authority: ReturnType<typeof recoveryAnnotationAuthority> | undefined;
	restoreRecoveryCollection('timelineAnnotations', annotations, attempt, (item, path, admit) => {
		const annotation = record(item);
		if (typeof annotation?.id !== 'string' || annotations.length > AUDIO_EDITOR_TIMELINE_ANNOTATION_LIMITS.maximumAnnotations) return false;
		const resetColor = !AUDIO_EDITOR_TIMELINE_ANNOTATION_COLORS.some(color => color === annotation.color);
		const restoreExtensions = !Object.hasOwn(annotation, 'opaqueExtensions');
		if (!resetColor && !restoreExtensions) return false;
		authority ??= recoveryAnnotationAuthority(annotations);
		if (authority.byId.get(annotation.id) !== annotation || (typeof annotation.batchId === 'string'
			&& authority.batchOwners.get(annotation.batchId) !== annotation.sequenceId)) return false;
		if (!admit({
			...annotation, ...(resetColor ? { color: 'auto' } : {}), ...(restoreExtensions ? { opaqueExtensions: {} } : {}),
		})) return false;
		if (resetColor) note(`${path}.color`, 'Reset an invalid annotation color to automatic.');
		if (restoreExtensions) note(`${path}.opaqueExtensions`, 'Restored the empty annotation extension record.');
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

/** Recover malformed gaps and cue titles while retaining the authored order and region references. */
export function restoreSoundscaperRecoveryMastering(value: unknown, project: SoundscaperProject, attempt: Admission,
	note: (path: string, reason: string) => void,
): void {
	if (!Array.isArray(value) || !value.length) return;
	const sequences: readonly unknown[] = value;
	let byId: ReadonlyMap<unknown, DataRecord | null> | undefined;
	restoreRecoveryCollection('masteringSequences', sequences, attempt, (item, path, admit) => {
		const sequence = record(item);
		if (typeof sequence?.id !== 'string' || !Array.isArray(sequence.entries)
			|| sequence.entries.length > MASTERING_SEQUENCE_LIMITS.maximumEntries) return false;
		const entries: readonly unknown[] = sequence.entries;
		const resetGaps: number[] = [];
		const resetTitles: number[] = [];
		const repaired = entries.map((value, index) => {
			const entry = record(value);
			if (!entry) return value;
			const gap = entry.gapBeforeFrames;
			let repairedEntry = entry;
			if (gap != null && !(typeof gap === 'number' && Number.isSafeInteger(gap)
				&& gap >= 0 && gap <= MASTERING_SEQUENCE_LIMITS.maximumGapFrames)) {
				resetGaps.push(index);
				repairedEntry = { ...repairedEntry, gapBeforeFrames: undefined };
			}
			if (entry.title != null && typeof entry.title !== 'string') {
				resetTitles.push(index);
				repairedEntry = { ...repairedEntry, title: undefined };
			}
			return repairedEntry;
		});
		if (!resetGaps.length && !resetTitles.length) return false;
		byId ??= exactRecordIdIndex(sequences.map(record).filter(candidate => candidate !== null));
		if (byId.get(sequence.id) !== sequence) return false;
		let canonical: MasteringSequenceV23;
		try {
			canonical = createMasteringSequenceV23({ ...sequence, entries: repaired });
			if (resetTitles.length && !validateProjectMasteringSequence(project, canonical).valid) return false;
		} catch { return false; }
		for (const index of resetGaps) {
			repaired[index] = { ...record(repaired[index]), gapBeforeFrames: canonical.entries[index]!.gapBeforeFrames };
		}
		for (const index of resetTitles) repaired[index] = { ...record(repaired[index]), title: canonical.entries[index]!.title };
		if (!admit({ ...sequence, entries: repaired })) return false;
		for (const index of resetGaps) note(`${path}.entries[${String(index)}].gapBeforeFrames`, 'Reset an invalid mastering gap to its default.');
		for (const index of resetTitles) note(`${path}.entries[${String(index)}].title`, 'Cleared an invalid mastering cue title so it uses the region name.');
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
		if (key === 'sessionSnapshots' && Array.isArray(entries) && entries.length) {
			let snapshotsById: ReadonlyMap<unknown, DataRecord | null> | undefined;
			restoreRecoveryCollection('metadata.sessionSnapshots', entries, attempt, (item, itemPath, admit) => {
				const snapshot = record(item);
				if (!snapshot || entries.length > SESSION_SNAPSHOT_LIMIT) return false;
				snapshotsById ??= exactRecordIdIndex(entries.map(record).filter(row => row !== null));
				if (snapshotsById.get(snapshot.id) !== snapshot) return false;
				const renamed = repairSessionSnapshotName(snapshot);
				if (!renamed || !admit(renamed)) return false;
				note(`${itemPath}.name`, 'Reset an invalid session snapshot name.', 'data-reset');
				return true;
			});
			continue;
		}
		if (attempt(path, draft => { install(draft, entries); }, false, !Array.isArray(entries)) || !Array.isArray(entries)) continue;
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
			const collection = key === 'trackPlaylists' ? record(entry) : null;
			const playlists: readonly unknown[] | null = Array.isArray(collection?.playlists) ? collection.playlists : null;
			const active = playlists && playlists.length <= TRACK_PLAYLIST_LIMIT
				? recoverActivePlaylistIndex(playlists, collection?.activeId) : -1;
			const activePlaylist = record(playlists?.[active]);
			const partial = collection !== null && playlists !== null && activePlaylist !== null;
			if (attempt(entryPath, draft => { append(draft, entry); }, false, !partial) || !partial) continue;
			const namedActive = repairRecoveryPlaylistName(activePlaylist);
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
			restoreRecoveryDormantPlaylists({ playlists, active, recoveredActive, availableSources, path: entryPath,
				ownsCollection: playlistOwners?.get(collection.trackId)?.entry === entry,
				admit: (path, surviving, reportFailure) => attempt(path, draft => {
					const current = record(draft.metadata)?.[key] as unknown[];
					install(draft, [...current.slice(0, -1), { ...recoveredCollection, playlists: surviving }]);
				}, false, reportFailure),
				note,
			});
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
