/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MixerEdgeV21, MixerEndpointV21 } from '../common/editor/mixer-graph-v21.ts';
import { mixerEndpointKeyV21, pannedMixerChannelMapV21 } from '../common/editor/mixer-signal-edge-v21.ts';
import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';

type Width = (endpoint: MixerEndpointV21) => number;
interface RoutingNode {
	pending: number;
	width: number;
	outgoing: MixerEdgeV21[];
}
interface RouteGeometry {
	readonly width: number;
	readonly map?: string;
}

/** An implicit connection carries its tap width. A bus panner sees the widest incoming signal. */
export function resolveTracktionRouteGeometry(edges: readonly MixerEdgeV21[], declared: Width, mainId: string) {
	const nodes = new Map<string, RoutingNode>();
	const routes = new Map<string, RouteGeometry>();
	const node = (endpoint: MixerEndpointV21): RoutingNode => {
		const key = mixerEndpointKeyV21(endpoint);
		const existing = nodes.get(key);
		if (existing) return existing;
		const added: RoutingNode = { pending: 0, width: 0, outgoing: [] };
		nodes.set(key, added);
		return added;
	};
	for (const edge of edges) {
		if (!edge.enabled || edge.kind === 'sidechain' || edge.destination.kind === 'effect-sidechain') continue;
		if (edge.destination.kind === 'output' && edge.destination.id !== mainId) continue;
		// A silent but enabled route still contributes its channel count.
		node(edge.source).outgoing.push(edge);
		if (edge.destination.kind !== 'output') node(edge.destination).pending++;
	}
	const ready = [...nodes.values()].filter(({ pending }) => pending === 0);
	for (let index = 0; index < ready.length; index++) {
		const { width, outgoing } = ready[index]!;
		for (const edge of outgoing) {
			const { destination } = edge;
			if (destination.kind === 'effect-sidechain') continue;
			const source = declared(edge.source);
			const route = mapTracktionRoute(edge, source, width || source, declared(destination));
			routes.set(edge.id, route);
			if (destination.kind === 'output') continue;
			const target = node(destination);
			target.width = Math.max(target.width, route.width);
			if (--target.pending === 0) ready.push(target);
		}
	}
	return {
		routes,
		inputWidth: (source: MixerEndpointV21) => nodes.get(mixerEndpointKeyV21(source))?.width || declared(source),
	};
}

function mapTracktionRoute(edge: MixerEdgeV21, sourceWidth: number, inputWidth: number, destinationWidth: number): RouteGeometry {
	if (sourceWidth > 2 || destinationWidth > 2) throw unsupportedChannels();
	const post = edge.position === 'post-fader';
	const tapWidth = post ? 2 : sourceWidth;
	const signalWidth = post ? 2 : inputWidth;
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
	const select = (channel = -1) => channel < signalWidth ? '-LR'.charAt(channel + 1) : '-';
	const left = select(map[0]);
	const right = destinationWidth === 1 ? left : select(map[1]);
	return { width: destinationWidth, ...(left + right !== 'LR' && { map: left + right }) };
}

function unsupportedChannels(): Error {
	return new UnsupportedTracktionProjection('This Soundscaper project uses mixer routing that Tracktion project conversion does not support yet.');
}
