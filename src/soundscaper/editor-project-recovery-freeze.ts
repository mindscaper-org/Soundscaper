/* SPDX-License-Identifier: AGPL-3.0-only */

import { AUDIO_TRACK_FREEZE_CAPTURE_POSITION_V1 } from '../common/editor/audio-track-freeze-v21.ts';
import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import { createFreezeTrackClipSelector } from './editor-audio-track-freeze-clips.ts';
import { soundscaperAudioTrackFreezeRequirementId } from './editor-project-feature-requirements.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';

type DataRecord = Record<string, unknown>;
const FREEZE_METADATA_FIELDS = ['renderFrameCount', 'capturePosition'] as const;
type FreezeMetadataRepair = Readonly<{ index: number; field: typeof FREEZE_METADATA_FIELDS[number] }>;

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
				|| !hasVerifiedAudio(source.id) || requirement?.disposition !== 'rendered-fallback'
				|| !clipsForTrack(track).every(clip => clip.kind === 'audio' && typeof clip.sourceId === 'string' && hasVerifiedAudio(clip.sourceId))) return null;
			const audioFreeze = { ...freeze };
			for (const field of fields) {
				audioFreeze[field] = field === 'renderFrameCount' ? source.frameCount : AUDIO_TRACK_FREEZE_CAPTURE_POSITION_V1;
				edits.push({ index, field });
			}
			repaired[index] = { ...track, audioFreeze };
		}
		// The exact saved manifest must still agree with the recomputed fallback binding and Freeze fingerprints.
		const candidate = { ...saved, tracks: repaired };
		return validateSoundscaperProject(candidate) ? { project: candidate, edits } : null;
	} catch { return null; }
}

function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}

function records(value: unknown): DataRecord[] {
	const rows: readonly unknown[] = Array.isArray(value) ? value : [];
	return rows.map(record).filter(row => row !== null);
}
