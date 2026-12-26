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
	const masterWidth = Math.min(masterChannels, 32);
	let tracks: ReadonlyMap<string, number> | undefined;
	let nodes: ReadonlyMap<string, number> | undefined;
	let edges: MixerEdgeV21[] | undefined;
	for (const [index, edge] of mixer.edges.entries()) {
		if (!needsSourceWidth(edge)) continue;
		const { source } = edge;
		let sourceWidth = masterWidth;
		if (source.kind === 'track') sourceWidth = (tracks ??= resolvePlaybackTrackWidths(input, source.id)).get(source.id) ?? masterWidth;
		else if (source.kind === 'mixer-node') sourceWidth = (nodes ??= resolvePlaybackNodeWidths(mixer)).get(source.id) ?? masterWidth;
		if (!edge.channelMap.some(channel => channel >= sourceWidth)) continue;
		edges ??= [...mixer.edges];
		const channelMap = Object.freeze(edge.channelMap.map(channel => channel < sourceWidth ? channel : -1));
		edges[index] = Object.freeze({ ...edge, channelMap });
	}
	return edges ? Object.freeze({ ...project, mixer: Object.freeze({ ...mixer, edges: Object.freeze(edges) }) }) : project;
}

function resolvePlaybackNodeWidths(mixer: MixerGraphV21): ReadonlyMap<string, number> {
	const sources = new Set<string>();
	for (const edge of mixer.edges) {
		if (edge.source.kind === 'mixer-node' && needsSourceWidth(edge)) sources.add(edge.source.id);
	}
	const widths = new Map<string, number>();
	for (const strips of [mixer.groups, mixer.sends, mixer.cues]) {
		for (const strip of strips) {
			const { id } = strip;
			if (sources.has(id)) widths.set(id, strip.channelCount);
		}
	}
	return widths;
}

function resolvePlaybackTrackWidths(project: TerminalWidthProject & { readonly masterChannels: number; readonly mixer: MixerGraphV21 }, trackId: string) {
	const { mixer, tracks, clips, sources, masterChannels } = project;
	if (!tracks || tracks.length < 2) return resolveTerminalChannelWidths({ tracks, clips, sources }, masterChannels).tracks;
	let secondTrackId: string | undefined;
	for (const edge of mixer.edges) {
		const { source } = edge;
		if (source.kind !== 'track' || source.id === trackId || source.id === secondTrackId || !needsSourceWidth(edge)) continue;
		// Keep the route scan short in dense sessions that use the full width index.
		if (secondTrackId !== undefined || tracks.length === 2) {
			return resolveTerminalChannelWidths({ tracks, clips, sources }, masterChannels).tracks;
		}
		secondTrackId = source.id;
	}
	const firstTrack = tracks.find(({ id }) => id === trackId);
	const secondTrack = secondTrackId === undefined ? undefined : tracks.find(({ id }) => id === secondTrackId);
	const mappedTracks = firstTrack ? [firstTrack] : [];
	if (secondTrack) mappedTracks.push(secondTrack);
	return resolveSoundscaperSelectedTrackWidths(project, mappedTracks);
}

/** Resolve track widths from just the media contributing to the selected tracks. */
export function resolveSoundscaperSelectedTrackWidths(
	project: TerminalWidthProject & { readonly masterChannels: number },
	tracks: NonNullable<TerminalWidthProject['tracks']>,
): ReadonlyMap<string, number> {
	const { clips, sources, masterChannels } = project;
	const clipIds = new Set(tracks[0]?.clipIds);
	for (let index = 1; index < tracks.length; index += 1) {
		for (const id of tracks[index]?.clipIds ?? []) clipIds.add(id);
	}
	if (clipIds.size === 0) return resolveTerminalChannelWidths({ tracks }, masterChannels).tracks;
	const mappedClips = clips?.filter(({ id }) => clipIds.has(id));
	const sourceIds = new Set(mappedClips?.map(({ sourceId }) => sourceId));
	const mappedSources = sources?.filter(({ id }) => sourceIds.has(id));
	return resolveTerminalChannelWidths({ tracks, clips: mappedClips, sources: mappedSources }, masterChannels).tracks;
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
