/* SPDX-License-Identifier: AGPL-3.0-only */

import { applyMixerSurfaceCommandV21, type LegacyMixerCommandV21 } from '../common/editor/mixer-graph-surface-v21.ts';
import type { MixerGraphV21 } from '../common/editor/mixer-graph-v21.ts';
import { SOUNDSCAPER_PROJECT_SCHEMA_FAMILY } from '../common/editor/project-schema-identity.ts';
import { resolveTerminalChannelWidths, type TerminalWidthProject } from '../common/editor/terminal-channel-widths.ts';
import { restoreRemovedMixerGroupRoutes } from './editor-folder-mixer-routing.ts';

export function applySoundscaperMixerSurfaceCommand(
	project: Parameters<typeof applyMixerSurfaceCommandV21>[0],
	command: LegacyMixerCommandV21,
): MixerGraphV21 {
	const graph = applyMixerSurfaceCommandV21(project, command);
	if (project.schemaFamily !== SOUNDSCAPER_PROJECT_SCHEMA_FAMILY
		|| command.type !== 'mixer/bus-remove' || command.busType !== 'group') return graph;
	const { masterChannels } = project;
	const { tracks } = resolveTerminalChannelWidths(project as TerminalWidthProject, masterChannels);
	return restoreRemovedMixerGroupRoutes(project.mixer, graph, tracks, masterChannels);
}
