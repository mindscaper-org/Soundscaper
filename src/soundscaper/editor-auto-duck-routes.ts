/* SPDX-License-Identifier: AGPL-3.0-only */

import { defaultMixerChannelMapV21, mixerEndpointKeyV21, type MixerEdgeV21, type MixerGraphV21 } from '../common/editor/mixer-graph-v21.ts';
import type { StripRef } from '../common/editor/parameter-address.ts';
import type { SoundscaperProject } from './editor-project.ts';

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

/**
 * The rack's Control Track selector authors the production graph. Reconcile it
 * in the effect command transaction, including copy/paste, so its context and
 * explicit detector route share one Undo operation.
 */
export function reconcileAutoDuckControlRoutes(previous: SoundscaperProject,
	projectValue: Readonly<Record<string, unknown>>, graph: MixerGraphV21,
	widths: ReadonlyMap<string, number>, audioTrackIds: ReadonlySet<string>): MixerGraphV21 {
	const project = projectValue as unknown as SoundscaperProject;
	const effects = racks(project, graph, widths).flatMap(({ strip, width, effects }) => effects
		.filter(effect => effect.type === 'audacity-auto-duck').map(effect => ({ strip, width, effect, key: effectKey(strip, effect.id) })));
	if (!effects.length) return graph;
	const detectorsByStrip = new Map<string, Set<string>>();
	for (const { strip, effect } of effects) {
		const stripKey = mixerEndpointKeyV21(strip);
		const ids = detectorsByStrip.get(stripKey);
		if (ids) ids.add(effect.id);
		else detectorsByStrip.set(stripKey, new Set([effect.id]));
	}
	const previousControls = new Map<string, unknown>();
	for (const rack of racks(previous, previous.mixer)) {
		const ids = detectorsByStrip.get(mixerEndpointKeyV21(rack.strip));
		if (!ids) continue;
		for (const effect of rack.effects) {
			if (ids.has(effect.id)) previousControls.set(effectKey(rack.strip, effect.id), effect.context?.controlTrackId);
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
		const key = effectKey(destination.strip, destination.effectId);
		const assigned = assignedByEffect.get(key);
		if (assigned) assigned.push(edge);
		else assignedByEffect.set(key, [edge]);
	}
	for (const { strip, width, effect, key } of effects) {
		const control = effect.context?.controlTrackId;
		const assigned = assignedByEffect.get(key) ?? [];
		const previousControl = previousControls.get(key);
		if (control === null || control === undefined || control === '') {
			if (typeof previousControl === 'string' && previousControl && assigned.length) {
				// Track deletion clears the selector independently of surviving authored detectors.
				if (!audioTrackIds.has(previousControl)
					&& previous.tracks.some(track => track.type === 'audio' && track.id === previousControl)) continue;
				const edited = editableEdges();
				for (const edge of assigned) edited.delete(edge.id);
			}
			continue;
		}
		if (typeof control !== 'string' || !audioTrackIds.has(control)) continue;
		const changedControl = previousControls.has(key) && previousControl !== control;
		// An unchanged selector cannot rewrite advanced routing authored elsewhere.
		if (assigned.length > 0 && !changedControl) continue;
		if (assigned.length === 1 && assigned[0]!.source.kind === 'track' && assigned[0]!.source.id === control) continue;
		const existing = assigned[0];
		const sourceWidth = widths.get(control) ?? project.masterChannels;
		const retainedMap = existing && (existing.channelMap.length === 0 || existing.channelMap.length === width
			&& existing.channelMap.every(channel => channel >= -1 && channel < sourceWidth));
		const edges = editableEdges();
		let id = existing?.id ?? `sidechain:auto-duck:${effect.id}`;
		while (!existing && edges.has(id)) id += ':';
		const route: MixerEdgeV21 = { id, kind: 'sidechain', source: { kind: 'track', id: control },
			destination: { kind: 'effect-sidechain', strip, effectId: effect.id },
			position: existing?.position ?? 'pre-fader', level: existing?.level ?? 1, enabled: existing?.enabled ?? true,
			channelMap: retainedMap ? existing.channelMap : defaultMixerChannelMapV21(sourceWidth, width) };
		for (const edge of assigned) edges.delete(edge.id);
		edges.set(id, route);
	}
	return edits ? { ...graph, edges: [...edits.values()] } : graph;
}

function effectKey(strip: StripRef, effectId: string): string {
	return JSON.stringify([mixerEndpointKeyV21(strip), effectId]);
}

function racks(project: SoundscaperProject, graph: MixerGraphV21, widths?: ReadonlyMap<string, number>): readonly Rack[] {
	return [
		{ strip: { kind: 'master' }, width: project.masterChannels, effects: project.master.effects },
		...project.tracks.filter(track => track.type === 'audio').map(track => ({
			strip: { kind: 'track' as const, id: track.id }, width: widths?.get(track.id) ?? project.masterChannels,
			effects: track.effects ?? [],
		})),
		...[...graph.groups, ...graph.sends, ...graph.cues].map(bus => ({
			strip: { kind: 'mixer-node' as const, id: bus.id }, width: bus.channelCount,
			effects: bus.effects.filter((effect): effect is Readonly<Record<string, unknown>> & Effect =>
				typeof effect.id === 'string' && typeof effect.type === 'string'),
		})),
	];
}
