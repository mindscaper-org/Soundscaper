/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AutomationLaneV21 } from '../common/editor/automation-lane-v21.ts';
import { applyMixerSurfaceCommandV21, type LegacyMixerCommandV21 } from '../common/editor/mixer-graph-surface-v21.ts';
import { mixerEndpointKeyV21, type MixerEdgeV21, type MixerGraphV21 } from '../common/editor/mixer-graph-v21.ts';
import { SOUNDSCAPER_PROJECT_SCHEMA_FAMILY } from '../common/editor/project-schema-identity.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import { resolveTerminalChannelWidths, type TerminalWidthProject } from '../common/editor/terminal-channel-widths.ts';
import { restoreRemovedMixerGroupRoutes, restoreRemovedMixerSendRoutes } from './editor-folder-mixer-routing.ts';

type MixerSurfaceProject = Parameters<typeof applyMixerSurfaceCommandV21>[0];

/** A generated fallback can take the same ID as a retired route. Its level starts fresh. */
export function retireMixerBusAutomation(lanes: readonly AutomationLaneV21[], mixer: MixerGraphV21,
	busId: string): readonly AutomationLaneV21[] {
	let automatedEdgeIds: Set<string> | undefined;
	for (const { address } of lanes) {
		if (address.kind === 'edge') (automatedEdgeIds ??= new Set()).add(address.edgeId);
	}
	if (!automatedEdgeIds) return lanes;
	const retainedEdgeIds = automatedEdgeIds;
	for (const { id, source, destination } of mixer.edges) {
		if (!retainedEdgeIds.has(id)) continue;
		const target = destination.kind === 'effect-sidechain' ? destination.strip : destination;
		if ((source.kind === 'mixer-node' && source.id === busId) || (target.kind === 'mixer-node' && target.id === busId)) {
			retainedEdgeIds.delete(id);
		}
	}
	return lanes.filter(({ address }) => address.kind !== 'edge' || retainedEdgeIds.has(address.edgeId));
}

export function applySoundscaperMixerSurfaceCommand(
	project: MixerSurfaceProject,
	command: LegacyMixerCommandV21,
): MixerGraphV21 {
	if (project.schemaFamily !== SOUNDSCAPER_PROJECT_SCHEMA_FAMILY) return applyMixerSurfaceCommandV21(project, command);
	if (command.type === 'mixer/route-update') {
		const track = project.tracks.find(({ id }) => id === command.trackId);
		const updated = applyMixerSurfaceCommandV21({ ...project, ...trackWidthMedia(project, track ? [track] : []) }, command);
		// The shared surface appends rebuilt routes for this track even when their settings match.
		return sameTrackRoutes(project.mixer.edges, updated.edges, command.trackId) ? project.mixer : updated;
	}
	if (command.type !== 'mixer/bus-remove') {
		return applyMixerSurfaceCommandV21(project, command);
	}
	const { busId } = command;
	const trackIds = new Set<string>();
	const priorEdges = new Map<string, MixerEdgeV21>();
	let needsRouteRepair = false;
	for (const edge of project.mixer.edges) {
		priorEdges.set(edge.id, edge);
		if (edge.kind === 'sidechain') continue;
		const incoming = edge.destination.kind === 'mixer-node' && edge.destination.id === busId;
		// The shared surface also restates disabled assignments after removing their destination.
		if (incoming && edge.source.kind === 'track' && (edge.enabled || edge.kind === 'assignment')) trackIds.add(edge.source.id);
		if (edge.enabled && (incoming
			|| edge.source.kind === 'mixer-node' && edge.source.id === busId && edge.destination.kind === 'output')) needsRouteRepair = true;
	}
	const tracks = trackIds.size === 0 ? [] : project.tracks.filter(({ id }) => typeof id === 'string' && trackIds.has(id));
	const media = trackWidthMedia(project, tracks);
	const graph = applyMixerSurfaceCommandV21({ ...project, ...media }, command);
	// An added Master assignment can reuse the ID of an authored edge removed with the bus.
	const retainedEdges = graph.edges.filter(edge => {
		if (!edge.enabled) return true;
		const prior = priorEdges.get(edge.id);
		if (!prior) return false;
		return edge.kind !== 'assignment' || edge.destination.kind !== 'master' || (
			prior.kind === 'assignment' && prior.destination.kind === 'master'
			&& mixerEndpointKeyV21(prior.source) === mixerEndpointKeyV21(edge.source)
		);
	});
	const retainedGraph = retainedEdges.length === graph.edges.length ? graph
		: Object.freeze({ ...graph, edges: Object.freeze(retainedEdges) });
	if (!needsRouteRepair) return retainedGraph;
	const { masterChannels } = project;
	const { tracks: widths } = resolveTerminalChannelWidths(media, masterChannels);
	if (command.busType === 'send') {
		return restoreRemovedMixerSendRoutes(project.mixer, retainedGraph, widths, masterChannels, busId);
	}
	return restoreRemovedMixerGroupRoutes(project.mixer, retainedGraph, widths, masterChannels);
}

function sameTrackRoutes(before: readonly MixerEdgeV21[], after: readonly MixerEdgeV21[], trackId: string): boolean {
	if (before.length !== after.length) return false;
	const existing = new Map<string, MixerEdgeV21>();
	for (const edge of before) {
		if (edge.source.kind === 'track' && edge.source.id === trackId) existing.set(edge.id, edge);
	}
	for (const edge of after) {
		if (edge.source.kind !== 'track' || edge.source.id !== trackId) continue;
		if (!sameProjectSnapshot(existing.get(edge.id), edge)) return false;
		existing.delete(edge.id);
	}
	return existing.size === 0;
}

function trackWidthMedia(project: MixerSurfaceProject, tracks: MixerSurfaceProject['tracks']) {
	const clipIds = new Set<unknown>(tracks.flatMap(({ clipIds }) => Array.isArray(clipIds) ? clipIds : []));
	const widthProject = project as TerminalWidthProject;
	const clips = clipIds.size === 0 ? [] : widthProject.clips?.filter(({ id }) => clipIds.has(id));
	const sourceIds = new Set(clips?.map(({ sourceId }) => sourceId));
	const sources = sourceIds.size === 0 ? [] : widthProject.sources?.filter(({ id }) => sourceIds.has(id));
	return { tracks, clips, sources };
}
