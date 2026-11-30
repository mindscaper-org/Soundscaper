/* SPDX-License-Identifier: AGPL-3.0-only */

import { clipEffectControlTrackIds } from '../common/editor/clip-effect-control-tracks.ts';
import type { MixerGraphV21 } from '../common/editor/mixer-graph-v21.ts';
import { downstreamMixerNodes } from '../common/editor/mixer-node-closure.ts';
import { createMixerRoutingClosureIndex } from '../common/editor/mixer-routing-closure.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

/** Keep routing valid while suppressing programme audio from unselected tracks. */
export function selectTracktionProgramme(project: SoundscaperProject, trackId: unknown): SoundscaperProject {
	const suppressed = new Set(project.mixer.edges.filter(edge => edge.kind !== 'sidechain'
		&& edge.source.kind === 'track' && edge.source.id !== trackId).map(({ id }) => id));
	if (!suppressed.size) return project;
	return { ...project, mixer: { ...project.mixer, edges: project.mixer.edges.map(edge =>
		suppressed.has(edge.id) ? { ...edge, level: 0 } : edge) },
		automationLanes: project.automationLanes.filter(({ address }) => address.kind !== 'edge' || !suppressed.has(address.edgeId)) };
}

export function cutPreviewTracks(project: SoundscaperProject, mixer: MixerGraphV21, selectedTrack: string): ReadonlySet<string> {
	const programme = new Set([selectedTrack]);
	const downstream = downstreamMixerNodes(mixer, programme);
	const inputs = mixer.edges.flatMap(edge => {
		if (!edge.enabled || edge.destination.kind !== 'effect-sidechain') return [];
		const { strip } = edge.destination;
		return strip.kind === 'master' || (strip.kind === 'track' ? programme.has(strip.id) : downstream.has(strip.id)) ? [edge.source] : [];
	});
	const { strips } = createMixerRoutingClosureIndex(mixer).detector(inputs);
	for (const track of project.tracks) if (strips.has(`track:${track.id}`)) programme.add(track.id);
	for (const id of clipEffectControlTrackIds(project, programme)) programme.add(id);
	return programme;
}
