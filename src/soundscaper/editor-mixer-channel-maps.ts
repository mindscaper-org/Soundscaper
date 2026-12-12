/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	defaultMixerChannelMapV21, mixerEndpointKeyV21, type MixerEdgeV21, type MixerGraphV21,
} from '../common/editor/mixer-graph-v21.ts';

interface MixerWidths {
	readonly tracks: ReadonlyMap<string, number>;
	readonly nodes: ReadonlyMap<string, number>;
	readonly outputs: ReadonlyMap<string, number>;
	readonly master: number;
}

export function soundscaperMixerWidths(master: number, tracks: ReadonlyMap<string, number>,
	{ groups, sends, cues, outputs }: Pick<MixerGraphV21, 'groups' | 'sends' | 'cues' | 'outputs'>): MixerWidths {
	return { master, tracks, nodes: new Map([...groups, ...sends, ...cues].map(strip => [strip.id, strip.channelCount])),
		outputs: new Map(outputs.map(output => [output.id, output.channelCount])) };
}

/** Restate defaults and keep usable channel choices on edited routes. */
export function restateSoundscaperMixerChannelMap(edge: MixerEdgeV21, previous: MixerWidths, next: MixerWidths): MixerEdgeV21 {
	if (edge.channelMap.length === 0) return edge;
	const priorSource = endpointWidth(edge.source, previous);
	const priorDestination = endpointWidth(edge.destination, previous);
	const sourceChannels = endpointWidth(edge.source, next);
	const destinationChannels = endpointWidth(edge.destination, next);
	if (sourceChannels === priorSource && destinationChannels === priorDestination) return edge;
	if (!sameChannelMap(edge.channelMap, defaultMixerChannelMapV21(priorSource, priorDestination))) {
		if (edge.destination.kind === 'effect-sidechain' || edge.channelMap.every(channel => channel < sourceChannels)) return edge;
		// Keep the existing fallback for compact mixer routes that lose a source channel.
		const routeId = `${edge.kind}:${mixerEndpointKeyV21(edge.source)}:${mixerEndpointKeyV21(edge.destination)}`;
		if (edge.id !== routeId) return edge;
	}
	const channelMap = defaultMixerChannelMapV21(sourceChannels, destinationChannels);
	return sameChannelMap(edge.channelMap, channelMap) ? edge : { ...edge, channelMap };
}

function endpointWidth(endpoint: MixerEdgeV21['source'] | MixerEdgeV21['destination'], widths: MixerWidths): number {
	switch (endpoint.kind) {
		case 'track': return widths.tracks.get(endpoint.id) ?? widths.master;
		case 'mixer-node': return widths.nodes.get(endpoint.id) ?? widths.master;
		case 'output': return widths.outputs.get(endpoint.id) ?? widths.master;
		case 'effect-sidechain': return endpointWidth(endpoint.strip, widths);
		case 'master': return widths.master;
	}
}

function sameChannelMap(left: readonly number[], right: readonly number[]): boolean {
	return left.length === right.length && left.every((channel, index) => channel === right[index]);
}
