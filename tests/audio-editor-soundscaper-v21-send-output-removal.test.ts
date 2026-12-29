/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const ALTERNATE = { id: 'alternate', name: 'Alternate mix', role: 'auxiliary', channelCount: 3 } as const;
const SEND_ROUTE: MixerEdgeV21 = {
	id: 'headphones-to-alternate', kind: 'assignment', source: { kind: 'mixer-node', id: 'headphones' },
	destination: { kind: 'output', id: ALTERNATE.id }, position: 'post-fader', level: 0.7, enabled: true,
	channelMap: [1, 0, -1],
};

void test('removing an unused mixer bus skips route repair and keeps the existing assignments', context => {
	const tracks = createFixtureArray(64, (index) => ({ id: `programme-${String(index)}`, type: 'audio' as const }));
	const project = createSoundscaperProject({ id: 'unused-mixer-buses', tracks });
	const addedSend = applySoundscaperProjectCommand(project, {
		type: 'mixer/bus-add', busType: 'send', bus: { id: 'unused-send', name: 'Unused send' },
	});
	const addedGroup = applySoundscaperProjectCommand(addedSend, {
		type: 'mixer/bus-add', busType: 'group', bus: { id: 'unused-group', name: 'Unused group' },
	});
	const observedTrackIds = new Set(tracks.map(({ id }) => id));
	const originalSet = Map.prototype.set;
	let inspected = 0;
	context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (typeof key === 'string' && observedTrackIds.has(key)) {
			const stack = new Error().stack?.split('\n') ?? [];
			const widthFrame = stack.findIndex(frame => frame.includes('at resolveTerminalChannelWidths'));
			if (widthFrame >= 0 && stack[widthFrame + 1]?.includes('at applySoundscaperMixerSurfaceCommand')) inspected += 1;
		}
		return Reflect.apply(originalSet, this, [key, value]) as Map<unknown, unknown>;
	});
	const removedSend = applySoundscaperProjectCommand(addedGroup, {
		type: 'mixer/bus-remove', busType: 'send', busId: 'unused-send',
	});
	const removed = applySoundscaperProjectCommand(removedSend, {
		type: 'mixer/bus-remove', busType: 'group', busId: 'unused-group',
	});
	assert.deepEqual(removed.mixer, project.mixer);
	assert.deepEqual(removed.tracks, project.tracks);
	assert.equal(inspected, 0);
});

for (const remaining of ['none', 'disabled', 'enabled'] as const) {
	const routing = remaining === 'none' ? 'without another route' : `with the other route ${remaining}`;
	test(`removing a Send keeps the Alternate output ${routing}`, () => {
		const project = createSoundscaperProject({ id: 'send-output', tracks: [
			{ id: 'voice', name: 'Voice', clipIds: [] }, { id: 'guitar', name: 'Guitar', clipIds: [] },
		] });
		const withSend = applySoundscaperProjectCommand(project, { type: 'batch', commands: [
			{ type: 'mixer/bus-add', busType: 'send', bus: { id: 'headphones', name: 'Headphones' } },
			{ type: 'mixer/route-update', trackId: 'voice', changes: { sends: { headphones: 0.6 } } },
		] });
		const guitarRoute: MixerEdgeV21 = { ...SEND_ROUTE, id: 'guitar-to-alternate', source: { kind: 'track', id: 'guitar' },
			position: 'pre-fader', level: 0.4, enabled: remaining === 'enabled' };
		const retainedEdges = remaining === 'none' ? project.mixer.edges : [...project.mixer.edges, guitarRoute];
		const sendInputs = withSend.mixer.edges.filter(edge => edge.kind === 'send');
		const routed = applySoundscaperProjectCommand(withSend, { type: 'mixer-graph/set', expected: { ...withSend.mixer },
			mixer: { ...withSend.mixer, outputs: [...withSend.mixer.outputs, ALTERNATE],
				edges: [...retainedEdges, ...sendInputs, SEND_ROUTE] } });
		const before = structuredClone(routed);
		const removed = applySoundscaperProjectCommand(routed, { type: 'mixer/bus-remove', busType: 'send', busId: 'headphones' });

		assert.deepEqual(removed.mixer.sends, []);
		assert.deepEqual(removed.mixer.outputs, routed.mixer.outputs);
		assert.deepEqual(removed.mixer.edges.slice(0, retainedEdges.length), retainedEdges);
		const alternate = removed.mixer.edges.filter(edge => edge.enabled
			&& edge.destination.kind === 'output' && edge.destination.id === ALTERNATE.id);
		assert.equal(alternate.length, 1);
		if (remaining === 'enabled') {
			assert.deepEqual(alternate, [guitarRoute]);
			assert.equal(removed.mixer.edges.length, retainedEdges.length);
		} else {
			assert.deepEqual(alternate[0]?.source, { kind: 'master' });
			assert.deepEqual(alternate[0]?.channelMap, [-1, -1, -1]);
			assert.equal(removed.mixer.edges.length, retainedEdges.length + 1);
		}
		assert.deepEqual(routed, before);
	});
}

