/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';

import { createProjectSoloGainResolverV21, createProjectVcaGainResolverV21 } from '../common/editor/engine/project-strip-control-index-v21.ts';
import { clipRackTrackInputChannelCounts } from '../common/editor/effect-signal-width.ts';
import type { MixerEndpointV21 } from '../common/editor/mixer-graph-v21.ts';
import { mixerEndpointKeyV21 } from '../common/editor/mixer-signal-edge-v21.ts';
import type { StripRef } from '../common/editor/parameter-address.ts';
import type { AudioTrackLeaf } from '../common/editor/project-media-types.ts';
import { reconcileAutoDuckControlRoutes } from './editor-auto-duck-routes.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { tracktionAutomationToken } from './tracktion-automation-contract.ts';
import { tracktionConstantGain } from './tracktion-legacy-automation.ts';
import { tracktionRackOutputWidth } from './tracktion-legacy-effects.ts';
import { element } from './tracktion-legacy-edit-xml.ts';
import { buildTracktionClipDetectors, buildTracktionSidechains, tracktionAuxLevel, type TracktionAuxRoute } from './tracktion-legacy-sidechains.ts';
import { resolveTracktionRouteGeometry, tracktionWideSpeakerMix } from './tracktion-route-geometry.ts';

/** Tracktion persists destination audio-track numbers and resolves them to Edit IDs on load. */
export function buildLegacyTracktionRouting(project: SoundscaperProject, tracks: readonly AudioTrackLeaf[],
	trackWidths: ReadonlyMap<string, number>, nextId: () => number, curves: ReadonlyMap<string, string>, includeTrackPan = true) {
	const mixer = reconcileAutoDuckControlRoutes(project, project, project.mixer, trackWidths);
	const { groups, sends, cues, vcas, outputs, edges } = mixer;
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
	const busById = new Map(buses.map(bus => [bus.id, bus]));
	const trackById = new Map(tracks.map(track => [track.id, track]));
	const destinations = new Map<string, string>();
	const outputGains = new Map<string, string>();
	const auxRoutes = new Map<string, TracktionAuxRoute[]>();
	const width = (endpoint: MixerEndpointV21): number =>
		(endpoint.kind === 'track' ? trackWidths.get(endpoint.id)
			: endpoint.kind === 'mixer-node' ? busById.get(endpoint.id)?.channelCount : undefined) ?? project.masterChannels;
	const clipWidths = clipRackTrackInputChannelCounts(project, trackWidths);
	const expandedTrackWidth = (source: MixerEndpointV21, original: number): number =>
		source.kind === 'track' ? Math.max(original, clipWidths.get(source.id) ?? original) : original;
	const geometry = resolveTracktionRouteGeometry(edges, width, (source, incoming, declared) => {
		const owner = source.kind === 'track' ? trackById.get(source.id)
			: source.kind === 'mixer-node' ? busById.get(source.id) : project.master;
		return tracktionRackOutputWidth(owner, expandedTrackWidth(source, incoming), expandedTrackWidth(source, declared));
	}, main.id, includeTrackPan);
	const mainInput = geometry.inputWidth({ kind: 'output', id: main.id });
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
		if (edge.destination.kind === 'effect-sidechain') throw unsupportedRouting();
		const key = mixerEndpointKeyV21(edge.source);
		const layout = geometry.routes.get(edge.id);
		const speakerMix = layout && tracktionWideSpeakerMix(layout.width, geometry.inputWidth(edge.destination));
		const channelMap = edge.level !== 0 || curve ? layout?.map : undefined;
		const discreteMap = edge.level !== 0 || curve ? layout?.discreteMap : undefined;
		const mappings = { ...(channelMap && { channelMap }), ...(discreteMap && { discreteMap }), ...(speakerMix && { speakerMix }) };
		const renderMonoFold = edge.destination.kind === 'output' && main.channelCount === 1 && mainInput === 2 && layout?.width === 2;
		if (edge.kind === 'send') {
			if (edge.destination.kind !== 'mixer-node' || !busTrackNumbers.has(edge.destination.id)) {
				throw unsupportedRouting();
			}
			addSend(key, { bus: auxInput(edge.destination.id), position: edge.position, enabled: edge.enabled,
				...mappings, ...tracktionAuxLevel(edge.level, curve, edge.id) });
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
			addSend(key, { bus, position: edge.position, enabled: true, ...mappings,
				...(renderMonoFold && { renderMonoFold }), ...tracktionAuxLevel(edge.level, curve, edge.id) });
			usesAuxAssignments = true;
			continue;
		}
		destinations.set(key, busTrack === undefined ? '(default audio output)' : `track ${busTrack}`);
		if (channelMap || discreteMap || speakerMix || renderMonoFold || curve || edge.level !== 1) {
			outputGains.set(key, element('SOUNDSCAPEROUTPUT', { ...(channelMap && { soundscaperChannelMap: channelMap }),
				...(discreteMap && { soundscaperDiscreteChannelMap: discreteMap }),
				...(speakerMix && { soundscaperSpeakerMix: speakerMix }),
				...(renderMonoFold && { soundscaperFoldOutputForRender: true }),
				...(curve && { soundscaperEdgeId: tracktionAutomationToken(edge.id) }) },
				curve ?? (edge.level !== 1 ? tracktionConstantGain(edge.level) : undefined)));
		}
	}
	const sidechains = buildTracktionSidechains(edges, width, geometry.rackWidth, nextAuxBus, nextId, addSend, curves, includeTrackPan);
	const clipDetectors = buildTracktionClipDetectors(project, source => expandedTrackWidth(source, geometry.inputWidth(source)),
		nextAuxBus + sidechains.detectors.length, nextId, addSend);
	const detectors = [...sidechains.detectors, ...clipDetectors.values()];
	// Keep pre-fader taps running and let the authored graph resolve solo
	// reachability across both the direct and auxiliary routes.
	const explicitMutes = masterOnTrack || usesAuxAssignments || cues.length > 0 || outputs.length > 1 || project.trackFolders.length > 0 || detectors.length > 0
		|| edges.some(edge => edge.kind === 'send' && edge.enabled && edge.position === 'pre-fader')
		|| project.automationLanes.some(({ address }) => address.kind === 'strip' && address.parameterId === 'mute');
	const soloOpen = explicitMutes ? createProjectSoloGainResolverV21(mixer, tracks, true) : undefined;
	return {
		mixer,
		buses,
		auxiliaryBuses,
		auxNumbers,
		masterOnTrack,
		masterAuxInput,
		mainAuxInput,
		mainSpeakerMix: tracktionWideSpeakerMix(mainInput, main.channelCount),
		inputWidth: (source: MixerEndpointV21) => expandedTrackWidth(source, geometry.inputWidth(source)),
		rackTargetWidth: (source: MixerEndpointV21) => expandedTrackWidth(source, width(source)),
		panWidth(source: MixerEndpointV21): number {
			// The discrete fader applies gain to the existing planes with no panning or channel expansion.
			if (!includeTrackPan) return 3;
			const declared = width(source);
			return declared > 2 ? declared : Math.min(2, geometry.rackWidth(source));
		},
		panSpeakerMix(source: MixerEndpointV21): string | undefined {
			return includeTrackPan && width(source) <= 2 ? tracktionWideSpeakerMix(geometry.rackWidth(source), 2) : undefined;
		},
		explicitMutes,
		detectors,
		clipDetectors,
		detector: sidechains.detector,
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

function unsupportedRouting(): Error {
	return new UnsupportedTracktionProjection('This Soundscaper project uses mixer routing that Tracktion project conversion does not support yet.');
}
