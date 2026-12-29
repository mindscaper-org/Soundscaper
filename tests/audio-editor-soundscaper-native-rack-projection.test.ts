/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('native bypass projection does not copy an unrelated rack', () => {
	const instanceId = 'unavailable-rack-control';
	const stablePluginId = 'org.example.effect';
	const binarySha256 = 'b'.repeat(64);
	const sha256 = 'c'.repeat(64);
	const hosted = { id: 'hosted', type: 'native-plugin', enabled: true, bypassed: false,
		params: { instanceId, latencyFrames: 128 }, context: { format: 'clap', stablePluginId, binarySha256 } };
	const ordinaryTracks = createFixtureArray(32, (index) => ({ id: `dry-track-${index}`, type: 'audio',
		effects: [createEffect('highpass', { id: `dry-rack-${index}` })],
	}));
	const project = createSoundscaperProject({ id: 'native-rack-copies', tracks: [
		{ id: 'affected', type: 'audio', effects: [createEffect('limiter', { id: 'other-insert' }), hosted] }, ...ordinaryTracks,
	], nativePluginStates: [{ instanceId, format: 'clap', stablePluginId, binarySha256, enabled: true, bypassed: false,
		continuity: 'live', latencySamples: 128, stateBody: { kind: 'native-plugin-state', bodyId: `native-plugin-state:${sha256}`, sha256, byteLength: 4 } }],
	});
	const originalMap = Array.prototype.map;
	let unrelatedCopies = 0;
	Array.prototype.map = new Proxy(originalMap, { apply(target, receiver: unknown, args) {
		const first = Array.isArray(receiver) ? receiver[0] as { id?: string } | undefined : undefined;
		if (first?.id?.startsWith('dry-rack-') && new Error().stack?.includes('at projectRack')) unrelatedCopies += 1;
		return Reflect.apply(target, receiver, args) as unknown;
	} });
	const playback = createSoundscaperPlaybackProjectService();
	try {
		for (const projectFor of [playback.projectForPlayback, playback.projectForAudioRenderedFallbackDelivery,
			playback.projectForVideoRenderedFallbackDelivery]) {
			const { project: projected } = projectFor(project);
			for (const track of project.tracks.slice(1)) assert.strictEqual(projected.tracks.find(value => value.id === track.id), track);
			const [affected] = projected.tracks;
			const [original] = project.tracks;
			assert.ok(affected?.type === 'audio' && original?.type === 'audio');
			assert.strictEqual(affected.effects[0], original.effects[0]);
			assert.equal(affected.effects[1]?.bypassed, true);
			assert.equal(original.effects[1]?.bypassed, false);
			assert.equal(projected.nativePluginStates[0]?.continuity, 'bypass');
		}
	} finally { Array.prototype.map = originalMap; }
	assert.equal(unrelatedCopies, 0);
});
