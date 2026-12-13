/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	defaultMixerChannelMapV21, mixerEndpointKeyV21, type MixerEdgeV21, type MixerGraphV21,
} from '../common/editor/mixer-graph-v21.ts';
import { resolveTerminalChannelWidths, type TerminalWidthProject } from '../common/editor/terminal-channel-widths.ts';

interface MixerWidths {
	readonly tracks: Pick<ReadonlyMap<string, number>, 'get'>;
	readonly nodes: Pick<ReadonlyMap<string, number>, 'get'>;
	readonly outputs: Pick<ReadonlyMap<string, number>, 'get'>;
	readonly master: number;
}

export function soundscaperMixerWidths(master: number, tracks: MixerWidths['tracks'],
	{ groups, sends, cues, outputs }: Pick<MixerGraphV21, 'groups' | 'sends' | 'cues' | 'outputs'>): MixerWidths {
	let nodeWidths: Map<string, number> | undefined;
	let outputWidths: Map<string, number> | undefined;
	return {
		master, tracks,
		nodes: { get: id => (nodeWidths ??= new Map([...groups, ...sends, ...cues].map(strip => [strip.id, strip.channelCount]))).get(id) },
		outputs: { get: id => (outputWidths ??= new Map(outputs.map(output => [output.id, output.channelCount]))).get(id) },
	};
}

/** Silence unavailable source channels on an admitted playback or delivery graph. */
export function projectSoundscaperMixerChannelMaps<Project extends object>(project: Project): Project {
	const input = project as Project & TerminalWidthProject & { readonly masterChannels: number; readonly mixer: MixerGraphV21 };
	const { mixer, masterChannels } = input;
	let tracks: ReadonlyMap<string, number> | undefined;
	const widths = soundscaperMixerWidths(Math.min(masterChannels, 32), {
		get: id => (tracks ??= resolvePlaybackTrackWidths(input, id)).get(id),
	}, mixer);
	let edges: MixerEdgeV21[] | undefined;
	for (const [index, edge] of mixer.edges.entries()) {
		if (!needsSourceWidth(edge)) continue;
		const sourceWidth = endpointWidth(edge.source, widths);
		if (!edge.channelMap.some(channel => channel >= sourceWidth)) continue;
		edges ??= [...mixer.edges];
		const channelMap = Object.freeze(edge.channelMap.map(channel => channel < sourceWidth ? channel : -1));
		edges[index] = Object.freeze({ ...edge, channelMap });
	}
	return edges ? Object.freeze({ ...project, mixer: Object.freeze({ ...mixer, edges: Object.freeze(edges) }) }) : project;
}

function resolvePlaybackTrackWidths(project: TerminalWidthProject & { readonly masterChannels: number; readonly mixer: MixerGraphV21 }, trackId: string) {
	const { mixer, tracks, clips, sources, masterChannels } = project;
	// An additional mapped track can use the complete width index shared by all routes.
	if (!tracks || tracks.length < 2 || mixer.edges.some(edge => (
		edge.source.kind === 'track' && edge.source.id !== trackId && needsSourceWidth(edge)
	))) return resolveTerminalChannelWidths({ tracks, clips, sources }, masterChannels).tracks;
	const track = tracks.find(({ id }) => id === trackId);
	const clipIds = new Set(track?.clipIds);
	const mappedClips = clips?.filter(({ id }) => clipIds.has(id));
	const sourceIds = new Set(mappedClips?.map(({ sourceId }) => sourceId));
	const mappedSources = sources?.filter(({ id }) => sourceIds.has(id));
	return resolveTerminalChannelWidths({ tracks: track ? [track] : [], clips: mappedClips, sources: mappedSources }, masterChannels).tracks;
}

function needsSourceWidth(edge: MixerEdgeV21): boolean {
	return edge.enabled && edge.channelMap.some(channel => channel > 0);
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
