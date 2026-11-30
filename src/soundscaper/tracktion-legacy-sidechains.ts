/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MixerEdgePositionV21, MixerEdgeV21, MixerEndpointV21 } from '../common/editor/mixer-graph-v21.ts';
import { mixerEndpointKeyV21 } from '../common/editor/mixer-signal-edge-v21.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

import { tracktionConstantGain } from './tracktion-legacy-automation.ts';
import { resolveTracktionRouteLayout, tracktionWideSpeakerMix } from './tracktion-route-geometry.ts';

export interface TracktionDetector {
	readonly trackId: number;
	readonly bus: number;
	readonly width: number;
}

interface Detector extends TracktionDetector {
	width: number;
	readonly taps: { readonly edge: MixerEdgeV21; readonly layout: ReturnType<typeof resolveTracktionRouteLayout> }[];
}

export interface TracktionAuxRoute {
	readonly bus: number;
	readonly position: MixerEdgePositionV21 | 'pre-effects';
	readonly level: number;
	readonly enabled: boolean;
	readonly curve?: string;
	readonly edgeId?: string;
	readonly channelMap?: string;
	readonly discreteMap?: string;
	readonly speakerMix?: string;
	readonly renderMonoFold?: true;
}

export function tracktionAuxLevel(level: number, curve: string | undefined, edgeId: string) {
	if (curve) return { level: 1, curve, edgeId };
	return level > 10 ** .3 ? { level: 1, curve: tracktionConstantGain(level) } : { level };
}

/** Clip ducking reads the control track after its clip effects and before its strip rack. */
export function buildTracktionClipDetectors(project: SoundscaperProject, width: (source: MixerEndpointV21) => number,
	firstBus: number, nextId: () => number, addSend: (stripKey: string, route: TracktionAuxRoute) => void) {
	const detectors = new Map<string, TracktionDetector>();
	for (const clip of project.clips) {
		if (clip.kind !== 'audio' || clip.effectsActive === false) continue;
		for (const effect of clip.effects ?? []) {
			if (effect.type !== 'audacity-auto-duck' || effect.enabled === false || effect.bypassed === true) continue;
			const { context } = effect;
			const control = context && typeof context === 'object' && 'controlTrackId' in context ? context.controlTrackId : null;
			if (typeof control !== 'string' || detectors.has(control)
				|| !project.tracks.some(track => track.type === 'audio' && track.id === control)) continue;
			const source = { kind: 'track', id: control } as const;
			const bus = firstBus + detectors.size;
			detectors.set(control, { bus, trackId: nextId(), width: width(source) });
			addSend(mixerEndpointKeyV21(source), { bus, position: 'pre-effects', enabled: true, level: 1 });
		}
	}
	return detectors;
}

export function buildTracktionSidechains(
	edges: readonly MixerEdgeV21[],
	width: (endpoint: MixerEndpointV21) => number,
	rackWidth: (endpoint: MixerEndpointV21) => number,
	firstAuxBus: number,
	nextId: () => number,
	addSend: (stripKey: string, route: TracktionAuxRoute) => void,
	curves: ReadonlyMap<string, string>,
	includeTrackPan = true,
) {
	const targets = new Map<string, Map<string, Detector>>();
	const detectors: Detector[] = [];
	let nextBus = firstAuxBus;
	for (const edge of edges) {
		if (edge.kind !== 'sidechain' || !edge.enabled || edge.destination.kind !== 'effect-sidechain') continue;
		const { strip, effectId } = edge.destination;
		const target = mixerEndpointKeyV21(strip);
		let effects = targets.get(target);
		if (!effects) targets.set(target, effects = new Map());
		let detector = effects.get(effectId);
		if (!detector) {
			detector = { trackId: nextId(), bus: nextBus++, width: 0, taps: [] };
			effects.set(effectId, detector);
			detectors.push(detector);
		}
		const layout = resolveTracktionRouteLayout(edge, width(edge.source), rackWidth(edge.source), width(strip), includeTrackPan);
		detector.width = Math.max(detector.width, layout.width);
		detector.taps.push({ edge, layout });
	}
	for (const detector of detectors) {
		for (const { edge, layout } of detector.taps) {
			const { map: channelMap, discreteMap } = layout;
			const speakerMix = tracktionWideSpeakerMix(layout.width, detector.width);
			addSend(mixerEndpointKeyV21(edge.source), { bus: detector.bus, position: edge.position, enabled: true,
				...(channelMap && { channelMap }), ...(discreteMap && { discreteMap }), ...(speakerMix && { speakerMix }),
				...tracktionAuxLevel(edge.level, curves.get(edge.id), edge.id) });
		}
	}
	return {
		detectors: detectors as readonly TracktionDetector[],
		detector(source: MixerEndpointV21, effectId: unknown): TracktionDetector | undefined {
			return typeof effectId === 'string' ? targets.get(mixerEndpointKeyV21(source))?.get(effectId) : undefined;
		},
	};
}
