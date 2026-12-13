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
type FreezeMetadataRepair = Readonly<{ index: number; field: FreezeMetadataField; reason: string }>;

/** Admit independent saved Freeze descriptors together while keeping the original order of refusals. */
export function restoreSoundscaperRecoveryFreezes(saved: unknown, acceptedTracks: ReadonlySet<string>, attempt: Admission): void {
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
		return attempt(`tracks[${String(selected[0]!.index)}].audioFreeze`, draft => {
			draft.tracks = records(draft.tracks).map(track => {
				const freeze = byTrack.get(track.id);
				return freeze ? { ...track, audioFreeze: freeze.value } : track;
			});
		}, false, reportFailure);
	}
}

/** Recover missing metadata from a verified version 1 render only while its saved Freeze remains current. */
export function repairSoundscaperRecoveryFreezeMetadata(saved: DataRecord, available: ReadonlySet<string>,
	hasVerifiedAudio: (id: string) => boolean,
): Readonly<{ project: SoundscaperProject; edits: readonly FreezeMetadataRepair[] }> | null {
	if (!Array.isArray(saved.tracks)) return null;
	const tracks: readonly unknown[] = saved.tracks;
	const missing = tracks.flatMap((value, index) => {
		const track = record(value);
		const freeze = record(track?.audioFreeze);
		if (track?.type !== 'audio' || !freeze) return [];
		const fields = FREEZE_METADATA_FIELDS.filter(field => !Object.hasOwn(freeze, field));
		return fields.length ? [{ track, freeze, index, fields }] : [];
	});
	if (!missing.length) return null;
	const sources = records(saved.sources);
	if (!sources.every(source => typeof source.id === 'string' && available.has(source.id))) return null;
	const sourcesById = exactRecordIdIndex(sources);
	const requirementsById = exactRecordIdIndex(records(record(saved.featureRequirements)?.requirements));
	const clipsForTrack = createFreezeTrackClipSelector(records(saved.clips));
	const repaired = tracks.slice();
	const edits: FreezeMetadataRepair[] = [];
	try {
		for (const { track, freeze, index, fields } of missing) {
			const source = sourcesById.get(freeze.derivedSourceId);
			const requirement = requirementsById.get(soundscaperAudioTrackFreezeRequirementId(track.id));
			if (source?.kind !== 'audio' || typeof source.id !== 'string' || typeof source.frameCount !== 'number'
				|| !hasVerifiedAudio(source.id) || requirement?.disposition !== 'rendered-fallback') return null;
			const clips = clipsForTrack(track);
			if (!clips.every(clip => clip.kind === 'audio' && typeof clip.sourceId === 'string' && hasVerifiedAudio(clip.sourceId))) return null;
			const audioFreeze = { ...freeze };
			for (const field of fields) {
				switch (field) {
					case 'renderFrameCount': audioFreeze[field] = source.frameCount; break;
					case 'capturePosition': audioFreeze[field] = AUDIO_TRACK_FREEZE_CAPTURE_POSITION_V1; break;
					case 'renderStartFrame': audioFreeze[field] = recoverFreezeStart(saved, clips); break;
				}
				edits.push({ index, field, reason: FREEZE_REPAIR_REASONS[field] });
			}
			repaired[index] = { ...track, audioFreeze };
		}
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
