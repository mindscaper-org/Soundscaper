/* SPDX-License-Identifier: AGPL-3.0-only */

import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import { createFreezeTrackClipSelector } from './editor-audio-track-freeze-clips.ts';
import { soundscaperAudioTrackFreezeRequirementId } from './editor-project-feature-requirements.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';

type DataRecord = Record<string, unknown>;

/** Recover a missing count from verified PCM only while the saved Freeze remains current. */
export function repairSoundscaperRecoveryFreezeRenderCounts(saved: DataRecord, available: ReadonlySet<string>,
	hasVerifiedAudio: (id: string) => boolean,
): Readonly<{ project: SoundscaperProject; slots: readonly number[] }> | null {
	if (!Array.isArray(saved.tracks)) return null;
	const tracks: readonly unknown[] = saved.tracks;
	const missing = tracks.flatMap((value, index) => {
		const track = record(value);
		const freeze = record(track?.audioFreeze);
		return track?.type === 'audio' && freeze && !Object.hasOwn(freeze, 'renderFrameCount') ? [{ track, freeze, index }] : [];
	});
	if (!missing.length) return null;
	const sources = records(saved.sources);
	if (!sources.every(source => typeof source.id === 'string' && available.has(source.id))) return null;
	const sourcesById = exactRecordIdIndex(sources);
	const requirementsById = exactRecordIdIndex(records(record(saved.featureRequirements)?.requirements));
	const clipsForTrack = createFreezeTrackClipSelector(records(saved.clips));
	const repaired = tracks.slice();
	try {
		for (const { track, freeze, index } of missing) {
			const source = sourcesById.get(freeze.derivedSourceId);
			const requirement = requirementsById.get(soundscaperAudioTrackFreezeRequirementId(track.id));
			if (source?.kind !== 'audio' || typeof source.id !== 'string' || typeof source.frameCount !== 'number'
				|| !hasVerifiedAudio(source.id) || requirement?.disposition !== 'rendered-fallback'
				|| !clipsForTrack(track).every(clip => clip.kind === 'audio' && typeof clip.sourceId === 'string' && hasVerifiedAudio(clip.sourceId))) return null;
			repaired[index] = { ...track, audioFreeze: { ...freeze, renderFrameCount: source.frameCount } };
		}
		// The exact saved manifest must still agree with the recomputed fallback binding and Freeze fingerprints.
		const candidate = { ...saved, tracks: repaired };
		return validateSoundscaperProject(candidate) ? { project: candidate, slots: missing.map(({ index }) => index) } : null;
	} catch { return null; }
}

function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}

function records(value: unknown): DataRecord[] {
	const rows: readonly unknown[] = Array.isArray(value) ? value : [];
	return rows.map(record).filter(row => row !== null);
}
