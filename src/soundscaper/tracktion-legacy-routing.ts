/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';

import { defaultMixerChannelMapV21, type MixerEdgePositionV21, type MixerEndpointV21 } from '../common/editor/mixer-graph-v21.ts';
import { mixerEndpointKeyV21 } from '../common/editor/mixer-signal-edge-v21.ts';
import type { AudioTrackLeaf } from '../common/editor/project-media-types.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

interface AuxRoute {
	readonly bus: number;
	readonly position: MixerEdgePositionV21;
	readonly level: number;
	readonly enabled: boolean;
}

/** Tracktion persists destination audio-track numbers and resolves them to Edit IDs on load. */
export function buildLegacyTracktionRouting(project: SoundscaperProject, tracks: readonly AudioTrackLeaf[], trackWidths: ReadonlyMap<string, number>) {
	const { groups, sends, cues, vcas, outputs, edges } = project.mixer;
	const [main] = outputs;
	if (cues.length || vcas.length || outputs.length !== 1 || main?.role !== 'main'
		|| main.channelCount !== project.masterChannels) throw unsupportedRouting();
	const buses = [...groups, ...sends];
	const groupNumbers = new Map(groups.map(({ id }, index) => [id, tracks.length + index + 1]));
	const auxNumbers = new Map(sends.map(({ id }, index) => [id, index]));
	const stereoMap = defaultMixerChannelMapV21(main.channelCount, main.channelCount);
	const destinations = new Map<string, string>();
	const auxRoutes = new Map<string, AuxRoute[]>();
	for (const edge of edges) {
		const key = mixerEndpointKeyV21(edge.source);
		const sourceWidth = edge.source.kind === 'track' ? trackWidths.get(edge.source.id) ?? project.masterChannels : project.masterChannels;
		const usesPannedPair = edge.position === 'post-fader' && sameProjectSnapshot(edge.channelMap, stereoMap);
		if (edge.channelMap.length && !usesPannedPair
			&& !sameProjectSnapshot(edge.channelMap, defaultMixerChannelMapV21(sourceWidth, main.channelCount))) {
			throw unsupportedRouting();
		}
		if (edge.kind === 'send') {
			const bus = edge.destination.kind === 'mixer-node' ? auxNumbers.get(edge.destination.id) : undefined;
			if (edge.source.kind === 'master' || bus === undefined || edge.level > 10 ** (6 / 20)) throw unsupportedRouting();
			const route = { bus, position: edge.position, level: edge.level, enabled: edge.enabled };
			const routes = auxRoutes.get(key);
			if (routes) routes.push(route);
			else auxRoutes.set(key, [route]);
			continue;
		}
		if (edge.kind !== 'assignment' || edge.position !== 'post-fader' || !edge.enabled
			|| (edge.level !== 0 && edge.level !== 1)) throw unsupportedRouting();
		if (destinations.has(key)) throw unsupportedRouting();
		if (edge.source.kind === 'master') {
			if (edge.destination.kind !== 'output' || edge.destination.id !== main.id) throw unsupportedRouting();
		} else if (edge.destination.kind !== 'master'
			&& (edge.destination.kind !== 'mixer-node' || !groupNumbers.has(edge.destination.id))) throw unsupportedRouting();
		// A disconnected Tracktion strip can still supply sends and detectors.
		const destination = edge.level === 0 ? '(none)'
			: edge.destination.kind === 'mixer-node' ? `track ${groupNumbers.get(edge.destination.id)!}` : '(default audio output)';
		destinations.set(key, destination);
	}
	if (destinations.size !== tracks.length + buses.length + 1
		|| buses.some(({ channelCount }) => channelCount !== project.masterChannels)) throw unsupportedRouting();
	return {
		buses,
		auxNumbers,
		masterOutputSilent: destinations.get(mixerEndpointKeyV21({ kind: 'master' })) === '(none)',
		sends(source: MixerEndpointV21): readonly AuxRoute[] { return auxRoutes.get(mixerEndpointKeyV21(source)) ?? []; },
		destination(source: MixerEndpointV21): string {
			const device = destinations.get(mixerEndpointKeyV21(source));
			if (!device) throw unsupportedRouting();
			return device;
		},
	};
}

function unsupportedRouting(): Error {
	return new UnsupportedTracktionProjection('This Soundscaper project uses mixer routing that Tracktion project conversion does not support yet.');
}
