/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';

import { createProjectSoloGainResolverV21, createProjectVcaGainResolverV21 } from '../common/editor/engine/project-strip-control-index-v21.ts';
import { defaultMixerChannelMapV21, type MixerEdgeV21, type MixerEndpointV21 } from '../common/editor/mixer-graph-v21.ts';
import { mixerEndpointKeyV21 } from '../common/editor/mixer-signal-edge-v21.ts';
import type { StripRef } from '../common/editor/parameter-address.ts';
import type { AudioTrackLeaf } from '../common/editor/project-media-types.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { tracktionAutomationToken } from './tracktion-automation-contract.ts';
import { tracktionConstantGain } from './tracktion-legacy-automation.ts';
import { element } from './tracktion-legacy-edit-xml.ts';
import { buildTracktionSidechains, tracktionAuxLevel, type TracktionAuxRoute, type TracktionMonoRoute } from './tracktion-legacy-sidechains.ts';

/** Tracktion persists destination audio-track numbers and resolves them to Edit IDs on load. */
export function buildLegacyTracktionRouting(project: SoundscaperProject, tracks: readonly AudioTrackLeaf[],
	trackWidths: ReadonlyMap<string, number>, nextId: () => number, curves: ReadonlyMap<string, string>) {
	const { groups, sends, cues, vcas, outputs, edges } = project.mixer;
	const main = outputs.find(({ role }) => role === 'main');
	if (main?.channelCount !== project.masterChannels) throw unsupportedRouting();
	const vcaGain = createProjectVcaGainResolverV21(vcas);
	const auxiliaryBuses = [...sends, ...cues];
	const buses = [...groups, ...auxiliaryBuses];
	const busTrackNumbers = new Map(buses.map(({ id }, index) => [id, tracks.length + index + 1]));
	const auxNumbers = new Map(auxiliaryBuses.map(({ id }, index) => [id, index]));
	let nextAuxBus = auxNumbers.size;
	let masterAuxInput: number | undefined;
	let usesAuxAssignments = false;
	const stereoMap = defaultMixerChannelMapV21(2, 2);
	const busWidths = new Map(buses.map(({ id, channelCount }) => [id, channelCount]));
	const destinations = new Map<string, string>();
	const outputGains = new Map<string, string>();
	const auxRoutes = new Map<string, TracktionAuxRoute[]>();
	const width = (endpoint: MixerEndpointV21): number =>
		(endpoint.kind === 'track' ? trackWidths.get(endpoint.id)
			: endpoint.kind === 'mixer-node' ? busWidths.get(endpoint.id) : undefined) ?? project.masterChannels;
	const addSend = (key: string, route: TracktionAuxRoute): void => {
		const routes = auxRoutes.get(key);
		if (routes) routes.push(route);
		else auxRoutes.set(key, [route]);
	};
	const auxInput = (id: string): number => {
		const existing = auxNumbers.get(id);
		if (existing !== undefined) return existing;
		const bus = nextAuxBus++;
		auxNumbers.set(id, bus);
		return bus;
	};
	for (const edge of edges) {
		if (edge.kind === 'sidechain') continue;
		// The editor monitors the main logical output. Other outputs terminate
		// here, while their sources can still feed the programme via other taps.
		if (edge.destination.kind === 'output' && edge.destination.id !== main.id) continue;
		const curve = edge.enabled ? curves.get(edge.id) : undefined;
		if (edge.kind === 'assignment' && (!edge.enabled || (edge.level === 0 && !curve))) continue;
		const key = mixerEndpointKeyV21(edge.source);
		const sourceWidth = width(edge.source);
		const destinationWidth = edge.destination.kind === 'mixer-node' ? width(edge.destination) : main.channelCount;
		const monoRoute = destinationWidth === 1 && edge.enabled && (edge.level !== 0 || curve)
			? resolveMonoRoute(edge, sourceWidth) : undefined;
		const usesPannedPair = destinationWidth === 2 && edge.position === 'post-fader' && sameProjectSnapshot(edge.channelMap, stereoMap);
		if (edge.enabled && (edge.level !== 0 || curve) && edge.channelMap.length && !monoRoute && !usesPannedPair
			&& !sameProjectSnapshot(edge.channelMap, defaultMixerChannelMapV21(sourceWidth, destinationWidth))) {
			throw unsupportedRouting();
		}
		if (edge.kind === 'send') {
			if (edge.source.kind === 'master' || edge.destination.kind !== 'mixer-node' || !busTrackNumbers.has(edge.destination.id)) {
				throw unsupportedRouting();
			}
			addSend(key, { bus: auxInput(edge.destination.id), position: edge.position, enabled: edge.enabled,
				...(monoRoute && { monoRoute }), ...tracktionAuxLevel(edge.level, curve, edge.id) });
			continue;
		}
		if (edge.kind !== 'assignment') throw unsupportedRouting();
		const busTrack = edge.destination.kind === 'mixer-node' ? busTrackNumbers.get(edge.destination.id) : undefined;
		if (edge.source.kind === 'master') {
			if (edge.destination.kind !== 'output' || edge.destination.id !== main.id || edge.position !== 'post-fader' || destinations.has(key)) {
				throw unsupportedRouting();
			}
		} else if (edge.destination.kind !== 'master' && busTrack === undefined) throw unsupportedRouting();
		if (destinations.has(key) || edge.position === 'pre-fader') {
			// A Tracktion strip has one direct output. Its other programme
			// assignments arrive through native aux returns before the destination rack.
			const bus = edge.destination.kind === 'master' ? (masterAuxInput ??= nextAuxBus++)
				: edge.destination.kind === 'mixer-node' ? auxInput(edge.destination.id) : undefined;
			if (bus === undefined) throw unsupportedRouting();
			addSend(key, { bus, position: edge.position, enabled: true, ...(monoRoute && { monoRoute }), ...tracktionAuxLevel(edge.level, curve, edge.id) });
			usesAuxAssignments = true;
			continue;
		}
		destinations.set(key, busTrack === undefined ? '(default audio output)' : `track ${busTrack}`);
		if (monoRoute || curve || edge.level !== 1) {
			outputGains.set(key, element('SOUNDSCAPEROUTPUT', { ...(monoRoute && { soundscaperMonoRoute: monoRoute }),
				...(curve && { soundscaperEdgeId: tracktionAutomationToken(edge.id) }) },
				curve ?? (edge.level !== 1 ? tracktionConstantGain(edge.level) : undefined)));
		}
	}
	if (buses.some(({ channelCount }) => channelCount > 2)) throw unsupportedRouting();
	const sidechains = buildTracktionSidechains(edges, width, nextAuxBus, nextId, addSend, curves);
	// Keep pre-fader taps running and let the authored graph resolve solo
	// reachability across both the direct and auxiliary routes.
	const explicitMutes = usesAuxAssignments || cues.length > 0 || outputs.length > 1 || project.trackFolders.length > 0 || sidechains.detectors.length > 0
		|| edges.some(edge => edge.kind === 'send' && edge.enabled && edge.position === 'pre-fader')
		|| project.automationLanes.some(({ address }) => address.kind === 'strip' && address.parameterId === 'mute');
	const soloOpen = explicitMutes ? createProjectSoloGainResolverV21(project.mixer, tracks, true) : undefined;
	return {
		buses,
		auxiliaryBuses,
		auxNumbers,
		masterAuxInput,
		explicitMutes,
		...sidechains,
		soloOpen(source: MixerEndpointV21): boolean {
			return soloOpen?.(mixerEndpointKeyV21(source)) ?? true;
		},
		vcaGain(source: StripRef): number {
			const gain = vcaGain(source, true);
			if (!Number.isFinite(Math.fround(gain))) throw unsupportedRouting();
			return gain;
		},
		masterOutputSilent: !destinations.has(mixerEndpointKeyV21({ kind: 'master' })),
		outputGain(source: MixerEndpointV21): string | undefined {
			return outputGains.get(mixerEndpointKeyV21(source));
		},
		sends(source: MixerEndpointV21): readonly TracktionAuxRoute[] { return auxRoutes.get(mixerEndpointKeyV21(source)) ?? []; },
		destination(source: MixerEndpointV21): string {
			return destinations.get(mixerEndpointKeyV21(source)) ?? '(none)';
		},
	};
}

function resolveMonoRoute(edge: MixerEdgeV21, sourceWidth: number): TracktionMonoRoute {
	const [channel] = edge.channelMap;
	if (channel === -1) return 'silence';
	const postFader = edge.position === 'post-fader';
	if (channel === 1 && (postFader || sourceWidth === 2)) return 'right';
	if (channel !== 0) throw unsupportedRouting();
	// A post-fader mono strip carries the two sides of its panner.
	return postFader && sourceWidth === 1 && edge.channelMap.length === 1 ? 'fold' : 'left';
}

function unsupportedRouting(): Error {
	return new UnsupportedTracktionProjection('This Soundscaper project uses mixer routing that Tracktion project conversion does not support yet.');
}
