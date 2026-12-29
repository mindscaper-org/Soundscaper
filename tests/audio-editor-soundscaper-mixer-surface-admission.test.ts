/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createEffect } from '../src/common/editor/effects.js';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const NOW = '2026-09-29T12:00:00.000Z';

void test('ordinary edits skip rack effect indexes when no mixer route targets an effect', context => {
	const tracks = createFixtureArray(48, (index) => createAudioTrack({ id: `dry-track-${index}`,
		effects: [createEffect('limiter', { id: `rack-key-${index}` })],
	}));
	const before = createSoundscaperProject({ id: 'mixer-dry-racks', tracks, now: NOW });
	let rackInsertions = 0;
	const add = Set.prototype.add;
	const observed = context.mock.method(Set.prototype, 'add', function (this: Set<unknown>, value: unknown) {
		if (typeof value === 'string' && value.startsWith('rack-key-')
			&& new Error().stack?.includes('at reconcileGraphAfterInheritedCommand')) rackInsertions += 1;
		return add.call(this, value);
	});
	try {
		const renamed = applySoundscaperProjectCommand(before, { type: 'project/rename', title: 'Renamed' }, { now: NOW });
		assert.deepEqual(renamed.mixer, before.mixer);
		assert.deepEqual(renamed.tracks, before.tracks);
		assert.equal(rackInsertions, 0);
	} finally { observed.mock.restore(); }
	const key: MixerEdgeV21 = { id: 'detector', kind: 'sidechain', source: { kind: 'track', id: 'dry-track-0' },
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: 'dry-track-1' }, effectId: 'rack-key-1' },
		position: 'pre-fader', level: 1, enabled: true, channelMap: [] };
	const keyed = applySoundscaperProjectCommand(before, { type: 'mixer-graph/set', expected: { ...before.mixer },
		mixer: { ...before.mixer, edges: [...before.mixer.edges, key] } }, { now: NOW });
	const renamed = applySoundscaperProjectCommand(keyed, { type: 'project/rename', title: 'Keyed' }, { now: NOW });
	assert.deepEqual(renamed.mixer.edges.find(edge => edge.id === key.id), key);
	const removed = applySoundscaperProjectCommand(renamed, { type: 'effect/remove', scope: 'track', trackId: 'dry-track-1',
		effectId: 'rack-key-1' }, { now: NOW });
	assert.deepEqual(removed.mixer.edges, before.mixer.edges);
});

function project() {
	return createSoundscaperProject({
		id: 'mixer-surface-admission', title: 'Mixer surface admission', now: NOW,
		tracks: [{ type: 'audio', id: 'voice', name: 'Voice' }],
	});
}

function assertRejectedBusField(field: string, value: unknown): void {
	const original = project();
	const before = JSON.stringify(original);
	assert.throws(() => applySoundscaperProjectCommand(original, {
		type: 'mixer/bus-add', busType: 'group',
		bus: { id: 'dialogue', name: 'Dialogue', [field]: value },
	} as never), /mixer bus|mixer node|must be|unsupported|strip envelopes/iu);
	assert.equal(JSON.stringify(original), before);
}

for (const [name, field, value] of [
	['numeric text gain', 'gain', '0.5'],
	['null gain', 'gain', null],
	['numeric text pan', 'pan', '0.5'],
	['null pan', 'pan', null],
	['numeric name', 'name', 42],
	['null color', 'color', null],
	['text mute flag', 'mute', 'false'],
	['text solo flag', 'solo', 'false'],
	['text collapsed flag', 'collapsed', 'false'],
	['text effects-active flag', 'effectsActive', 'false'],
	['non-array effect rack', 'effects', { id: 'compressor' }],
	['legacy envelope', 'envelope', [{ time: 0, value: 1 }]],
	['unsupported channel count', 'channelCount', 1],
	['explicit undefined gain', 'gain', undefined],
] as const) {
	test(`mixer bus addition rejects ${name} without changing the project`, () => {
		assertRejectedBusField(field, value);
	});
}

test('mixer send update rejects numeric text instead of accepting a coerced level', () => {
	assertRejectedSendLevel('0.5');
});

test('mixer send update rejects boolean instead of accepting a coerced level', () => {
	assertRejectedSendLevel(false);
});

void test('reapplying a send level preserves the graph and project revision', () => {
	const route = { type: 'mixer/route-update', trackId: 'voice', changes: { sends: { reverb: 0.375 } } } as const;
	const original = applySoundscaperProjectCommand(project(), { type: 'batch', commands: [
		{ type: 'mixer/bus-add', busType: 'send', bus: { id: 'reverb', name: 'Reverb' } },
		route,
		{ type: 'mixer/bus-add', busType: 'group', bus: { id: 'programme', name: 'Programme' } },
	] }, { now: NOW });
	assert.strictEqual(applySoundscaperProjectCommand(original, route, { now: NOW }), original);
	const changed = applySoundscaperProjectCommand(original, { ...route, changes: { sends: { reverb: 0.5 } } }, { now: NOW });
	assert.equal(changed.revision, original.revision + 1);
	assert.equal(changed.mixer.edges.find(edge => edge.kind === 'send')?.level, 0.5);
});

function assertRejectedSendLevel(level: unknown): void {
	const original = applySoundscaperProjectCommand(project(), {
		type: 'mixer/bus-add', busType: 'send', bus: { id: 'reverb', name: 'Reverb' },
	} as never);
	const before = JSON.stringify(original);
	assert.throws(() => applySoundscaperProjectCommand(original, {
		type: 'mixer/route-update', trackId: 'voice',
		changes: { sends: { reverb: level } },
	} as never), /send level|canonical number|must be/iu);
	assert.equal(JSON.stringify(original), before);
}
