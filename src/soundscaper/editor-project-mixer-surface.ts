/* SPDX-License-Identifier: AGPL-3.0-only */

import { applyMixerSurfaceCommandV21, type LegacyMixerCommandV21 } from '../common/editor/mixer-graph-surface-v21.ts';
import type { MixerGraphV21 } from '../common/editor/mixer-graph-v21.ts';
import { resolveTerminalChannelWidths } from '../common/editor/terminal-channel-widths.ts';
import { restoreRemovedMixerGroupRoutes } from './editor-folder-mixer-routing.ts';
import type { SoundscaperProject } from './editor-project.ts';

export function applySoundscaperMixerSurfaceCommand(project: SoundscaperProject, command: LegacyMixerCommandV21): MixerGraphV21 {
	const graph = applyMixerSurfaceCommandV21(project, command);
	if (command.type !== 'mixer/bus-remove' || command.busType !== 'group') return graph;
	const { masterChannels } = project;
	const { tracks } = resolveTerminalChannelWidths(project, masterChannels);
	return restoreRemovedMixerGroupRoutes(project.mixer, graph, tracks, masterChannels);
}
