/* SPDX-License-Identifier: AGPL-3.0-only */

import { defaultMixerChannelMapV21, type MixerEndpointV21 } from '../common/editor/mixer-graph-v21.ts';
import { mixerEndpointKeyV21 } from '../common/editor/mixer-signal-edge-v21.ts';
import type { AudioTrackLeaf } from '../common/editor/project-media-types.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import { resolveTerminalChannelWidths } from '../common/editor/terminal-channel-widths.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

/** Tracktion persists destination audio-track numbers and resolves them to Edit IDs on load. */
export function buildLegacyTracktionRouting(project: SoundscaperProject, tracks: readonly AudioTrackLeaf[]) {
	const { groups, sends, cues, vcas, outputs, edges } = project.mixer;
	const [main] = outputs;
	if (sends.length || cues.length || vcas.length || outputs.length !== 1 || main?.role !== 'main'
		|| main.channelCount !== project.masterChannels) throw unsupportedRouting();
	const groupNumbers = new Map(groups.map(({ id }, index) => [id, tracks.length + index + 1]));
	const trackWidths = resolveTerminalChannelWidths(project, project.masterChannels).tracks;
	const destinations = new Map<string, string>();
	for (const edge of edges) {
		if (edge.kind !== 'assignment' || edge.position !== 'post-fader' || !edge.enabled || edge.level !== 1) throw unsupportedRouting();
		const key = mixerEndpointKeyV21(edge.source);
		if (destinations.has(key)) throw unsupportedRouting();
		if (edge.source.kind === 'master') {
			if (edge.destination.kind !== 'output' || edge.destination.id !== main.id) throw unsupportedRouting();
		} else if (edge.destination.kind !== 'master'
			&& (edge.destination.kind !== 'mixer-node' || !groupNumbers.has(edge.destination.id))) throw unsupportedRouting();
		const sourceWidth = edge.source.kind === 'track' ? trackWidths.get(edge.source.id) ?? project.masterChannels : project.masterChannels;
		if (!sameProjectSnapshot(edge.channelMap, defaultMixerChannelMapV21(sourceWidth, main.channelCount))) throw unsupportedRouting();
		const destination = edge.destination.kind === 'mixer-node' ? `track ${groupNumbers.get(edge.destination.id)!}` : '(default audio output)';
		destinations.set(key, destination);
	}
	if (destinations.size !== tracks.length + groups.length + 1 || groups.some(({ channelCount, effects }) => (
		channelCount !== project.masterChannels || effects.length > 0
	))) throw unsupportedRouting();
	return {
		destination(source: MixerEndpointV21): string {
			const device = destinations.get(mixerEndpointKeyV21(source));
			if (!device) throw unsupportedRouting();
			return device;
		},
	};
}

function unsupportedRouting(): Error {
	return new Error('This Soundscaper project uses mixer routing that Tracktion project conversion does not support yet.');
}
