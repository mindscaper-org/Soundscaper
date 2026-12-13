/* SPDX-License-Identifier: AGPL-3.0-only */

import { applyMixerSurfaceCommandV21, type LegacyMixerCommandV21 } from '../common/editor/mixer-graph-surface-v21.ts';
import type { MixerGraphV21 } from '../common/editor/mixer-graph-v21.ts';
import { SOUNDSCAPER_PROJECT_SCHEMA_FAMILY } from '../common/editor/project-schema-identity.ts';
import { resolveTerminalChannelWidths, type TerminalWidthProject } from '../common/editor/terminal-channel-widths.ts';
import { restoreRemovedMixerGroupRoutes, restoreRemovedMixerSendRoutes } from './editor-folder-mixer-routing.ts';

export function applySoundscaperMixerSurfaceCommand(
	project: Parameters<typeof applyMixerSurfaceCommandV21>[0],
	command: LegacyMixerCommandV21,
): MixerGraphV21 {
	if (project.schemaFamily !== SOUNDSCAPER_PROJECT_SCHEMA_FAMILY || command.type !== 'mixer/bus-remove') {
		return applyMixerSurfaceCommandV21(project, command);
	}
	const { busId } = command;
	const trackIds = new Set<string>();
	const priorEdges = new Set<string>();
	let needsRouteRepair = false;
	for (const edge of project.mixer.edges) {
		priorEdges.add(edge.id);
		if (edge.kind === 'sidechain') continue;
		const incoming = edge.destination.kind === 'mixer-node' && edge.destination.id === busId;
		// The shared surface also restates disabled assignments after removing their destination.
		if (incoming && edge.source.kind === 'track' && (edge.enabled || edge.kind === 'assignment')) trackIds.add(edge.source.id);
		if (edge.enabled && (incoming
			|| edge.source.kind === 'mixer-node' && edge.source.id === busId && edge.destination.kind === 'output')) needsRouteRepair = true;
	}
	const tracks = trackIds.size === 0 ? [] : project.tracks.filter(({ id }) => typeof id === 'string' && trackIds.has(id));
	const clipIds = new Set<unknown>(tracks.flatMap(({ clipIds }) => Array.isArray(clipIds) ? clipIds : []));
	const widthProject = project as TerminalWidthProject;
	const clips = clipIds.size === 0 ? [] : widthProject.clips?.filter(({ id }) => clipIds.has(id));
	const sourceIds = new Set(clips?.map(({ sourceId }) => sourceId));
	const sources = sourceIds.size === 0 ? [] : widthProject.sources?.filter(({ id }) => sourceIds.has(id));
	const media = { tracks, clips, sources };
	const graph = applyMixerSurfaceCommandV21({ ...project, ...media }, command);
	// The shared surface eagerly adds Master assignments. Repair only lost paths
	// against the surviving authored graph, retaining its disabled assignments.
	const retainedEdges = graph.edges.filter(edge => !edge.enabled || priorEdges.has(edge.id));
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
