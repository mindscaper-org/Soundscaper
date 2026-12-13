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
	const graph = applyMixerSurfaceCommandV21(project, command);
	if (project.schemaFamily !== SOUNDSCAPER_PROJECT_SCHEMA_FAMILY || command.type !== 'mixer/bus-remove') return graph;
	// The shared surface eagerly adds Master assignments. Repair only lost paths
	// against the surviving authored graph, retaining its disabled assignments.
	const priorEdges = new Set(project.mixer.edges.map(({ id }) => id));
	const retainedEdges = graph.edges.filter(edge => !edge.enabled || priorEdges.has(edge.id));
	const retainedGraph = retainedEdges.length === graph.edges.length ? graph
		: Object.freeze({ ...graph, edges: Object.freeze(retainedEdges) });
	const { busId } = command;
	const needsRouteRepair = project.mixer.edges.some(edge => edge.enabled && edge.kind !== 'sidechain' && (
		edge.destination.kind === 'mixer-node' && edge.destination.id === busId
		|| edge.source.kind === 'mixer-node' && edge.source.id === busId && edge.destination.kind === 'output'
	));
	if (!needsRouteRepair) return retainedGraph;
	const { masterChannels } = project;
	const { tracks } = resolveTerminalChannelWidths(project as TerminalWidthProject, masterChannels);
	if (command.busType === 'send') {
		return restoreRemovedMixerSendRoutes(project.mixer, retainedGraph, tracks, masterChannels, busId);
	}
	return restoreRemovedMixerGroupRoutes(project.mixer, retainedGraph, tracks, masterChannels);
}