for (const remaining of ['missing', 'disabled', 'working', 'stranded'] as const) {
	test(`removing a Send keeps its input track audible when its other path is ${remaining}`, () => {
		const project = createSoundscaperProject({ id: 'send-input', tracks: [{ id: 'voice' }, { id: 'guitar' }] });
		const withSend = applySoundscaperProjectCommand(project, { type: 'batch', commands: [
			{ type: 'mixer/bus-add', busType: 'send', bus: { id: 'headphones', name: 'Headphones' } },
			{ type: 'mixer/bus-add', busType: 'group', bus: { id: 'monitor', name: 'Monitor' } },
			{ type: 'mixer/route-update', trackId: 'voice', changes: { sends: { headphones: 0.65 } } },
		] });
		const primary = withSend.mixer.edges.find(({ id }) => id === 'assignment:track:voice:master');
		assert.ok(primary);
		const disabled = { ...primary, level: 0.4, channelMap: [1, 0], enabled: false };
		const monitor: MixerEdgeV21 = { ...disabled, id: 'voice-monitor', enabled: true,
			destination: { kind: 'mixer-node', id: 'monitor' } };
		const routes = withSend.mixer.edges.filter(edge => edge.id !== primary.id
			&& (remaining === 'working' || edge.id !== 'assignment:mixer-node:monitor:master'));
		const alternate = remaining === 'missing' ? [] : remaining === 'disabled' ? [disabled] : [monitor];
		const routed = applySoundscaperProjectCommand(withSend, { type: 'mixer-graph/set', expected: { ...withSend.mixer },
			mixer: { ...withSend.mixer, edges: [...routes, ...alternate] } });
		const retained = routed.mixer.edges.filter(edge => (edge.source.kind !== 'mixer-node' || edge.source.id !== 'headphones')
			&& (edge.destination.kind !== 'mixer-node' || edge.destination.id !== 'headphones'));
		const removed = applySoundscaperProjectCommand(routed, { type: 'mixer/bus-remove', busType: 'send', busId: 'headphones' });

		assert.deepEqual(removed.mixer.outputs, routed.mixer.outputs);
		assert.deepEqual(removed.mixer.sends, []);
		if (remaining === 'working') assert.deepEqual(removed.mixer.edges, retained);
		else if (remaining === 'disabled') assert.deepEqual(removed.mixer.edges,
			retained.map(edge => edge.id === primary.id ? { ...edge, enabled: true } : edge));
		else assert.deepEqual(removed.mixer.edges, [...retained, primary]);
	});
}

test('removing a Send restores a lost output path through the track’s existing mixer group', () => {
	const project = createSoundscaperProject({ id: 'send-group-input', tracks: [{ id: 'voice' }, { id: 'guitar' }] });
	const grouped = applySoundscaperProjectCommand(project, { type: 'batch', commands: [
		{ type: 'mixer/bus-add', busType: 'group', bus: { id: 'stems', name: 'Stems' } },
		{ type: 'mixer/bus-add', busType: 'send', bus: { id: 'headphones', name: 'Headphones' } },
		{ type: 'mixer/route-update', trackId: 'voice', changes: { groupId: 'stems' } },
	] });
	const stemOutput = grouped.mixer.edges.find(({ id }) => id === 'assignment:mixer-node:stems:master');
	assert.ok(stemOutput);
	const headphoneSend: MixerEdgeV21 = { ...stemOutput, id: 'stems-headphones', kind: 'send', level: 0.65,
		destination: { kind: 'mixer-node', id: 'headphones' } };
	const routes = grouped.mixer.edges.filter(({ id }) => id !== stemOutput.id);
	const routed = applySoundscaperProjectCommand(grouped, { type: 'mixer-graph/set', expected: { ...grouped.mixer },
		mixer: { ...grouped.mixer, edges: [...routes, headphoneSend] } });
	const removed = applySoundscaperProjectCommand(routed, { type: 'mixer/bus-remove', busType: 'send', busId: 'headphones' });
	assert.deepEqual(removed.mixer.edges, [...routes.filter(({ id }) => id !== 'assignment:mixer-node:headphones:master'), stemOutput]);
});

