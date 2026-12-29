/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { resolveTerminalChannelWidths } from '../src/common/editor/terminal-channel-widths.ts';
import { reconcileAutoDuckControlRoutes } from '../src/soundscaper/editor-auto-duck-routes.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('Auto Duck reconciliation skips controls that cannot own its detector route', () => {
	const id = 'strip-local-key';
	const duck = (controlTrackId: string) => createEffect('audacity-auto-duck', { id, context: { controlTrackId } });
	const unrelated = Array.from({ length: 16 }, (_, trackIndex) => ({ id: `unrelated-${String(trackIndex)}`, type: 'audio',
		effects: createFixtureArray(8, (effectIndex) => createEffect('delay', { id: effectIndex === 0 ? id : `delay-${String(effectIndex)}` })),
	}));
	const base = createSoundscaperProject({ id: 'auto-duck-prior-control', tracks: [{ id: 'voice', type: 'audio', effects: [duck('guide')] },
		{ id: 'guide', type: 'audio' }, { id: 'manual', type: 'audio' }, { id: 'alternate', type: 'audio' }, ...unrelated] });
	const route: MixerEdgeV21 = { id: 'advanced-detector', kind: 'sidechain', source: { kind: 'track', id: 'manual' },
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: 'voice' }, effectId: id },
		position: 'post-fader', level: 0.25, enabled: true, channelMap: [] };
	const previous = createSoundscaperProject({ ...base, mixer: { ...base.mixer, edges: [...base.mixer.edges, route] } });
	const widths = resolveTerminalChannelWidths(previous, previous.masterChannels).tracks;
	const tracks = new Set(previous.tracks.map(({ id: trackId }) => trackId));
	let unrelatedContextReads = 0;
	let unrelatedIdReads = 0;
	const observed = { ...previous, tracks: previous.tracks.map(track => track.type === 'audio' && track.id.startsWith('unrelated-')
		? { ...track, effects: track.effects.map(effect => new Proxy(effect, { get(target, property, receiver) {
			if (property === 'context') unrelatedContextReads += 1;
			if (property === 'id') unrelatedIdReads += 1;
			return Reflect.get(target, property, receiver);
		} })) } : track) };
	let assignmentIds = 0;
	const observedGraph = { ...previous.mixer, edges: previous.mixer.edges.map(edge => edge.kind === 'assignment'
		? new Proxy(edge, { get(target, property, receiver) {
			if (property === 'id') assignmentIds += 1;
			return Reflect.get(target, property, receiver);
		} }) : edge) };
	const unchanged = reconcileAutoDuckControlRoutes(observed, previous, observedGraph, widths, tracks);
	assert.equal(assignmentIds, 0, 'an unchanged detector must not index ordinary assignment IDs');
	assert.equal(unchanged, observedGraph);
	const current = createSoundscaperProject({ ...previous, tracks: previous.tracks.map(track => track.id === 'voice'
		? { ...track, effects: [duck('alternate')] } : track) });
	const rewired = reconcileAutoDuckControlRoutes(observed, current, previous.mixer, widths, tracks);
	assert.deepEqual(rewired.edges.find(edge => edge.id === route.id), { ...route, source: { kind: 'track', id: 'alternate' } });
	assert.equal(unrelatedContextReads, 0);
	assert.equal(unrelatedIdReads, 0);
});
