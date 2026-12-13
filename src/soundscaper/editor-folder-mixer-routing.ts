/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	defaultMixerChannelMapV21, mixerChannelMapCarriesSignalV21, mixerEndpointKeyV21, MIXER_GRAPH_V21_MAX_ITEMS, normalizeMixerGraphV21,
	type MixerEdgeV21, type MixerGraphV21,
} from '../common/editor/mixer-graph-v21.ts';

type Source = MixerEdgeV21['source'];
type Destination = Extract<MixerEdgeV21['destination'], { kind: 'master' | 'output' }>;
const MASTER = { kind: 'master' } as const;

export function restoreMissingTrackAssignments(edges: MixerEdgeV21[], trackIds: ReadonlySet<string>,
	trackWidths: ReadonlyMap<string, number>, masterChannels: number): void {
	if (trackIds.size === 0) return;
	const unassigned = new Set(trackIds);
	for (const { source, enabled, kind } of edges) {
		if (source.kind === 'track' && enabled && kind !== 'sidechain') unassigned.delete(source.id);
		if (unassigned.size === 0) return;
	}
	const indexes = indexRoutes(edges);
	for (const id of unassigned) {
		addAssignment(edges, indexes, { kind: 'track', id }, MASTER, trackWidths.get(id) ?? masterChannels, masterChannels);
	}
}

/** Preserve outputs after their last direct route is removed. */
export function restoreUnfedMixerOutputs(graph: MixerGraphV21, affectedOutputs: ReadonlySet<string>,
	masterChannels: number): MixerGraphV21 {
	const unfed = new Set(affectedOutputs);
	for (const edge of graph.edges) {
		if (edge.enabled && edge.destination.kind === 'output') unfed.delete(edge.destination.id);
		if (!unfed.size) return graph;
	}
	const edges = [...graph.edges];
	const indexes = indexRoutes(edges);
	for (const output of graph.outputs) {
		if (unfed.has(output.id)) {
			addAssignment(edges, indexes, MASTER, { kind: 'output', id: output.id }, masterChannels, output.channelCount, 'silent');
		}
	}
	return normalizeMixerGraphV21({ ...graph, edges });
}

/** Restore programme paths cut by removing a group, keeping usable paths intact. */
export function restoreRemovedMixerGroupRoutes(previous: MixerGraphV21, graph: MixerGraphV21,
	trackWidths: ReadonlyMap<string, number>, masterChannels: number): MixerGraphV21 {
	if (previous.groups.length === graph.groups.length && previous.groups.every(({ id }, index) => id === graph.groups[index]?.id)) return graph;
	const retained = new Set(graph.groups.map(({ id }) => id));
	const retired = new Set(previous.groups.map(({ id }) => id).filter(id => !retained.has(id)));
	if (retired.size === 0) return graph;
	return restoreRemovedMixerRoutes(previous, graph, trackWidths, masterChannels, retired, 'group');
}

/** Restore programme access for tracks that lost their last route when a Send was removed. */
export function restoreRemovedMixerSendRoutes(previous: MixerGraphV21, graph: MixerGraphV21,
	trackWidths: ReadonlyMap<string, number>, masterChannels: number, sendId: string): MixerGraphV21 {
	return restoreRemovedMixerRoutes(previous, graph, trackWidths, masterChannels, new Set([sendId]), 'send');
}