test('removing a Send uses Main directly when Master is the input track’s sidechain', () => {
	const project = createSoundscaperProject({ id: 'send-sidechain-input', tracks: [
		{ id: 'voice', effects: [{ id: 'gate', type: 'gate', enabled: true, params: {} }] }, { id: 'guitar' },
	] });
	const withSend = applySoundscaperProjectCommand(project, { type: 'batch', commands: [
		{ type: 'mixer/bus-add', busType: 'send', bus: { id: 'headphones', name: 'Headphones' } },
		{ type: 'mixer/route-update', trackId: 'voice', changes: { sends: { headphones: 0.6 } } },
	] });
	const voice = { kind: 'track', id: 'voice' } as const;
	const sidechain: MixerEdgeV21 = { id: 'master-sidechain', kind: 'sidechain', source: { kind: 'master' },
		destination: { kind: 'effect-sidechain', strip: voice, effectId: 'gate' },
		position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1] };
	const retained = withSend.mixer.edges.filter(edge => edge.source.kind === 'master'
		|| edge.source.kind === 'track' && edge.source.id === 'guitar');
	const routed = applySoundscaperProjectCommand(withSend, { type: 'mixer-graph/set', expected: { ...withSend.mixer },
		mixer: { ...withSend.mixer, outputs: [...withSend.mixer.outputs, ALTERNATE],
			edges: [...retained, ...withSend.mixer.edges.filter(edge => edge.kind === 'send'), SEND_ROUTE, sidechain] } });
	const removed = applySoundscaperProjectCommand(routed, { type: 'mixer/bus-remove', busType: 'send', busId: 'headphones' });
	assert.deepEqual(removed.mixer.edges, [...retained, sidechain,
		{ id: 'assignment:track:voice:output:main', kind: 'assignment', source: voice, destination: { kind: 'output', id: 'main' },
			position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1] },
		{ id: 'assignment:master:output:alternate:silent', kind: 'assignment', source: { kind: 'master' },
			destination: { kind: 'output', id: ALTERNATE.id }, position: 'post-fader', level: 1, enabled: true, channelMap: [-1, -1, -1] },
	]);
});

void test('removing a Send reconnects directly assigned tracks without walking upstream from each one', context => {
	const tracks = createFixtureArray(128, (index) => ({ id: `send-direct-${String(index)}` }));
	const project = createSoundscaperProject({ id: 'large-direct-send', tracks });
	const withSend = applySoundscaperProjectCommand(project, {
		type: 'mixer/bus-add', busType: 'send', bus: { id: 'headphones', name: 'Headphones' },
	});
	const inputs = project.mixer.edges.filter(edge => edge.source.kind === 'track');
	const sends = inputs.map((edge): MixerEdgeV21 => ({ ...edge, id: `headphones-${edge.id}`, kind: 'send',
		destination: { kind: 'mixer-node', id: 'headphones' }, level: 0.8 }));
	const routed = applySoundscaperProjectCommand(withSend, { type: 'mixer-graph/set', expected: { ...withSend.mixer },
		mixer: { ...withSend.mixer, edges: [...withSend.mixer.edges.filter(edge => edge.source.kind !== 'track'), ...sends] } });
	const add = Set.prototype.add;
	let indirectTrackVisits = 0;
	const observed = context.mock.method(Set.prototype, 'add', function (this: Set<unknown>, value: unknown) {
		if (typeof value === 'string' && value.startsWith('track:send-direct-')) {
			const stack = new Error().stack?.split('\n') ?? [];
			const frame = stack.findIndex(line => line.includes('at visitRoutes'));
			if (frame >= 0 && stack[frame + 1]?.includes('at restoreRemovedMixerRoutes')) indirectTrackVisits += 1;
		}
		return add.call(this, value);
	});
	try {
		const removed = applySoundscaperProjectCommand(routed, { type: 'mixer/bus-remove', busType: 'send', busId: 'headphones' });
		assert.deepEqual(removed.mixer.edges.filter(edge => edge.source.kind === 'track'), inputs);
		assert.deepEqual(removed.mixer.outputs, project.mixer.outputs);
		assert.deepEqual(removed.mixer.sends, []);
	} finally { observed.mock.restore(); }
	assert.equal(indirectTrackVisits, 0);
});
