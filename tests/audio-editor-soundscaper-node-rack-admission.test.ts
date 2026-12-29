/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import type { MixerEdgeV21, MixerStripV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('reopened Play checks mixer-node detector racks directly on the mixer graph', context => {
	const base = createSoundscaperProject({ id: 'mixer-node-rack-admission',
		tracks: [createAudioTrack({ id: 'voice' }), createAudioTrack({ id: 'detector' })],
	});
	const groups: MixerStripV21[] = createFixtureArray(48, (index) => ({
		id: `mix-group-${index}`, name: `Group ${index}`, color: '#ffffff', gain: 1, pan: 0,
		mute: false, solo: false, collapsed: false, effectsActive: true, channelCount: 2,
		effects: index === 0 ? [createEffect('gate', { id: 'group-gate' })] : [],
	}));
	const programmeGroup = groups[0]!;
	const outputs: MixerEdgeV21[] = groups.map(({ id }) => ({ id: `${id}-out`, kind: 'assignment',
		source: { kind: 'mixer-node', id }, destination: { kind: 'master' }, position: 'post-fader',
		level: 1, enabled: true, channelMap: [0, 1],
	}));
	const detector: MixerEdgeV21 = { id: 'group-detector', kind: 'sidechain', source: { kind: 'track', id: 'detector' },
		destination: { kind: 'effect-sidechain', strip: { kind: 'mixer-node', id: programmeGroup.id }, effectId: 'group-gate' },
		position: 'pre-fader', level: 0.75, enabled: true, channelMap: [0],
	};
	const edges = [...base.mixer.edges.map(edge => edge.source.kind === 'track' && edge.source.id === 'voice'
		? { ...edge, destination: { kind: 'mixer-node' as const, id: programmeGroup.id } } : edge), ...outputs, detector];
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer, groups, edges } });
	const reopened = structuredClone(project);
	const before = structuredClone(reopened);
	const service = createSoundscaperPlaybackProjectService();
	let rackInsertions = 0;
	const set = Map.prototype.set;
	const measured = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (typeof key === 'string' && key.startsWith('mix-group-') && Array.isArray(value)) ++rackInsertions;
		return set.call(this, key, value);
	});
	try {
		const playback = service.projectForPlayback(reopened);
		assert.deepEqual(playback.project.mixer.edges.find(({ id }) => id === detector.id), detector);
		assert.equal(playback.project.mixer.groups.length, 48);
	} finally { measured.mock.restore(); }
	assert.equal(rackInsertions, 0);
	const invalid = { ...reopened, mixer: { ...reopened.mixer, groups: [{ ...programmeGroup, effects: [] }, ...groups.slice(1)] } };
	assert.throws(() => service.projectForPlayback(invalid), /dangling sidechain effect/u);
	assert.deepEqual(reopened, before);
});
