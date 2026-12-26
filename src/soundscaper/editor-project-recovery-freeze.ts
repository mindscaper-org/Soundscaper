/* SPDX-License-Identifier: AGPL-3.0-only */

import { AUDIO_TRACK_FREEZE_CAPTURE_POSITION_V1 } from '../common/editor/audio-track-freeze-v21.ts';
import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import { resolveRuntimeProjectProjection, type RuntimeClipProject } from '../common/editor/runtime-clip-projection.ts';
import { createFreezeTrackClipSelector } from './editor-audio-track-freeze-clips.ts';
import { soundscaperAudioTrackFreezeRequirementId } from './editor-project-feature-requirements.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';

type DataRecord = Record<string, unknown>;
type Admission = (path: string, update: (draft: DataRecord) => void, relationships?: boolean, reportFailure?: boolean) => boolean;
const FREEZE_METADATA_FIELDS = ['renderFrameCount', 'capturePosition', 'renderStartFrame'] as const;
type FreezeMetadataField = typeof FREEZE_METADATA_FIELDS[number];
const FREEZE_REPAIR_REASONS: Readonly<Record<FreezeMetadataField, string>> = {
	renderFrameCount: 'Restored the missing Freeze frame count from its verified audio render.',
	capturePosition: 'Restored the missing Freeze capture position from its verified version 1 render.',
	renderStartFrame: 'Restored the missing Freeze start from its verified track timing.',
};
type FreezeMetadataRepair = Readonly<{
	fields: readonly FreezeMetadataField[];
	freeze: DataRecord;
	requirement: DataRecord;
}>;
type FreezeMetadataEdit = Readonly<{ index: number; field: FreezeMetadataField; reason: string }>;

/** Admit independent saved Freeze descriptors together while keeping the original order of refusals. */
export function restoreSoundscaperRecoveryFreezes(saved: unknown, acceptedTracks: ReadonlySet<string>, attempt: Admission,
	repairs: ReadonlyMap<number, FreezeMetadataRepair>, note: (path: string, reason: string) => void,
): void {
	const tracks: readonly unknown[] = Array.isArray(saved) ? saved : [];
	const freezes = tracks.flatMap((value, index) => {
		const track = record(value);
		return track && Object.hasOwn(track, 'audioFreeze') && acceptedTracks.has(String(track.id))
			? [{ id: track.id, value: track.audioFreeze, index }] : [];
	});
	// Repeated identities still follow the original per-slot ownership checks.
	const independent = new Set(freezes.map(({ id }) => id)).size === freezes.length;
	restoreRange(0, freezes.length);

	function restoreRange(start: number, end: number): void {
		if (!independent || end - start <= 4) {
			for (let index = start; index < end; index += 1) admit(index, index + 1, true);
			return;
		}
		if (admit(start, end, false)) return;
		const middle = start + Math.floor((end - start) / 2);
		restoreRange(start, middle);
		restoreRange(middle, end);
	}

	function admit(start: number, end: number, reportFailure: boolean): boolean {
		const selected = freezes.slice(start, end);
		const byTrack = new Map(selected.map(freeze => [freeze.id, freeze]));
		const admitted = attempt(`tracks[${String(selected[0]!.index)}].audioFreeze`, draft => {
			const requirements: DataRecord[] = [];
			draft.tracks = records(draft.tracks).map(track => {
				const freeze = byTrack.get(track.id);
				if (!freeze) return track;
				const repair = repairs.get(freeze.index);
				if (repair) requirements.push(repair.requirement);
				return { ...track, audioFreeze: repair?.freeze ?? freeze.value };
			});
			// Reconciliation must match the saved fallback, including its body and current fingerprints.
			if (requirements.length) {
				const manifest = record(draft.featureRequirements)!;
				draft.featureRequirements = { ...manifest, requirements: [...records(manifest.requirements), ...requirements] };
			}
		}, false, reportFailure);
		if (admitted) for (const { index } of selected) {
			for (const field of repairs.get(index)?.fields ?? []) note(`tracks[${String(index)}].audioFreeze.${field}`, FREEZE_REPAIR_REASONS[field]);
		}
		return admitted;
	}
}

