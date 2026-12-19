/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	defaultMixerChannelMapV21, MIXER_GRAPH_V21_MAX_ITEMS, normalizeMixerGraphV21, type MixerEdgeV21, type MixerGraphV21,
} from '../common/editor/mixer-graph-v21.ts';
import type { DawprojectImportNodeRoute, DawprojectImportRoutingContext } from '../common/editor/dawproject-import-structure.ts';
import type { AudioEditorProjectV17 } from '../common/editor/project-v17.ts';
import { applySoundscaperMixerSurfaceCommand } from './editor-project-mixer-surface.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

/** Promote validated flat interchange buses and routes through the owning graph adapter. */
export function importSoundscaperAudacityMixer(decoded: AudioEditorProjectV17, project: SoundscaperProject, context?: DawprojectImportRoutingContext,
	postRackOutputLevels?: ReadonlyMap<string, number>): MixerGraphV21 {
	if (context?.mixerGraph) return normalizeMixerGraphV21(context.mixerGraph);
	const channelCounts = new Map<string, number>();
	for (const { id, channelCount } of context?.stripChannelCounts ?? []) {
		if (!channelCounts.has(id)) channelCounts.set(id, channelCount);
	}
	let mixer = project.mixer;
	for (const [kind, buses] of [['group', decoded.mixer.groups], ['send', decoded.mixer.sends]] as const) {
		for (const bus of buses) {
			const changes: Record<string, unknown> = {};
			for (const field of ['name', 'color', 'gain', 'pan', 'mute', 'solo', 'collapsed', 'effectsActive']) {
				if (Object.hasOwn(bus, field)) changes[field] = bus[field as keyof typeof bus];
			}
			const existing = (kind === 'group' ? mixer.groups : mixer.sends).some(value => value.id === bus.id);
			mixer = applySoundscaperMixerSurfaceCommand({ ...project, mixer }, existing
				? { type: 'mixer/bus-update', busType: kind, busId: bus.id, changes }
				: { type: 'mixer/bus-add', busType: kind, bus: { id: bus.id, ...changes } });
			const collection = kind === 'group' ? 'groups' : 'sends';
			const effects = (bus as typeof bus & { readonly effects?: readonly Readonly<Record<string, unknown>>[] }).effects ?? [];
			const channelCount = channelCounts.get(bus.id);
			if (channelCount === undefined && !effects.length
				&& !mixer[collection].some(strip => strip.id === bus.id && strip.effects.length > 0)) continue;
			const edges = channelCount === undefined ? mixer.edges : mixer.edges.map(edge =>
				edge.source.kind === 'mixer-node' && edge.source.id === bus.id && edge.destination.kind === 'master'
					? { ...edge, channelMap: defaultMixerChannelMapV21(channelCount, project.masterChannels) } : edge);
			mixer = normalizeMixerGraphV21({
				...mixer,
				[collection]: mixer[collection].map(strip => strip.id === bus.id ? {
					...strip, effects, channelCount: channelCount === undefined ? strip.channelCount : channelCount,
				} : strip),
				edges,
			});
		}
	}
	const folderIds = new Set(project.trackFolders.map(folder => folder.id));
	let parentByTrack: ReadonlyMap<string, string | null> | undefined;
	for (const [trackId, route] of Object.entries(decoded.mixer.routes)) {
		// The legacy graph collapses folder buses to the top level. The native
		// graph already owns the complete immediate-parent assignment chain.
		let groupId = route.groupId;
		if (groupId !== null && folderIds.has(groupId)) {
			parentByTrack ??= new Map(project.sequences.flatMap(sequence => sequence.trackNodes
				.filter(node => node.kind === 'track').map(node => [node.id, node.parentFolderId] as const)));
			groupId = parentByTrack.get(trackId) ?? groupId;
		}
		mixer = applySoundscaperMixerSurfaceCommand({ ...project, mixer }, {
			type: 'mixer/route-update', trackId, changes: { groupId, sends: route.sends },
		});
	}
	// Legacy Audacity carrier envelopes encode the extra static post-rack gain.
	if (postRackOutputLevels?.size) mixer = normalizeMixerGraphV21({ ...mixer, edges: mixer.edges.map(edge => {
		const level = edge.source.kind === 'mixer-node' && edge.kind === 'assignment' && edge.destination.kind === 'master'
			? postRackOutputLevels.get(edge.source.id) : undefined;
		return level === undefined ? edge : { ...edge, level };
	}) });
	if (context?.nodeRoutes?.length) mixer = applyImportedBusRoutes(mixer, context.nodeRoutes, project.masterChannels);
	return context?.sendTaps.length ? applyImportedTrackSendTaps(mixer, context.sendTaps) : mixer;
}

