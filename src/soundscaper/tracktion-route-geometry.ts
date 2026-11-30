/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MixerEdgeV21, MixerEndpointV21 } from '../common/editor/mixer-graph-v21.ts';
import { mixerEndpointKeyV21, pannedMixerChannelMapV21 } from '../common/editor/mixer-signal-edge-v21.ts';
import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';

type Width = (endpoint: MixerEndpointV21) => number;
interface RoutingNode {
	readonly endpoint: MixerEndpointV21;
	pending: number;
	width: number;
	rackWidth: number;
	outgoing: MixerEdgeV21[];
}
interface RouteGeometry {
	readonly width: number;
	readonly map?: string;
	readonly discreteMap?: string;
}

/** An implicit connection carries its tap width. A bus panner sees the widest incoming signal. */
export function resolveTracktionRouteGeometry(edges: readonly MixerEdgeV21[], declared: Width,
	rackOutput: (source: MixerEndpointV21, incoming: number, declared: number) => number, mainId: string, includeTrackPan = true) {
	const nodes = new Map<string, RoutingNode>();
	const routes = new Map<string, RouteGeometry>();
	const node = (endpoint: MixerEndpointV21): RoutingNode => {
		const key = mixerEndpointKeyV21(endpoint);
		const existing = nodes.get(key);
		if (existing) return existing;
		const added: RoutingNode = { endpoint, pending: 0, width: 0, rackWidth: 0, outgoing: [] };
		nodes.set(key, added);
		return added;
	};
	for (const edge of edges) {
		if (!edge.enabled || edge.kind === 'sidechain' || edge.destination.kind === 'effect-sidechain') continue;
		if (edge.destination.kind === 'output' && edge.destination.id !== mainId) continue;
		// A silent but enabled route still contributes its channel count.
		node(edge.source).outgoing.push(edge);
		node(edge.destination).pending++;
	}
	const ready = [...nodes.values()].filter(({ pending }) => pending === 0);
	for (let index = 0; index < ready.length; index++) {
		const source = ready[index]!;
		if (source.endpoint.kind === 'output') continue;
		const sourceWidth = declared(source.endpoint);
		source.rackWidth = rackOutput(source.endpoint, source.width || sourceWidth, sourceWidth);
		for (const edge of source.outgoing) {
			const { destination } = edge;
			if (destination.kind === 'effect-sidechain') continue;
			const route = resolveTracktionRouteLayout(edge, sourceWidth, source.rackWidth, declared(destination), includeTrackPan);
			routes.set(edge.id, route);
			const target = node(destination);
			target.width = Math.max(target.width, route.width);
			if (--target.pending === 0) ready.push(target);
		}
	}
	return {
		routes,
		inputWidth: (source: MixerEndpointV21) => nodes.get(mixerEndpointKeyV21(source))?.width || declared(source),
		rackWidth: (source: MixerEndpointV21) => nodes.get(mixerEndpointKeyV21(source))?.rackWidth || declared(source),
	};
}

export function tracktionWideSpeakerMix(input: number, output: number): string | undefined {
	return input !== output && Math.max(input, output) > 2 ? `${input}:${output}` : undefined;
}

export function resolveTracktionRouteLayout(edge: MixerEdgeV21, sourceWidth: number, rackWidth: number, destinationWidth: number,
	includeTrackPan = true): RouteGeometry {
	const post = includeTrackPan && edge.position === 'post-fader' && sourceWidth <= 2;
	const tapWidth = post ? 2 : sourceWidth;
	const signalWidth = post ? 2 : rackWidth;
	const authored = edge.channelMap;
	if (post && sourceWidth === 1 && destinationWidth === 1 && authored.length === 1 && authored[0] === 0) {
		return { width: 1, map: 'FF' };
	}
	const map = pannedMixerChannelMapV21(authored, tapWidth, sourceWidth);
	if (!map.length || (tapWidth === destinationWidth && map.length === destinationWidth
		&& map.every((channel, index) => channel === index))) {
		return { width: signalWidth, ...(signalWidth === 1 && { map: 'LL' }) };
	}
	if (map.some(channel => channel >= tapWidth)) throw unsupportedChannels();
	if (signalWidth > 2 || destinationWidth > 2) {
		const channels = Array.from({ length: Math.max(2, destinationWidth) }, (_, index) => {
			const input = map[destinationWidth === 1 ? 0 : index] ?? -1;
			return input < signalWidth ? input : -1;
		});
		return { width: destinationWidth, discreteMap: channels.join(',') };
	}
	const select = (channel = -1) => channel < signalWidth ? '-LR'.charAt(channel + 1) : '-';
	const left = select(map[0]);
	const right = destinationWidth === 1 ? left : select(map[1]);
	return { width: destinationWidth, ...(left + right !== 'LR' && { map: left + right }) };
}

function unsupportedChannels(): Error {
	return new UnsupportedTracktionProjection('This Soundscaper project uses mixer routing that Tracktion project conversion does not support yet.');
}
