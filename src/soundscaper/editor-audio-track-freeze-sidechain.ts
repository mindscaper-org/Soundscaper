/* SPDX-License-Identifier: AGPL-3.0-only */

import { activeRackEffects } from '../common/editor/engine/project-effects.ts';
import type { EngineProject, EngineTrack } from '../common/editor/engine/types.ts';
import { dataArray, dataRecord, type DataRecord } from './editor-audio-track-freeze-values.ts';
import { isNonEmptyString } from '../common/foundation/scalar-admission.ts';

function hasTrackSidechain(
	project: DataRecord, track: DataRecord, loadRoutes?: () => ReadonlyMap<unknown, ReadonlySet<unknown>>,
): boolean {
	if (track.effectsActive === false) return false;
	const active = new Set(dataArray(track.effects, 'audio freeze track.effects')
		.filter(effect => effect.enabled !== false && effect.bypassed !== true).map(effect => effect.id));
	if (active.size === 0) return false;
	if (loadRoutes) {
		const targets = loadRoutes().get(track.id);
		if (!targets) return false;
		for (const effectId of active) if (targets.has(effectId)) return true;
	} else {
		for (const destination of enabledMixerSidechains(project)) {
			if (!active.has(destination.effectId)) continue;
			const strip = dataRecord(destination.strip, 'sidechain destination strip');
			if (strip.kind === 'track' && strip.id === track.id) return true;
		}
	}
	return false;
}

function* enabledMixerSidechains(project: DataRecord): Generator<DataRecord> {
	const mixer = dataRecord(project.mixer, 'project.mixer');
	for (const edge of dataArray(mixer.edges, 'project.mixer.edges')) {
		if (edge.enabled === false) continue;
		const destination = dataRecord(edge.destination, 'mixer edge destination');
		if (destination.kind === 'effect-sidechain') yield destination;
	}
}

function indexMixerSidechains(project: DataRecord): ReadonlyMap<unknown, ReadonlySet<unknown>> {
	const byTrack = new Map<unknown, Set<unknown>>();
	for (const destination of enabledMixerSidechains(project)) {
		const strip = dataRecord(destination.strip, 'sidechain destination strip');
		if (strip.kind !== 'track') continue;
		const effects = byTrack.get(strip.id);
		if (effects) effects.add(destination.effectId);
		else byTrack.set(strip.id, new Set([destination.effectId]));
	}
	return byTrack;
}

/** A post-insert freeze can neither render nor replace another clip's pre-insert detector signal. */
export function soundscaperFreezeSidechainProblem(project: DataRecord, track: DataRecord): string | null {
	if (hasTrackSidechain(project, track)) {
		return `Audio track ${String(track.id)} has an effect keyed by a sidechain, which a freeze cannot render.`;
	}
	const engineTrack = track as EngineTrack;
	const ownedClipIds = new Set(engineTrack.clipIds);
	const hasTrackInserts = hasActiveTrackInserts(engineTrack);
	for (const { clipId, controlTrackId } of activeClipAutoDuckRoutes(project, hasTrackInserts ? undefined : ownedClipIds)) {
		if (ownedClipIds.has(clipId)) return 'Freeze cannot render a clip keyed by an Auto Duck sidechain.';
		if (hasTrackInserts && controlTrackId === track.id) return 'This track is an Auto Duck control track for a clip and cannot be frozen with track effects enabled.';
	}
	return null;
}

export function createFreezeSidechainCheck(project: DataRecord): (track: DataRecord) => boolean {
	let routes: Readonly<{ clips: ReadonlySet<unknown>; controlTracks: ReadonlySet<unknown> }> | undefined;
	let mixerSidechains: ReturnType<typeof indexMixerSidechains> | undefined;
	const loadRoutes = () => mixerSidechains ??= indexMixerSidechains(project);
	return track => {
		if (hasTrackSidechain(project, track, loadRoutes)) return true;
		routes ??= indexClipAutoDuckRoutes(project);
		const { clips, controlTracks } = routes;
		const engineTrack = track as EngineTrack;
		return engineTrack.clipIds?.some(clipId => clips.has(clipId)) === true
			|| (controlTracks.has(engineTrack.id) && hasActiveTrackInserts(engineTrack));
	};
}

function indexClipAutoDuckRoutes(project: DataRecord) {
	const clips = new Set<unknown>();
	const controlTracks = new Set<unknown>();
	for (const { clipId, controlTrackId } of activeClipAutoDuckRoutes(project)) {
		clips.add(clipId);
		controlTracks.add(controlTrackId);
	}
	return { clips, controlTracks };
}

function* activeClipAutoDuckRoutes(project: DataRecord, onlyClips?: ReadonlySet<unknown>) {
	for (const clip of (project as EngineProject).clips ?? []) {
		if (clip.kind !== 'audio' || (onlyClips && !onlyClips.has(clip.id))) continue;
		for (const effect of activeRackEffects(clip)) {
			const control = effect.context?.controlTrackId;
			if (effect.type !== 'audacity-auto-duck' || effect.enabled === false || effect.bypassed === true
				|| !isNonEmptyString(control)) continue;
			yield { clipId: clip.id, controlTrackId: control };
		}
	}
}

function hasActiveTrackInserts(track: EngineTrack): boolean {
	return activeRackEffects(track).some(effect => effect.enabled !== false && effect.bypassed !== true);
}

export function assertSoundscaperFreezeSidechainBoundary(project: DataRecord, track: DataRecord): void {
	const problem = soundscaperFreezeSidechainProblem(project, track);
	if (problem) throw new Error(problem);
}
