/* SPDX-License-Identifier: AGPL-3.0-only */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { defaultMixerChannelMapV21, mixerEndpointKeyV21, type MixerEdgeV21, type MixerGraphV21 } from '../common/editor/mixer-graph-v21.ts';
import type { StripRef } from '../common/editor/parameter-address.ts';
import type { SoundscaperProject } from './editor-project.ts';
import { isNonEmptyString } from '../common/foundation/scalar-admission.ts';

interface Effect {
	readonly id: string;
	readonly type: string;
	readonly context?: Readonly<Record<string, unknown>> | null;
}
interface Rack {
	readonly strip: StripRef;
	readonly width: number;
	readonly effects: readonly Effect[];
}

const DETECTOR_EDGE_PREFIX = 'sidechain:auto-duck:';
const MAXIMUM_MIXER_EDGE_ID_LENGTH = 256;
const encoder = new TextEncoder();

/** A rack effect with no remaining detector must stay playable after a routing edit. */
export function retireDisconnectedAutoDuckControls(previous: MixerGraphV21, mixer: MixerGraphV21,
	draft: Record<string, unknown>): MixerGraphV21 {
	const project = draft as SoundscaperProject;
	const disconnected = new Map<string, Set<string>>();
	for (const { destination } of previous.edges) {
		if (destination.kind !== 'effect-sidechain') continue;
		const key = mixerEndpointKeyV21(destination.strip);
		let effects = disconnected.get(key);
		if (!effects) disconnected.set(key, effects = new Set());
		effects.add(destination.effectId);
	}
	if (disconnected.size === 0) return mixer;
	for (const { destination } of mixer.edges) {
		if (destination.kind !== 'effect-sidechain') continue;
		const key = mixerEndpointKeyV21(destination.strip);
		const effects = disconnected.get(key);
		if (effects?.delete(destination.effectId) && effects.size === 0) disconnected.delete(key);
	}
	if (disconnected.size === 0) return mixer;
	const retire = <Owner extends { readonly effects: readonly Readonly<Record<string, unknown>>[] }>(owner: Owner, key: string): Owner => {
		const missing = disconnected.get(key);
		if (!missing) return owner;
		let effects: Owner['effects'][number][] | undefined;
		for (const [index, effect] of owner.effects.entries()) {
			if (effect.type !== 'audacity-auto-duck' || typeof effect.id !== 'string' || !missing.has(effect.id)) continue;
			const context = effect.context as Readonly<Record<string, unknown>> | null | undefined;
			(effects ??= [...owner.effects])[index] = { ...effect, enabled: false, context: { ...context, controlTrackId: null } };
		}
		return effects ? { ...owner, effects } : owner;
	};
	draft.tracks = project.tracks.map(track => track.type === 'audio' ? retire(track, `track:${track.id}`) : track);
	draft.master = retire(project.master, 'master');
	return { ...mixer,
		groups: mixer.groups.map(bus => retire(bus, `mixer-node:${bus.id}`)),
		sends: mixer.sends.map(bus => retire(bus, `mixer-node:${bus.id}`)),
		cues: mixer.cues.map(bus => retire(bus, `mixer-node:${bus.id}`)),
	};
}

/**
 * The rack's Control Track selector authors the production graph. Reconcile it
 * in the effect command transaction, including copy/paste, so its context and
 * explicit detector route share one Undo operation.
 */