/** Propose missing fields from the saved Freeze track and verified bodies. Admission must still prove freshness. */
export function inferSoundscaperRecoveryFreezeMetadata(saved: DataRecord,
	hasVerifiedAudio: (id: string) => boolean,
): ReadonlyMap<number, FreezeMetadataRepair> {
	const tracks: readonly unknown[] = Array.isArray(saved.tracks) ? saved.tracks : [];
	const repairs = new Map<number, FreezeMetadataRepair>();
	let sourcesById: ReadonlyMap<unknown, DataRecord | null> | undefined;
	let requirementsById: ReadonlyMap<unknown, DataRecord | null> | undefined;
	let tracksById: ReadonlyMap<unknown, DataRecord | null> | undefined;
	let ownersBySource: ReadonlyMap<unknown, { id: unknown; track: DataRecord } | null> | undefined;
	let clipsForTrack: ReturnType<typeof createFreezeTrackClipSelector> | undefined;
	for (const [index, value] of tracks.entries()) {
		const track = record(value);
		const freeze = record(track?.audioFreeze);
		if (track?.type !== 'audio' || typeof track.id !== 'string' || !freeze) continue;
		const fields = FREEZE_METADATA_FIELDS.filter(field => !Object.hasOwn(freeze, field));
		if (!fields.length) continue;
		try {
			tracksById ??= exactRecordIdIndex(records(tracks));
			if (tracksById.get(track.id) !== track) continue;
			ownersBySource ??= exactRecordIdIndex(records(tracks).flatMap(track => {
				const sourceId = record(track.audioFreeze)?.derivedSourceId;
				return typeof sourceId === 'string' ? [{ id: sourceId, track }] : [];
			}));
			if (ownersBySource.get(freeze.derivedSourceId)?.track !== track) continue;
			sourcesById ??= exactRecordIdIndex(records(saved.sources));
			requirementsById ??= exactRecordIdIndex(records(record(saved.featureRequirements)?.requirements));
			const source = sourcesById.get(freeze.derivedSourceId);
			const requirement = requirementsById.get(soundscaperAudioTrackFreezeRequirementId(track.id));
			if (source?.kind !== 'audio' || typeof source.id !== 'string' || typeof source.frameCount !== 'number'
				|| !hasVerifiedAudio(source.id) || requirement?.disposition !== 'rendered-fallback') continue;
			const clips = (clipsForTrack ??= createFreezeTrackClipSelector(records(saved.clips)))(track);
			if (!clips.every(clip => clip.kind === 'audio' && typeof clip.sourceId === 'string' && hasVerifiedAudio(clip.sourceId))) continue;
			const audioFreeze = { ...freeze };
			for (const field of fields) {
				switch (field) {
					case 'renderFrameCount': audioFreeze[field] = source.frameCount; break;
					case 'capturePosition': audioFreeze[field] = AUDIO_TRACK_FREEZE_CAPTURE_POSITION_V1; break;
					case 'renderStartFrame': audioFreeze[field] = recoverFreezeStart(saved, clips); break;
				}
			}
			repairs.set(index, { fields, freeze: audioFreeze, requirement });
		} catch { /* Leave the candidate for ordinary admission and its recovery diagnostic. */ }
	}
	return repairs;
}

/** Prefer the complete saved document when only its Freeze metadata needed repair. */
export function repairSoundscaperRecoveryFreezeMetadata(saved: DataRecord, available: ReadonlySet<string>,
	repairs: ReadonlyMap<number, FreezeMetadataRepair>,
): Readonly<{ project: SoundscaperProject; edits: readonly FreezeMetadataEdit[] }> | null {
	if (!repairs.size || !Array.isArray(saved.tracks)
		|| !records(saved.sources).every(source => typeof source.id === 'string' && available.has(source.id))) return null;
	const tracks: readonly unknown[] = saved.tracks;
	const edits: FreezeMetadataEdit[] = [];
	const repaired = tracks.map((track, index) => {
		const repair = repairs.get(index);
		if (!repair) return track;
		for (const field of repair.fields) {
			edits.push({ index, field, reason: FREEZE_REPAIR_REASONS[field] });
		}
		return { ...record(track), audioFreeze: repair.freeze };
	});
	try {
		// The exact saved manifest must still agree with the recomputed fallback binding and Freeze fingerprints.
		const candidate = { ...saved, tracks: repaired };
		return validateSoundscaperProject(candidate) ? { project: candidate, edits } : null;
	} catch { return null; }
}

function recoverFreezeStart(saved: RuntimeClipProject, clips: readonly DataRecord[]): number {
	const projected = resolveRuntimeProjectProjection({ sampleRate: saved.sampleRate, tempoMap: saved.tempoMap, clips });
	return projected.clips.reduce((earliest, clip) => Math.min(earliest, clip.timelineStartFrame), Number.POSITIVE_INFINITY);
}

function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}

function records(value: unknown): DataRecord[] {
	const rows: readonly unknown[] = Array.isArray(value) ? value : [];
	return rows.map(record).filter(row => row !== null);
}
