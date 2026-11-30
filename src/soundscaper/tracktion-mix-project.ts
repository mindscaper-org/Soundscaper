/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineRenderMixOptions } from '../common/editor/engine/public-api.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';
import { normalizeAssistanceAssetReferencesV1, validateAssistanceAssetSourceBindingsV1 } from '../common/editor/assistance/assistance-asset-reference-v1.ts';
import { reconcileProjectOwnedFeatureRequirements } from '../common/editor/project-owned-feature-requirements.ts';
import { isSoundscaperProductionProject } from '../common/editor/project-schema-version.ts';
import { compactProjectSourceMetadata } from '../common/editor/retention.js';
import { isRuntimeProjectProjection } from '../common/editor/runtime-clip-projection.ts';
import { validateSubprojectLinks } from '../common/editor/subprojects.ts';
import { inheritTrackFolderMediaStateProjectionV12, isTrackFolderMediaStateProjectionV12 } from '../common/editor/track-folder-media-runtime.ts';
import { createSoundscaperProject } from './editor-project.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';
import { unwrapTracktionFolderProjection } from './tracktion-folder-snapshot.ts';
import { selectTracktionProgramme } from './tracktion-selected-programme.ts';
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

	const selected = trackId == null ? persisted : selectTracktionProgramme(persisted, trackId);
	const { master, mixer } = selected;
	const edges = bypassMaster ? mixer.edges.filter(({ destination }) =>
		destination.kind !== 'effect-sidechain' || destination.strip.kind !== 'master') : mixer.edges;
	const retainedEdgeIds = bypassMaster ? new Set(edges.map(({ id }) => id)) : undefined;
	const snapshot: SoundscaperProject = {
		...selected,
		master: bypassMaster ? { ...master, gain: 1, pan: 0, mute: false, solo: false, effects: [], effectsActive: false }
			: bypassMuteSolo ? clearMuteSolo(master) : master,
		tracks: bypassMuteSolo ? selected.tracks.map(track => track.type === 'audio' ? clearMuteSolo(track) : track) : selected.tracks,
		trackFolders: bypassMuteSolo ? selected.trackFolders.map(clearMuteSolo) : selected.trackFolders,
		mixer: {
			...mixer,
			edges,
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
		automationLanes: selected.automationLanes.filter(({ address }) => {
			if (address.kind === 'edge') return retainedEdgeIds?.has(address.edgeId) !== false;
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
	if (!project.takeGroups.length && !project.assistanceAssets.length
		&& !Object.hasOwn(metadata, 'sessionSnapshots') && !Object.hasOwn(metadata, 'trackPlaylists')
		&& !Object.hasOwn(metadata, 'subprojects')) return project;
	validateSubprojectLinks(project);
	validateAssistanceAssetSourceBindingsV1(normalizeAssistanceAssetReferencesV1(project.assistanceAssets), project.sources);
	// The active timeline references materialized audio, including refreshed
	// subproject proxies. Editing history and analysis bodies stay in the document.
	const { sessionSnapshots: _sessionSnapshots, trackPlaylists: _trackPlaylists, subprojects: _subprojects, ...current } = metadata;
	const snapshot = compactProjectSourceMetadata({ ...project, takeGroups: [], assistanceAssets: [], metadata: current });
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