export function reconcileAutoDuckControlRoutes(previous: SoundscaperProject,
	projectValue: Readonly<Record<string, unknown>>, graph: MixerGraphV21,
	widths: ReadonlyMap<string, number>, audioTrackIds: ReadonlySet<string>): MixerGraphV21 {
	const project = projectValue as SoundscaperProject;
	const detectorsByStrip = new Map<string, Map<string, string>>();
	const activeDetectors: { strip: StripRef; width: number; effect: Effect; key: string }[] = [];
	for (const { strip, width, effects } of racks(project, graph)) {
		let detectorStrip: { key: string; effects: Map<string, string> } | undefined;
		for (const effect of effects) {
			if (effect.type !== 'audacity-auto-duck') continue;
			if (!detectorStrip) {
				detectorStrip = { key: mixerEndpointKeyV21(strip), effects: new Map() };
				detectorsByStrip.set(detectorStrip.key, detectorStrip.effects);
			}
			const key = JSON.stringify([detectorStrip.key, effect.id]);
			detectorStrip.effects.set(effect.id, key);
			activeDetectors.push({ strip, width, effect, key });
		}
	}
	if (!activeDetectors.length) return graph;
	const previousControls = new Map<string, unknown>();
	for (const rack of racks(previous, previous.mixer)) {
		const keys = detectorsByStrip.get(mixerEndpointKeyV21(rack.strip));
		if (!keys) continue;
		for (const effect of rack.effects) {
			const key = keys.get(effect.id);
			if (key !== undefined) previousControls.set(key, effect.context?.controlTrackId);
		}
	}
	let edits: Map<string, MixerEdgeV21> | undefined;
	const editableEdges = () => {
		if (edits) return edits;
		edits = new Map();
		for (const edge of graph.edges) edits.set(edge.id, edge);
		return edits;
	};
	const assignedByEffect = new Map<string, MixerEdgeV21[]>();
	for (const edge of graph.edges) {
		const destination = edge.destination;
		if (destination.kind !== 'effect-sidechain') continue;
		const key = detectorsByStrip.get(mixerEndpointKeyV21(destination.strip))?.get(destination.effectId);
		if (key === undefined) continue;
		const assigned = assignedByEffect.get(key);
		if (assigned) assigned.push(edge);
		else assignedByEffect.set(key, [edge]);
	}
	let removedControls: Map<string, boolean> | undefined;
	for (const { strip, width: declaredWidth, effect, key } of activeDetectors) {
		const control = effect.context?.controlTrackId;
		const assigned = assignedByEffect.get(key) ?? [];
		const previousControl = previousControls.get(key);
		if (control === null || control === undefined || control === '') {
			if (isNonEmptyString(previousControl) && assigned.length) {
				// Track deletion clears the selector independently of surviving authored detectors.
				if (!audioTrackIds.has(previousControl)) {
					removedControls ??= new Map();
					const removed = removedControls.get(previousControl)
						?? previous.tracks.some(track => track.type === 'audio' && track.id === previousControl);
					removedControls.set(previousControl, removed);
					if (removed) continue;
				}
				const edited = editableEdges();
				for (const edge of assigned) edited.delete(edge.id);
			}
			continue;
		}
		if (typeof control !== 'string' || !audioTrackIds.has(control)) continue;
		const changedControl = previousControls.has(key) && previousControl !== control;
		// An unchanged selector cannot rewrite advanced routing authored elsewhere.
		if (assigned.length > 0 && !changedControl || assigned.length === 1 && assigned[0].source.kind === 'track' && assigned[0].source.id === control) continue;
		const existing = assigned[0];
		const width = strip.kind === 'track' ? widths.get(strip.id) ?? declaredWidth : declaredWidth;
		const sourceWidth = widths.get(control) ?? project.masterChannels;
		const retainedMap = existing && (existing.channelMap.length === 0 || existing.channelMap.length === width
			&& existing.channelMap.every(channel => channel >= -1 && channel < sourceWidth));
		const edges = editableEdges();
		const id = existing?.id ?? nextDetectorEdgeId(edges, effect.id, key);
		const route: MixerEdgeV21 = { id, kind: 'sidechain', source: { kind: 'track', id: control },
			destination: { kind: 'effect-sidechain', strip, effectId: effect.id },
			position: existing?.position ?? 'pre-fader', level: existing?.level ?? 1, enabled: existing?.enabled ?? true,
			channelMap: retainedMap ? existing.channelMap : defaultMixerChannelMapV21(sourceWidth, width) };
		for (const edge of assigned) edges.delete(edge.id);
		edges.set(id, route);
	}
	return edits ? { ...graph, edges: [...edits.values()] } : graph;
}

function nextDetectorEdgeId(edges: ReadonlyMap<string, MixerEdgeV21>, effectId: string, key: string) {
	let id = `${DETECTOR_EDGE_PREFIX}${effectId}`;
	while (id.length <= MAXIMUM_MIXER_EDGE_ID_LENGTH) {
		if (!edges.has(id)) return id;
		id += ':';
	}
	// The destination key distinguishes the same effect ID on separate strips.
	const compact = `${DETECTOR_EDGE_PREFIX}${bytesToHex(sha256(encoder.encode(key)))}`;
	id = compact;
	let suffix = 0;
	while (edges.has(id)) id = `${compact}:${++suffix}`;
	return id;
}

function* racks(project: SoundscaperProject, graph: MixerGraphV21): Iterable<Rack> {
	if (project.master.effects.length) {
		yield { strip: { kind: 'master' }, width: project.masterChannels, effects: project.master.effects };
	}
	for (const track of project.tracks) {
		if (track.type === 'audio' && track.effects?.length) {
			yield { strip: { kind: 'track', id: track.id }, width: project.masterChannels, effects: track.effects };
		}
	}
	for (const buses of [graph.groups, graph.sends, graph.cues]) {
		for (const bus of buses) {
			const effects = bus.effects.filter((effect): effect is Readonly<Record<string, unknown>> & Effect =>
				typeof effect.id === 'string' && typeof effect.type === 'string');
			if (effects.length) yield { strip: { kind: 'mixer-node', id: bus.id }, width: bus.channelCount, effects };
		}
	}
}
