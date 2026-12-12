/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperNativePluginStateScapeExtension } from '../src/soundscaper/editor-native-plugin-state-scape.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('native archive planning reuses admitted snapshot structure to find state bodies', async () => {
	const now = '2026-12-01T10:00:00.000Z';
	const bytes = Uint8Array.of(0, 3, 5, 255);
	const sha256 = digestBytes(bytes);
	const bodyId = `native-plugin-state:${sha256}`;
	const source = createAudioSource({ id: 'snapshot-pcm', channelCount: 1, frameCount: 96, sampleRate: 48_000 });
	const clip = createAudioClip({ id: 'snapshot-audio', sourceId: source.id, durationFrames: 96 });
	let project = createSoundscaperProject({
		id: 'native-archive-inventory', now, sources: [source], clips: [clip],
		tracks: [createAudioTrack({ id: 'voice', clipIds: [clip.id] })],
		nativePluginStates: [{ instanceId: 'snapshot-plugin', format: 'clap', stablePluginId: 'test.snapshot',
			binarySha256: 'a'.repeat(64), enabled: true, bypassed: false, continuity: 'live', latencySamples: 0,
			stateBody: { kind: 'native-plugin-state', bodyId, sha256, byteLength: bytes.byteLength } }],
	});
	for (let index = 0; index < 8; index += 1) {
		project = applySoundscaperProjectCommand(project, {
			type: 'project/snapshot-create', id: `take-${String(index)}`, name: `Take ${String(index)}`, createdAt: now,
		});
	}
	project = applySoundscaperProjectCommand(project, { type: 'native-plugin-state/remove', instanceId: 'snapshot-plugin' });
	assert.equal(project.nativePluginStates.length, 0);
	let sourceWalks = 0;
	const observed = { ...project, sources: new Proxy(project.sources, {
		get(target, key, receiver) {
			if (key === 'entries') sourceWalks += 1;
			return Reflect.get(target, key, receiver);
		},
	}) };
	assert.equal(validateSoundscaperProject(observed), true);
	const validationWalks = sourceWalks;
	assert.ok(validationWalks > 0);
	sourceWalks = 0;
	const requested: string[] = [];
	const extension = createSoundscaperNativePluginStateScapeExtension();
	const store = {
		getMediaAssetMetadata: () => null,
		getNativePluginStateBodyMetadata: (id: string) => {
			requested.push(id);
			return id === bodyId ? { sha256, byteLength: bytes.byteLength } : null;
		},
	};
	const assets = await extension.planExportAssets({ project: observed, store });
	assert.deepEqual(requested, [bodyId]);
	assert.deepEqual(assets.map(({ sourceId, expectedSha256, size }) => [sourceId, expectedSha256, size]),
		[[bodyId, sha256, bytes.byteLength]]);
	assert.equal(sourceWalks, validationWalks);
});