function restoreRemovedMixerRoutes(previous: MixerGraphV21, graph: MixerGraphV21,
	trackWidths: ReadonlyMap<string, number>, masterChannels: number, retired: ReadonlySet<string>,
	kind: 'group' | 'send'): MixerGraphV21 {
	const widths = new Map<string, number>([['master', masterChannels]]);
	for (const [id, width] of trackWidths) widths.set(`track:${id}`, width);
	for (const { id, channelCount } of [...graph.groups, ...graph.sends, ...graph.cues]) widths.set(`mixer-node:${id}`, channelCount);
	const cutSources = new Map<string, Source>();
	const cutOutputIds = new Set<string>();
	const formerInputs = new Map<string, string[]>();
	const priorAssignments = new Map<string, string[]>();
	let silentFormerReturns: ReadonlySet<string> | null | undefined;
	for (const edge of previous.edges) {
		if (!edge.enabled || edge.kind === 'sidechain' || edge.destination.kind === 'effect-sidechain') continue;
		const source = mixerEndpointKeyV21(edge.source);
		const destination = mixerEndpointKeyV21(edge.destination);
		const cutOutput = edge.destination.kind === 'output' && edge.source.kind === 'mixer-node' && retired.has(edge.source.id)
			? edge.destination.id : null;
		if (cutOutput !== null) cutOutputIds.add(cutOutput);
		if (!mixerChannelMapCarriesSignalV21(edge.channelMap)) continue;
		if (kind === 'group' && edge.kind === 'assignment') {
			addConnection(priorAssignments, destination, source);
		}
		if (edge.destination.kind === 'mixer-node' && retired.has(edge.destination.id)) {
			// A retired bus without a signal-bearing input cannot promote a silent return.
			if (silentFormerReturns === undefined) silentFormerReturns = mixerNodesSilencedByChannelMaps(previous) ?? null;
			if (silentFormerReturns?.has(destination)) continue;
			addConnection(formerInputs, destination, source);
			if (widths.has(source)) cutSources.set(source, edge.source);
		} else if (cutOutput !== null) {
			addConnection(formerInputs, destination, source);
		}
	}
	if (!cutSources.size && !cutOutputIds.size) return graph;

	const predecessors = new Map<string, string[]>();
	const assignments = new Map<string, string[]>();
	const successors = new Map<string, string[]>();
	const silentOutputKeys = new Set<string>();
	for (const edge of graph.edges) {
		if (!edge.enabled) continue;
		const source = mixerEndpointKeyV21(edge.source);
		const destination = mixerEndpointKeyV21(edge.destination.kind === 'effect-sidechain' ? edge.destination.strip : edge.destination);
		addConnection(successors, source, destination);
		// Keep structural routes for cycle checks. Signal paths exclude fully silent maps.
		if (!mixerChannelMapCarriesSignalV21(edge.channelMap)) {
			if (edge.destination.kind === 'output') silentOutputKeys.add(destination);
			continue;
		}
		if (edge.kind !== 'sidechain') addConnection(predecessors, destination, source);
		if (kind === 'group' && edge.kind === 'assignment') addConnection(assignments, destination, source);
	}
	const outputKeys = graph.outputs.map(output => `output:${output.id}`);
	const reachesOutput = visitRoutes(outputKeys, predecessors);
	const programmeOutputs = kind === 'group' ? outputKeys : [];
	const priorProgramme = visitRoutes(programmeOutputs, priorAssignments);
	const programme = visitRoutes(programmeOutputs, assignments);
	// A send and the dry assignment each contribute independently.
	const preservesPath = (key: string): boolean => reachesOutput.has(key) && (!priorProgramme.has(key) || programme.has(key));
	const affectedOutputs = graph.outputs.filter(({ id }) => cutOutputIds.has(id));
	if ([...cutSources.keys()].every(preservesPath)) {
		if (!affectedOutputs.length) return graph;
		if (kind === 'send') return restoreUnfedMixerOutputs(graph, cutOutputIds, masterChannels);
	}
	const edges = [...graph.edges];
	const indexes = indexRoutes(edges);
	const rememberAssignment = (target: string, source: string): void => {
		addConnection(predecessors, target, source);
		visitRoutes([source], predecessors, reachesOutput);
		if (kind === 'group') {
			addConnection(assignments, target, source);
			if (programme.has(target)) visitRoutes([source], assignments, programme);
		}
	};
	const sourceOrder = downstreamFirst(cutSources.keys(), predecessors).filter(key => cutSources.has(key));
	for (const output of kind === 'group' ? affectedOutputs : []) {
		const destination = { kind: 'output', id: output.id } as const;
		const key = mixerEndpointKeyV21(destination);
		const formerSources = visitRoutes([key], formerInputs);
		const currentSources = visitRoutes([key], predecessors);
		const formerProgramme = visitRoutes([key], priorAssignments);
		const currentProgramme = visitRoutes([key], assignments);
		for (const sourceKey of sourceOrder) {
			const source = cutSources.get(sourceKey);
			if (!source || !formerSources.has(sourceKey)) continue;
			if (currentSources.has(sourceKey) && (!formerProgramme.has(sourceKey) || currentProgramme.has(sourceKey))) continue;
			addAssignment(edges, indexes, source, destination, widths.get(sourceKey)!, output.channelCount, 'audible');
			rememberAssignment(key, sourceKey);
			visitRoutes([sourceKey], predecessors, currentSources);
			visitRoutes([sourceKey], assignments, currentProgramme);
		}
		// Keep the declared terminal when Delete Contents removed every feeder.
		if (!predecessors.has(key) && !silentOutputKeys.has(key)) {
			addAssignment(edges, indexes, MASTER, destination, masterChannels, output.channelCount, 'silent');
		}
	}
	const masterDescendants = visitRoutes(['master'], successors);
	const main = graph.outputs.find(output => output.role === 'main')!;
	for (const key of sourceOrder) {
		const source = cutSources.get(key);
		if (!source || preservesPath(key)) continue;
		if (kind === 'send' && source.kind !== 'track' && ![...visitRoutes([key], predecessors)].some(input => (
			input.startsWith('track:') && !reachesOutput.has(input)
		))) continue;
		// A custom graph may put this source downstream of Master. In that case
		// a fallback to Master would make a cycle, so feed the main output directly.
		const masterReachesOutput = priorProgramme.has(key) ? programme.has('master') : reachesOutput.has('master');
		const viaMaster = masterReachesOutput && !masterDescendants.has(key);
		const destination: Destination = viaMaster ? MASTER : { kind: 'output', id: main.id };
		addAssignment(edges, indexes, source, destination, widths.get(key)!, viaMaster ? masterChannels : main.channelCount, 'audible');
		rememberAssignment(mixerEndpointKeyV21(destination), key);
	}
	const restored = normalizeMixerGraphV21({ ...graph, edges });
	return kind === 'send' && cutOutputIds.size ? restoreUnfedMixerOutputs(restored, cutOutputIds, masterChannels) : restored;
}

