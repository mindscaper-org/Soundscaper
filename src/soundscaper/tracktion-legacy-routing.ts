/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';

import { createProjectSoloGainResolverV21, createProjectVcaGainResolverV21 } from '../common/editor/engine/project-strip-control-index-v21.ts';
import type { MixerEdgeV21, MixerEndpointV21 } from '../common/editor/mixer-graph-v21.ts';
import { mixerEndpointKeyV21, pannedMixerChannelMapV21 } from '../common/editor/mixer-signal-edge-v21.ts';
import type { StripRef } from '../common/editor/parameter-address.ts';
import type { AudioTrackLeaf } from '../common/editor/project-media-types.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { tracktionAutomationToken } from './tracktion-automation-contract.ts';
import { tracktionConstantGain } from './tracktion-legacy-automation.ts';
import { element } from './tracktion-legacy-edit-xml.ts';
import { buildTracktionSidechains, tracktionAuxLevel, type TracktionAuxRoute } from './tracktion-legacy-sidechains.ts';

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
	const masterRoutes = edges.filter(edge => edge.source.kind === 'master' && edge.enabled
		&& (edge.destination.kind !== 'output' || edge.destination.id === main.id)
		&& (edge.kind !== 'assignment' || edge.level !== 0 || curves.has(edge.id)));
	// The device master has one post-fader output. Use a Tracktion mixer track
	// when the authored master needs the same independent taps as other strips.
	const masterOnTrack = masterRoutes.length > 1
		|| masterRoutes.some(edge => edge.destination.kind !== 'output' || edge.position !== 'post-fader');
	const masterTrackNumber = masterOnTrack ? tracks.length + buses.length + 1 : undefined;
	const auxNumbers = new Map(auxiliaryBuses.map(({ id }, index) => [id, index]));
	let nextAuxBus = auxNumbers.size;
	let masterAuxInput: number | undefined;
	let mainAuxInput: number | undefined;
	let usesAuxAssignments = false;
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
		const fromMaster = edge.source.kind === 'master';
		if (fromMaster && !edge.enabled) continue;
		// The editor monitors the main logical output. Other outputs terminate
		// here, while their sources can still feed the programme via other taps.
		if (edge.destination.kind === 'output' && edge.destination.id !== main.id) continue;
		const curve = edge.enabled ? curves.get(edge.id) : undefined;
		if (edge.kind === 'assignment' && (!edge.enabled || (edge.level === 0 && !curve))) continue;
		const key = mixerEndpointKeyV21(edge.source);
		const sourceWidth = width(edge.source);
		const destinationWidth = edge.destination.kind === 'mixer-node' ? width(edge.destination) : main.channelCount;
		const channelMap = edge.enabled && (edge.level !== 0 || curve)
			? resolveTracktionChannelMap(edge, sourceWidth, destinationWidth) : undefined;
		if (edge.kind === 'send') {
			if (edge.destination.kind !== 'mixer-node' || !busTrackNumbers.has(edge.destination.id)) {
				throw unsupportedRouting();
			}
			addSend(key, { bus: auxInput(edge.destination.id), position: edge.position, enabled: edge.enabled,
				...(channelMap && { channelMap }), ...tracktionAuxLevel(edge.level, curve, edge.id) });
			continue;
		}
		if (edge.kind !== 'assignment') throw unsupportedRouting();
		const busTrack = edge.destination.kind === 'mixer-node' ? busTrackNumbers.get(edge.destination.id)
			: edge.destination.kind === 'master' ? masterTrackNumber : undefined;
		if (edge.destination.kind !== 'output' && edge.destination.kind !== 'master' && busTrack === undefined) throw unsupportedRouting();
		const directMain = edge.destination.kind === 'output' && (!fromMaster || masterOnTrack);
		if (directMain || destinations.has(key) || edge.position === 'pre-fader') {
			// A Tracktion strip has one direct output. Its other programme
			// assignments use aux returns, including the Main return after the master.
			const bus = directMain ? (mainAuxInput ??= nextAuxBus++)
				: edge.destination.kind === 'master' ? (masterAuxInput ??= nextAuxBus++)
				: edge.destination.kind === 'mixer-node' ? auxInput(edge.destination.id) : undefined;
			if (bus === undefined) throw unsupportedRouting();
			addSend(key, { bus, position: edge.position, enabled: true, ...(channelMap && { channelMap }), ...tracktionAuxLevel(edge.level, curve, edge.id) });
			usesAuxAssignments = true;
			continue;
		}
		destinations.set(key, busTrack === undefined ? '(default audio output)' : `track ${busTrack}`);
		if (channelMap || curve || edge.level !== 1) {
			outputGains.set(key, element('SOUNDSCAPEROUTPUT', { ...(channelMap && { soundscaperChannelMap: channelMap }),
				...(curve && { soundscaperEdgeId: tracktionAutomationToken(edge.id) }) },
				curve ?? (edge.level !== 1 ? tracktionConstantGain(edge.level) : undefined)));
		}
	}
	if (buses.some(({ channelCount }) => channelCount > 2)) throw unsupportedRouting();
	const sidechains = buildTracktionSidechains(edges, width, nextAuxBus, nextId, addSend, curves);
	// Keep pre-fader taps running and let the authored graph resolve solo
	// reachability across both the direct and auxiliary routes.
	const explicitMutes = masterOnTrack || usesAuxAssignments || cues.length > 0 || outputs.length > 1 || project.trackFolders.length > 0 || sidechains.detectors.length > 0
		|| edges.some(edge => edge.kind === 'send' && edge.enabled && edge.position === 'pre-fader')
		|| project.automationLanes.some(({ address }) => address.kind === 'strip' && address.parameterId === 'mute');
	const soloOpen = explicitMutes ? createProjectSoloGainResolverV21(project.mixer, tracks, true) : undefined;
	return {
		buses,
		auxiliaryBuses,
		auxNumbers,
		masterOnTrack,
		masterAuxInput,
		mainAuxInput,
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

function resolveTracktionChannelMap(edge: MixerEdgeV21, sourceWidth: number, destinationWidth: number): string | undefined {
	const authored = edge.channelMap;
	if (!authored.length) {
		if (destinationWidth === 1) throw unsupportedRouting();
		return undefined;
	}
	if (sourceWidth > 2 || destinationWidth > 2) throw unsupportedRouting();
	const tapWidth = edge.position === 'post-fader' ? 2 : sourceWidth;
	// A single channel from a post-fader mono strip folds the panned pair.
	if (sourceWidth === 1 && tapWidth === 2 && destinationWidth === 1 && authored.length === 1 && authored[0] === 0) return 'FF';
	const map = pannedMixerChannelMapV21(authored, tapWidth, sourceWidth);
	if (map.some(channel => channel >= tapWidth)) throw unsupportedRouting();
	const left = map[0] ?? -1;
	const right = destinationWidth === 1 ? left : map[1] ?? -1;
	if (left === 0 && right === 1) return undefined;
	const selectors = '-LR';
	return selectors.charAt(left + 1) + selectors.charAt(right + 1);
}

function unsupportedRouting(): Error {
	return new UnsupportedTracktionProjection('This Soundscaper project uses mixer routing that Tracktion project conversion does not support yet.');
}
