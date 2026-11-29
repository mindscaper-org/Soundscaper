/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MixerEdgePositionV21, MixerEdgeV21, MixerEndpointV21 } from '../common/editor/mixer-graph-v21.ts';
import { mixerEndpointKeyV21, pannedMixerChannelMapV21 } from '../common/editor/mixer-signal-edge-v21.ts';

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import { tracktionConstantGain } from './tracktion-legacy-automation.ts';

export interface TracktionDetectorTap {
	readonly bus: number;
	readonly channelMap?: string;
}

interface Detector {
	readonly trackId: number;
	readonly taps: Map<string, TracktionDetectorTap>;
}

export interface TracktionAuxRoute {
	readonly bus: number;
	readonly position: MixerEdgePositionV21;
	readonly level: number;
	readonly enabled: boolean;
	readonly curve?: string;
	readonly edgeId?: string;
	readonly channelMap?: string;
	readonly discreteMap?: string;
	readonly speakerMix?: string;
	readonly renderMonoFold?: true;
}

export function tracktionAuxLevel(level: number, curve: string | undefined, edgeId: string, mappingGain = 1) {
	if (curve) return { level: mappingGain, curve, edgeId };
	const gain = level * mappingGain;
	return gain > 10 ** .3 ? { level: 1, curve: tracktionConstantGain(gain) } : { level: gain };
}

export function buildTracktionSidechains(
	edges: readonly MixerEdgeV21[],
	width: (endpoint: MixerEndpointV21) => number,
	rackWidth: (endpoint: MixerEndpointV21) => number,
	firstAuxBus: number,
	nextId: () => number,
	addSend: (stripKey: string, route: TracktionAuxRoute) => void,
	curves: ReadonlyMap<string, string>,
) {
	const targets = new Map<string, Map<string, Detector>>();
	const detectors: Detector[] = [];
	let nextBus = firstAuxBus;
	for (const edge of edges) {
		if (edge.kind !== 'sidechain' || !edge.enabled || edge.destination.kind !== 'effect-sidechain') continue;
		const { strip, effectId } = edge.destination;
		const sourceWidth = width(edge.source);
		const targetWidth = width(strip);
		if (sourceWidth > 2 || targetWidth > 2) {
			throw new UnsupportedTracktionProjection('This Soundscaper sidechain is outside the supported Tracktion routing range.');
		}
		const target = mixerEndpointKeyV21(strip);
		let effects = targets.get(target);
		if (!effects) targets.set(target, effects = new Map());
		let detector = effects.get(effectId);
		if (!detector) {
			detector = { trackId: nextId(), taps: new Map() };
			effects.set(effectId, detector);
			detectors.push(detector);
		}
		const postFader = edge.position === 'post-fader';
		const { map, gain } = detectorChannelMap(edge.channelMap, sourceWidth, rackWidth(edge.source), targetWidth, postFader);
		let tap = detector.taps.get(map);
		if (!tap) {
			tap = { bus: nextBus++, ...(map !== '' && map !== '0:0,1:1' && { channelMap: map }) };
			detector.taps.set(map, tap);
		}
		addSend(mixerEndpointKeyV21(edge.source), { bus: tap.bus, position: edge.position, enabled: edge.enabled,
			...tracktionAuxLevel(edge.level, curves.get(edge.id), edge.id, gain) });
	}
	return {
		detectors,
		detector(source: MixerEndpointV21, effectId: unknown): number | undefined {
			return typeof effectId === 'string' ? targets.get(mixerEndpointKeyV21(source))?.get(effectId)?.trackId : undefined;
		},
	};
}

function detectorChannelMap(authored: readonly number[], sourceWidth: number, rackWidth: number, targetWidth: number, postFader: boolean) {
	// Stereo pan widens a mono strip after its fader. A mono connection at
	// the detector boundary folds that panned pair with the speaker downmix.
	if (postFader && sourceWidth === 1 && targetWidth === 1 && authored.length === 1 && authored[0] === 0) {
		return { map: '0:0,1:0,0:1,1:1', gain: 0.5 };
	}
	const declaredTapWidth = postFader ? 2 : sourceWidth;
	const signalWidth = postFader ? 2 : rackWidth;
	const channels = pannedMixerChannelMapV21(authored, declaredTapWidth, sourceWidth);
	if (!channels.length || (declaredTapWidth === targetWidth && channels.length === targetWidth
		&& channels.every((channel, index) => channel === index))) {
		return { map: signalWidth === 1 ? '0:0,0:1' : '0:0,1:1', gain: 1 };
	}
	const routes: string[] = [];
	for (let destination = 0; destination < 2; destination += 1) {
		const source = channels[targetWidth === 1 ? 0 : destination];
		if (source !== undefined && source >= 0 && source < signalWidth) routes.push(`${source}:${destination}`);
	}
	return { map: routes.join(','), gain: routes.length ? 1 : 0 };
}