/** Find buses connected to an output exclusively through explicitly silent paths. */
function mixerNodesSilencedByChannelMaps(graph: MixerGraphV21): ReadonlySet<string> | undefined {
	if (!graph.edges.some(edge => edge.enabled && edge.kind !== 'sidechain' && !mixerChannelMapCarriesSignalV21(edge.channelMap))) return undefined;
	const connections = new Map<string, string[]>();
	const signalPaths = new Map<string, string[]>();
	for (const edge of graph.edges) {
		if (!edge.enabled || edge.kind === 'sidechain' || edge.destination.kind === 'effect-sidechain') continue;
		const source = mixerEndpointKeyV21(edge.source);
		const destination = mixerEndpointKeyV21(edge.destination);
		addConnection(connections, destination, source);
		if (mixerChannelMapCarriesSignalV21(edge.channelMap)) addConnection(signalPaths, destination, source);
	}
	const outputs = graph.outputs.map(output => `output:${output.id}`);
	const carriesSignal = visitRoutes(outputs, signalPaths);
	return new Set([...visitRoutes(outputs, connections)].filter(key => key.startsWith('mixer-node:') && !carriesSignal.has(key)));
}

function indexRoutes(edges: readonly MixerEdgeV21[]): Map<string, number> {
	return new Map(edges.map(({ id }, index) => [id, index]));
}

function addAssignment(edges: MixerEdgeV21[], indexes: Map<string, number>, source: Source, destination: Destination,
	sourceChannels: number, destinationChannels: number, mode: 'assignment' | 'audible' | 'silent' = 'assignment'): void {
	const silent = mode === 'silent';
	const sourceKey = mixerEndpointKeyV21(source);
	const destinationKey = mixerEndpointKeyV21(destination);
	const prefix = `assignment:${sourceKey}:${destinationKey}${silent ? ':silent' : ''}`;
	let id = prefix.slice(0, 256);
	let suffix = 0;
	const defaultMap = defaultMixerChannelMapV21(sourceChannels, destinationChannels);
	while (indexes.has(id)) {
		const index = indexes.get(id)!;
		const edge = edges[index]!;
		if (!silent && edge.kind === 'assignment' && edge.destination.kind !== 'effect-sidechain'
			&& (mode !== 'audible' || mixerChannelMapCarriesSignalV21(edge.channelMap))
			&& mixerEndpointKeyV21(edge.source) === sourceKey && mixerEndpointKeyV21(edge.destination) === destinationKey) {
			const channelMap = edge.channelMap.some(channel => channel >= sourceChannels) ? defaultMap : edge.channelMap;
			edges[index] = { ...edge, enabled: true, channelMap };
			return;
		}
		const ending = `:${++suffix}`;
		id = `${prefix.slice(0, 256 - ending.length)}${ending}`;
	}
	if (edges.length >= MIXER_GRAPH_V21_MAX_ITEMS) throw new RangeError('Mixer assignments exceed the graph edge limit.');
	indexes.set(id, edges.length);
	edges.push({ id, kind: 'assignment', source, destination, position: 'post-fader', level: 1, enabled: true,
		channelMap: silent ? defaultMap.map(() => -1) : defaultMap });
}

/** Restore downstream nodes first so an upstream node can reuse its surviving path. */
function downstreamFirst(sources: Iterable<string>, predecessors: ReadonlyMap<string, readonly string[]>): readonly string[] {
	const remaining = new Map<string, number>(Array.from(sources, key => [key, 0] as const));
	for (const [destination, inputs] of predecessors) {
		if (!remaining.has(destination)) remaining.set(destination, 0);
		for (const input of inputs) remaining.set(input, (remaining.get(input) ?? 0) + 1);
	}
	const order = [...remaining].filter(([, count]) => count === 0).map(([key]) => key);
	for (let index = 0; index < order.length; index += 1) {
		for (const input of predecessors.get(order[index]!) ?? []) {
			const count = remaining.get(input)! - 1;
			remaining.set(input, count);
			if (count === 0) order.push(input);
		}
	}
	return order;
}

function addConnection(paths: Map<string, string[]>, from: string, to: string): void {
	const connections = paths.get(from);
	if (connections) connections.push(to);
	else paths.set(from, [to]);
}

function visitRoutes(start: readonly string[], paths: ReadonlyMap<string, readonly string[]>, seen = new Set<string>()): Set<string> {
	const pending = [...start];
	while (pending.length) {
		const key = pending.pop()!;
		if (seen.has(key)) continue;
		seen.add(key);
		pending.push(...(paths.get(key) ?? []));
	}
	return seen;
}