function applyImportedBusRoutes(mixer: MixerGraphV21, routes: readonly DawprojectImportNodeRoute[],
	masterChannels: number): MixerGraphV21 {
	const groups = new Map(mixer.groups.map(strip => [strip.id, strip] as const));
	const sends = new Map(mixer.sends.map(strip => [strip.id, strip] as const));
	const assignments = new Map<string, number[]>();
	const edges = [...mixer.edges];
	for (const [index, edge] of edges.entries()) {
		if (edge.kind !== 'assignment' || edge.source.kind !== 'mixer-node') continue;
		const existing = assignments.get(edge.source.id);
		if (existing) existing.push(index);
		else assignments.set(edge.source.id, [index]);
	}
	const routed = new Set<string>();
	for (const route of routes) {
		const source = groups.get(route.busId) ?? sends.get(route.busId);
		if (!source) continue;
		// Admit an earlier assignment before a repeated source can overwrite it.
		if (routed.has(source.id)) normalizeMixerGraphV21({ ...mixer, edges });
		routed.add(source.id);
		if (edges.length + route.sends.length > MIXER_GRAPH_V21_MAX_ITEMS) {
			throw new RangeError(`mixerGraphV21.edges requires 0 through ${String(MIXER_GRAPH_V21_MAX_ITEMS)} entries.`);
		}
		const destination = route.groupId === null ? { kind: 'master' as const }
			: { kind: 'mixer-node' as const, id: route.groupId };
		const width = route.groupId === null ? masterChannels : groups.get(route.groupId)?.channelCount ?? masterChannels;
		for (const index of assignments.get(source.id) ?? []) {
			edges[index] = { ...edges[index]!, destination, channelMap: defaultMixerChannelMapV21(source.channelCount, width) };
		}
		for (const [index, send] of route.sends.entries()) {
			edges.push({
				id: `imported-bus-send:${source.id}:${String(index)}`, kind: 'send',
				source: { kind: 'mixer-node', id: source.id },
				destination: { kind: 'mixer-node', id: send.sendId },
				position: send.position, level: send.level, enabled: true,
				channelMap: defaultMixerChannelMapV21(source.channelCount, sends.get(send.sendId)?.channelCount ?? masterChannels),
			});
		}
	}
	return routed.size ? normalizeMixerGraphV21({ ...mixer, edges }) : mixer;
}

type TrackSendTap = DawprojectImportRoutingContext['sendTaps'][number];
type IndexedTrackSendTap = TrackSendTap & Readonly<{ index: number }>;

function applyImportedTrackSendTaps(mixer: MixerGraphV21, taps: readonly TrackSendTap[]): MixerGraphV21 {
	const byTrack = new Map<string, Map<string, IndexedTrackSendTap[]>>();
	for (const [index, tap] of taps.entries()) {
		const byDestination = byTrack.get(tap.trackId) ?? new Map<string, IndexedTrackSendTap[]>();
		const matching = byDestination.get(tap.sendId) ?? [];
		matching.push({ ...tap, index });
		byDestination.set(tap.sendId, matching);
		byTrack.set(tap.trackId, byDestination);
	}
	const authored: (MixerEdgeV21 | undefined)[] = [];
	const retained = mixer.edges.flatMap(edge => {
		if (edge.kind !== 'send' || edge.source.kind !== 'track' || edge.destination.kind !== 'mixer-node') return [edge];
		const matching = byTrack.get(edge.source.id)?.get(edge.destination.id);
		if (!matching?.length) return [edge];
		let replaced = false;
		for (const { index, level, position } of matching) {
			if (level === undefined) continue;
			// Automation addresses the original tap ordinal, including positional taps.
			authored[index] = { ...edge, id: `imported-track-send:${String(index)}`, level, position };
			replaced = true;
		}
		return replaced ? [] : [{ ...edge, position: matching[0]!.position }];
	});
	return normalizeMixerGraphV21({ ...mixer, edges: [...retained, ...authored.filter(edge => edge !== undefined)] });
}
