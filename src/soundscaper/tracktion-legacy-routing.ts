/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';

import { createProjectSoloGainResolverV21 } from '../common/editor/engine/project-strip-control-index-v21.ts';
import { defaultMixerChannelMapV21, type MixerEndpointV21 } from '../common/editor/mixer-graph-v21.ts';
import { mixerEndpointKeyV21 } from '../common/editor/mixer-signal-edge-v21.ts';
import type { AudioTrackLeaf } from '../common/editor/project-media-types.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { tracktionAutomationToken } from './tracktion-automation-contract.ts';
import { tracktionConstantGain } from './tracktion-legacy-automation.ts';
import { element } from './tracktion-legacy-edit-xml.ts';
import { buildTracktionSidechains, tracktionAuxLevel, type TracktionAuxRoute } from './tracktion-legacy-sidechains.ts';

/** Tracktion persists destination audio-track numbers and resolves them to Edit IDs on load. */
export function buildLegacyTracktionRouting(project: SoundscaperProject, tracks: readonly AudioTrackLeaf[],
	trackWidths: ReadonlyMap<string, number>, nextId: () => number, curves: ReadonlyMap<string, string>) {
	const { groups, sends, cues, vcas, outputs, edges } = project.mixer;
	const [main] = outputs;
	if (cues.length || vcas.length || outputs.length !== 1 || main?.role !== 'main'
		|| main.channelCount !== project.masterChannels) throw unsupportedRouting();
	const buses = [...groups, ...sends];
	const groupNumbers = new Map(groups.map(({ id }, index) => [id, tracks.length + index + 1]));
	const auxNumbers = new Map(sends.map(({ id }, index) => [id, index]));
	const stereoMap = defaultMixerChannelMapV21(main.channelCount, main.channelCount);
	const destinations = new Map<string, string>();
	const outputGains = new Map<string, string>();
	const auxRoutes = new Map<string, TracktionAuxRoute[]>();
	const width = (endpoint: MixerEndpointV21): number =>
		endpoint.kind === 'track' ? trackWidths.get(endpoint.id) ?? project.masterChannels : project.masterChannels;
	const addSend = (key: string, route: TracktionAuxRoute): void => {
		const routes = auxRoutes.get(key);
		if (routes) routes.push(route);
		else auxRoutes.set(key, [route]);
	};
	const sidechains = buildTracktionSidechains(edges, width, sends.length, nextId, addSend, curves);
	// A native track mute can prevent pre-fader signals from entering the
	// graph. Keep the sources running when these taps or mute lanes need them.
	const explicitMutes = project.trackFolders.length > 0 || sidechains.detectors.length > 0
		|| edges.some(edge => edge.kind === 'send' && edge.enabled && edge.position === 'pre-fader')
		|| project.automationLanes.some(({ address }) => address.kind === 'strip' && address.parameterId === 'mute');
	const soloOpen = explicitMutes ? createProjectSoloGainResolverV21(project.mixer, tracks, true) : undefined;
	for (const edge of edges) {
		if (edge.kind === 'sidechain') continue;
		const curve = edge.enabled ? curves.get(edge.id) : undefined;
		const key = mixerEndpointKeyV21(edge.source);
		const sourceWidth = width(edge.source);
		const usesPannedPair = edge.position === 'post-fader' && sameProjectSnapshot(edge.channelMap, stereoMap);
		if (edge.enabled && (edge.level !== 0 || curve) && edge.channelMap.length && !usesPannedPair
			&& !sameProjectSnapshot(edge.channelMap, defaultMixerChannelMapV21(sourceWidth, main.channelCount))) {
			throw unsupportedRouting();
		}
		if (edge.kind === 'send') {
			const bus = edge.destination.kind === 'mixer-node' ? auxNumbers.get(edge.destination.id) : undefined;
			if (edge.source.kind === 'master' || bus === undefined) throw unsupportedRouting();
			addSend(key, { bus, position: edge.position, enabled: edge.enabled, ...tracktionAuxLevel(edge.level, curve, edge.id) });
			continue;
		}
		if (edge.kind !== 'assignment' || edge.position !== 'post-fader') throw unsupportedRouting();
		if (destinations.has(key)) throw unsupportedRouting();
		if (edge.source.kind === 'master') {
			if (edge.destination.kind !== 'output' || edge.destination.id !== main.id) throw unsupportedRouting();
		} else if (edge.destination.kind !== 'master'
			&& (edge.destination.kind !== 'mixer-node' || !groupNumbers.has(edge.destination.id))) throw unsupportedRouting();
		// A disconnected Tracktion strip can still supply sends and detectors.
		const destination = !edge.enabled || (edge.level === 0 && !curve) ? '(none)'
			: edge.destination.kind === 'mixer-node' ? `track ${groupNumbers.get(edge.destination.id)!}` : '(default audio output)';
		destinations.set(key, destination);
		if (destination !== '(none)' && (curve || edge.level !== 1)) {
			outputGains.set(key, element('SOUNDSCAPEROUTPUT', curve ? { soundscaperEdgeId: tracktionAutomationToken(edge.id) } : {},
				curve ?? tracktionConstantGain(edge.level)));
		}
	}
	if (destinations.size !== tracks.length + buses.length + 1
		|| buses.some(({ channelCount }) => channelCount !== project.masterChannels)) throw unsupportedRouting();
	return {
		buses,
		auxNumbers,
		explicitMutes,
		...sidechains,
		soloOpen(source: MixerEndpointV21): boolean {
			return soloOpen?.(mixerEndpointKeyV21(source)) ?? true;
		},
		masterOutputSilent: destinations.get(mixerEndpointKeyV21({ kind: 'master' })) === '(none)',
		outputGain(source: MixerEndpointV21): string | undefined {
			return outputGains.get(mixerEndpointKeyV21(source));
		},
		sends(source: MixerEndpointV21): readonly TracktionAuxRoute[] { return auxRoutes.get(mixerEndpointKeyV21(source)) ?? []; },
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
