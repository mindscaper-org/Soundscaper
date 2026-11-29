/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineRenderMixOptions } from '../common/editor/engine/public-api.ts';
import { reconcileProjectOwnedFeatureRequirements } from '../common/editor/project-owned-feature-requirements.ts';
import { isRuntimeProjectProjection } from '../common/editor/runtime-clip-projection.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';

export function isTracktionMixProject(project: unknown): project is SoundscaperProject {
	try { return validateSoundscaperProject(project); }
	catch (error) {
		if (error instanceof TypeError || error instanceof RangeError) return false;
		throw error;
	}
}

export function projectTracktionMix(project: unknown, { includeMaster, respectMuteSolo }: EngineRenderMixOptions): unknown {
	const bypassMaster = includeMaster === false;
	const bypassMuteSolo = respectMuteSolo === false;
	if (!bypassMaster && !bypassMuteSolo) return project;
	const persisted = persistedMixProject(project);
	if (!isTracktionMixProject(persisted)) return null;

	const { master, mixer } = persisted;
	const edges = bypassMaster ? mixer.edges.filter(({ destination }) =>
		destination.kind !== 'effect-sidechain' || destination.strip.kind !== 'master') : mixer.edges;
	const retainedEdgeIds = bypassMaster ? new Set(edges.map(({ id }) => id)) : undefined;
	const snapshot: SoundscaperProject = {
		...persisted,
		master: bypassMaster ? { ...master, gain: 1, pan: 0, mute: false, solo: false, effects: [], effectsActive: false }
			: bypassMuteSolo ? clearMuteSolo(master) : master,
		tracks: bypassMuteSolo ? persisted.tracks.map(track => track.type === 'audio' ? clearMuteSolo(track) : track) : persisted.tracks,
		mixer: {
			...mixer,
			edges,
			...(bypassMuteSolo && {
				groups: mixer.groups.map(clearMuteSolo),
				cues: mixer.cues.map(clearMuteSolo),
				sends: mixer.sends.map(clearMuteSolo),
			}),
		},
		automationLanes: persisted.automationLanes.filter(({ address }) => {
			if (address.kind === 'edge') return retainedEdgeIds?.has(address.edgeId) !== false;
			if (bypassMaster && address.strip.kind === 'master') return false;
			return !bypassMuteSolo || address.kind !== 'strip' || address.parameterId !== 'mute';
		}),
	};
	return { ...snapshot, featureRequirements: reconcileProjectOwnedFeatureRequirements(snapshot, snapshot.featureRequirements) };
}

function clearMuteSolo<Strip extends Readonly<{ mute: boolean; solo: boolean }>>(strip: Strip): Strip {
	return { ...strip, mute: false, solo: false };
}

function persistedMixProject(project: unknown): unknown {
	if (!isRuntimeProjectProjection(project)) return project;
	const { runtimeProjectionVersion: _runtimeProjectionVersion, clips, ...snapshot } = project;
	if (snapshot.projectBin.clips.length || snapshot.timelineAnnotations?.length
		|| clips.some(({ kind }) => kind !== 'audio')) return null;
	// Restore the clip's authored coordinates before staging the isolated Edit.
	return { ...snapshot, clips: clips.map(({ timelineStartFrame, durationFrames, timelineEndFrame: _timelineEnd,
		sourceEndFrame: _sourceEnd, sequenceStartFrame: _sequenceStart, sequenceEndFrame: _sequenceEnd,
		coordinateDomain: _domain, ...clip }) => ({
		...clip,
		...(clip.anchor === 'sample' && { timelineStartFrame }),
		...(clip.musicalExtent !== 'beat' && { durationFrames }),
	})) };
}
