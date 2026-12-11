/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { resolveTerminalChannelWidths } from '../src/common/editor/terminal-channel-widths.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { reconcileAutoDuckControlRoutes } from '../src/soundscaper/editor-auto-duck-routes.ts';

test('Auto Duck reconciliation keeps destination-scoped detector preferences for reused effect IDs', () => {
	const original = createSoundscaperProject({ tracks: ['track-a', 'track-b', 'detector-a', 'detector-b', 'advanced'].map(id => {
		const controlTrackId = id === 'track-a' ? 'detector-a' : id === 'track-b' ? 'detector-b' : null;
		const effects = controlTrackId ? [createEffect('audacity-auto-duck', { id: 'same-effect-id', context: { controlTrackId } })] : [];
		return { id, type: 'audio', effects };
	}) });
	const edges: MixerEdgeV21[] = [['track-a', 'advanced'], ['track-b', 'detector-b']].map(([id, detector]) => ({
		id: `route-${id}`, kind: 'sidechain', source: { kind: 'track', id: detector! },
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: id! }, effectId: 'same-effect-id' },
		position: 'pre-fader', level: 0.25, enabled: true, channelMap: [],
	}));
	let project = createSoundscaperProject({ ...original, mixer: { ...original.mixer, edges: [...original.mixer.edges, ...edges] } });
	const findRoutes = () => project.mixer.edges.filter(edge => edge.destination.kind === 'effect-sidechain');
	assert.equal(findRoutes().length, 2);
	const firstRack = findRoutes().find(edge => edge.destination.kind === 'effect-sidechain'
		&& edge.destination.strip.kind === 'track' && edge.destination.strip.id === 'track-a');
	assert.ok(firstRack);
	assert.deepEqual(findRoutes().find(edge => edge.id === firstRack.id)?.source, { kind: 'track', id: 'advanced' });
	project = applySoundscaperProjectCommand(project, { type: 'effect/update', scope: 'track', trackId: 'track-b',
		effectId: 'same-effect-id', changes: { params: { duckAmount: -12 } } });
	const preserved = findRoutes().find(edge => edge.id === firstRack.id);
	assert.deepEqual(preserved?.source, { kind: 'track', id: 'advanced' });
	assert.equal(preserved?.level, 0.25);
});

test('materializing detector routes inspects each existing mixer destination once', () => {
	const tracks = Array.from({ length: 64 }, (_, index) => {
		const id = `programme-${String(index)}`;
		return { id, type: 'audio', effects: [createEffect('audacity-auto-duck', { id: `${id}-duck`, context: { controlTrackId: 'guide' } })] };
	});
	const project = createSoundscaperProject({ tracks: [...tracks, { id: 'guide', type: 'audio' }] });
	let destinationReads = 0;
	const graph = { ...project.mixer, edges: project.mixer.edges.map(edge => new Proxy(edge, {
		get(target, property, receiver) {
			if (property === 'destination') destinationReads += 1;
			return Reflect.get(target, property, receiver);
		},
	})) };
	const result = reconcileAutoDuckControlRoutes(project, project, graph,
		resolveTerminalChannelWidths(project, project.masterChannels).tracks, new Set(project.tracks.map(({ id }) => id)));
	assert.ok(destinationReads <= graph.edges.length, `${String(destinationReads)} destination reads for ${String(graph.edges.length)} existing edges`);
	assert.equal(result.edges.length, graph.edges.length + tracks.length);
	assert.deepEqual(result.edges.slice(graph.edges.length).map(edge => edge.source), tracks.map(() => ({ kind: 'track', id: 'guide' })));
});
