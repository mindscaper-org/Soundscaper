/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineRenderMixOptions } from '../common/editor/engine/public-api.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';
import { reconcileProjectOwnedFeatureRequirements } from '../common/editor/project-owned-feature-requirements.ts';
import { isSoundscaperProductionProject } from '../common/editor/project-schema-version.ts';
import { compactProjectSourceMetadata } from '../common/editor/retention.js';
import { isRuntimeProjectProjection } from '../common/editor/runtime-clip-projection.ts';
import { inheritTrackFolderMediaStateProjectionV12, isTrackFolderMediaStateProjectionV12 } from '../common/editor/track-folder-media-runtime.ts';
import { createSoundscaperProject } from './editor-project.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';
import { unwrapTracktionFolderProjection } from './tracktion-folder-snapshot.ts';
import { canonicalTracktionSequenceScope } from './tracktion-sequence-snapshot.ts';

export function readTracktionMixProject(input: unknown): SoundscaperProject | null {
	try {
		const mix = unwrapTracktionFolderProjection(persistedMixProject(input));
		const project = canonicalTracktionSequenceScope(stageCurrentArrangement(mix));
		return validateSoundscaperProject(project) ? project : null;
	}
	catch (error) {
		if (error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError) return null;
		throw error;
	}
}

export function projectTracktionMix(project: unknown, { includeMaster, respectMuteSolo, trackId }: EngineRenderMixOptions): unknown {
	const bypassMaster = includeMaster === false;
	const bypassMuteSolo = respectMuteSolo === false;
	if (!bypassMaster && !bypassMuteSolo && trackId == null) return project;
	const persisted = readTracktionMixProject(project);
	if (!persisted) return null;
	if (trackId != null && !persisted.tracks.some(track => track.type === 'audio' && track.id === trackId)) return null;

	const { master, mixer } = persisted;
	const edges = mixer.edges.filter(({ destination }) => !bypassMaster
		|| destination.kind !== 'effect-sidechain' || destination.strip.kind !== 'master');
	const suppressed = new Set(edges.filter(edge => trackId != null && edge.kind !== 'sidechain'
		&& edge.source.kind === 'track' && edge.source.id !== trackId).map(({ id }) => id));
	const retainedEdgeIds = new Set(edges.filter(({ id }) => !suppressed.has(id)).map(({ id }) => id));
	const snapshot: SoundscaperProject = {
		...persisted,
		master: bypassMaster ? { ...master, gain: 1, pan: 0, mute: false, solo: false, effects: [], effectsActive: false }
			: bypassMuteSolo ? clearMuteSolo(master) : master,
		tracks: bypassMuteSolo ? persisted.tracks.map(track => track.type === 'audio' ? clearMuteSolo(track) : track) : persisted.tracks,
		trackFolders: bypassMuteSolo ? persisted.trackFolders.map(clearMuteSolo) : persisted.trackFolders,
		mixer: {
			...mixer,
			edges: edges.map(edge => suppressed.has(edge.id) ? { ...edge, level: 0 } : edge),
			vcas: mixer.vcas.map(vca => ({ ...vca,
				...(bypassMaster && { members: vca.members.filter(member => member.kind !== 'master') }),
				...(bypassMuteSolo && { mute: false }),
			})),
			...(bypassMuteSolo && {
				groups: mixer.groups.map(clearMuteSolo),
				cues: mixer.cues.map(clearMuteSolo),
				sends: mixer.sends.map(clearMuteSolo),
			}),
		},
		automationLanes: persisted.automationLanes.filter(({ address }) => {
			if (address.kind === 'edge') return retainedEdgeIds.has(address.edgeId);
			if (bypassMaster && address.strip.kind === 'master') return false;
			return !bypassMuteSolo || address.kind !== 'strip' || address.parameterId !== 'mute';
		}),
	};
	return { ...snapshot, featureRequirements: reconcileProjectOwnedFeatureRequirements(snapshot, snapshot.featureRequirements) };
}

/** Give a disposable audio-only engine graph the same validates-and-stages path as a saved Edit. */
export function projectTracktionAudition(project: EngineProject): SoundscaperProject | null {
	const { title, sampleRate, masterChannels, sources, clips, tracks, master, tempoMap, mixer } = project;
	try {
		return createSoundscaperProject({ title, sampleRate, masterChannels, sources, clips: clips?.map(clip => ({ ...clip })),
			tracks: tracks?.map(track => ({ ...track })), master, tempoMap, mixer });
	} catch (error) {
		if (error instanceof TypeError || error instanceof RangeError) return null;
		throw error;
	}
}

function clearMuteSolo<Strip extends Readonly<{ mute: boolean; solo: boolean }>>(strip: Strip): Strip {
	return { ...strip, mute: false, solo: false };
}

function stageCurrentArrangement(input: unknown): unknown {
	if (!isSoundscaperProductionProject(input)) return input;
	const project = input as SoundscaperProject;
	const { metadata } = project;
	if (!project.takeGroups.length
		&& !Object.hasOwn(metadata, 'sessionSnapshots') && !Object.hasOwn(metadata, 'trackPlaylists')) return project;
	// Recall and Flatten publish ordinary timeline clips. The detached mix
	// does not need the alternative arrangements or their unused source media.
	const { sessionSnapshots: _sessionSnapshots, trackPlaylists: _trackPlaylists, ...current } = metadata;
	const snapshot = compactProjectSourceMetadata({ ...project, takeGroups: [], metadata: current });
	return { ...snapshot, featureRequirements: reconcileProjectOwnedFeatureRequirements(snapshot, snapshot.featureRequirements) };
}

function persistedMixProject(project: unknown): unknown {
	if (!isRuntimeProjectProjection(project)) return project;
	const { runtimeProjectionVersion: _runtimeProjectionVersion, clips, ...snapshot } = project;
	if (snapshot.projectBin.clips.length || snapshot.timelineAnnotations?.length
		|| clips.some(({ kind }) => kind !== 'audio')) return null;
	// Restore the clip's authored coordinates before staging the isolated Edit.
	const restored = { ...snapshot, clips: clips.map(({ timelineStartFrame, durationFrames, timelineEndFrame: _timelineEnd,
		sourceEndFrame: _sourceEnd, sequenceStartFrame: _sequenceStart, sequenceEndFrame: _sequenceEnd,
		coordinateDomain: _domain, ...clip }) => ({
		...clip,
		...(clip.anchor === 'sample' && { timelineStartFrame }),
		...(clip.musicalExtent !== 'beat' && { durationFrames }),
	})) };
	return isTrackFolderMediaStateProjectionV12(project) ? inheritTrackFolderMediaStateProjectionV12(project, restored) : restored;
}
