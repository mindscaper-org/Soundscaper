/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { DawprojectImportNodeRoute } from '../src/common/editor/dawproject-import-structure.ts';
import { MIXER_GRAPH_V21_MAX_ITEMS, type MixerEdgeV21, type MixerStripV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioEditorProjectV17 } from '../src/common/editor/project-v17.ts';
import { importSoundscaperAudacityMixer } from '../src/soundscaper/editor-audacity-import-mixer.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const busId = (index: number) => `dry-${String(index)}`;

function makeRouteFixture(count: number) {
	const base = createSoundscaperProject({ id: 'import-bus-routing' });
	const strip = (id: string, channelCount: number): MixerStripV21 => ({
		id, name: id, channelCount, color: '#456789', gain: 1, pan: 0, mute: false, solo: false,
		collapsed: false, effectsActive: true, effects: [],
	});
	const groups = createFixtureArray(count, (index) => strip(busId(index), index % 2 + 1));
	const wet = strip('wet', 2);
	const directions: MixerEdgeV21[] = [...groups, wet].map(({ id, channelCount }) => ({
		id: `${id}-master`, kind: 'assignment', source: { kind: 'mixer-node', id }, destination: { kind: 'master' },
		position: 'post-fader', level: 1, enabled: true, channelMap: channelCount === 1 ? [0, 0] : [0, 1],
	}));
	const project = createSoundscaperProject({
		...base, mixer: { ...base.mixer, groups, sends: [wet], edges: [...base.mixer.edges, ...directions] },
	});
	const decoded = createAudioEditorProjectV17({ id: 'legacy-bus-routing' });
	const routes: DawprojectImportNodeRoute[] = groups.map(({ id }, index) => ({
		busId: id, groupId: index === 0 ? null : busId(index - 1),
		sends: [{ sendId: wet.id, position: 'pre-fader', level: .25 }, { sendId: wet.id, position: 'post-fader', level: .5 }],
	}));
	return { project, decoded, routes };
}

test('imported bus routes admit unchanged edges once and retain every assignment and send in order', context => {
	const count = 24;
	const { project, decoded, routes } = makeRouteFixture(count);
	const original = structuredClone(project.mixer);
	const descriptor = Object.getOwnPropertyDescriptor;
	let untouchedChannelMaps = 0;
	const observed = context.mock.method(Object, 'getOwnPropertyDescriptor', (target: object, key: PropertyKey) => {
		if (key === 'channelMap' && (target as { id?: string }).id === 'wet-master') untouchedChannelMaps += 1;
		return descriptor(target, key);
	});
	let result;
	try { result = importSoundscaperAudacityMixer(decoded, project, { nodeRoutes: routes, sendTaps: [] }); }
	finally { observed.mock.restore(); }
	assert.deepEqual(project.mixer, original);
	assert.deepEqual(result.edges.filter(edge => edge.kind === 'assignment' && edge.source.kind === 'mixer-node')
		.map(({ id, destination, channelMap }) => [id, destination, channelMap]), [
		[`${busId(0)}-master`, { kind: 'master' }, [0, 0]],
		...createFixtureArray(count - 1, (index) => [
			`${busId(index + 1)}-master`, { kind: 'mixer-node', id: busId(index) }, index % 2 ? [0, 0] : [0],
		]),
		['wet-master', { kind: 'master' }, [0, 1]],
	]);
	assert.deepEqual(result.edges.filter(edge => edge.kind === 'send').map(({ id, source, destination, position, level, channelMap }) =>
		[id, source, destination, position, level, channelMap]), routes.flatMap(({ busId: id, sends }, index) =>
		sends.map(({ sendId, position, level }, ordinal) => [`imported-bus-send:${id}:${String(ordinal)}`,
			{ kind: 'mixer-node', id }, { kind: 'mixer-node', id: sendId }, position, level, index % 2 ? [0, 1] : [0, 0],
		])));
	assert.equal(untouchedChannelMaps, 2, 'one admitted edge has two own-field reads');
});

test('a later route for a bus cannot hide an invalid earlier assignment', () => {
	const { project, decoded, routes } = makeRouteFixture(2);
	const busRoutes = [{ ...routes[0]!, groupId: '', sends: [] }, ...routes];
	assert.throws(() => importSoundscaperAudacityMixer(decoded, project, { nodeRoutes: busRoutes, sendTaps: [] }), /non-empty/u);
});

void test('imported sends across distinct buses still share one graph edge limit', () => {
	const { project, decoded, routes } = makeRouteFixture(2);
	const count = Math.floor(MIXER_GRAPH_V21_MAX_ITEMS / routes.length);
	const nodeRoutes = routes.map(route => ({ ...route, sends: createFixtureArray(count, () => route.sends[0]!) }));
	assert.throws(() => importSoundscaperAudacityMixer(decoded, project, { nodeRoutes, sendTaps: [] }), /mixerGraphV21\.edges requires/u);
});
