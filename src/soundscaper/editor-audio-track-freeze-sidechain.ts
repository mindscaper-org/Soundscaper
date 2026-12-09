/* SPDX-License-Identifier: AGPL-3.0-only */

import { activeRackEffects } from '../common/editor/engine/project-effects.ts';
import type { EngineProject, EngineTrack } from '../common/editor/engine/types.ts';
import { dataArray, dataRecord, type DataRecord } from './editor-audio-track-freeze-values.ts';

function hasTrackSidechain(project: DataRecord, track: DataRecord): boolean {
	if (track.effectsActive === false) return false;
	const active = new Set(dataArray(track.effects, 'audio freeze track.effects')
		.filter(effect => effect.enabled !== false && effect.bypassed !== true).map(effect => effect.id));
	if (active.size === 0) return false;
	const mixer = dataRecord(project.mixer, 'project.mixer');
	return dataArray(mixer.edges, 'project.mixer.edges').some(edge => {
		if (edge.enabled === false) return false;
		const destination = dataRecord(edge.destination, 'mixer edge destination');
		if (destination.kind !== 'effect-sidechain' || !active.has(destination.effectId)) return false;
		const strip = dataRecord(destination.strip, 'sidechain destination strip');
		return strip.kind === 'track' && strip.id === track.id;
	});
}

/** A post-insert freeze can neither render nor replace another clip's pre-insert detector signal. */
export function soundscaperFreezeSidechainProblem(project: DataRecord, track: DataRecord): string | null {
	if (hasTrackSidechain(project, track)) {
		return `Audio track ${String(track.id)} has an effect keyed by a sidechain, which a freeze cannot render.`;
	}
	const engineTrack = track as EngineTrack;
	const ownedClipIds = new Set(engineTrack.clipIds);
	const hasTrackInserts = activeRackEffects(engineTrack).some(effect => effect.enabled !== false && effect.bypassed !== true);
	for (const clip of (project as EngineProject).clips ?? []) {
		if (clip.kind !== 'audio') continue;
		for (const effect of activeRackEffects(clip)) {
			const control = effect.context?.controlTrackId;
			if (effect.type !== 'audacity-auto-duck' || effect.enabled === false || effect.bypassed === true
				|| typeof control !== 'string' || !control) continue;
			if (ownedClipIds.has(clip.id)) return 'Freeze cannot render a clip keyed by an Auto Duck sidechain.';
			if (hasTrackInserts && control === track.id) return 'This track is an Auto Duck control track for a clip and cannot be frozen with track effects enabled.';
		}
	}
	return null;
}

export function assertSoundscaperFreezeSidechainBoundary(project: DataRecord, track: DataRecord): void {
	const problem = soundscaperFreezeSidechainProblem(project, track);
	if (problem) throw new Error(problem);
}
