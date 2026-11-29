/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash, randomUUID } from 'node:crypto';

import { createNativePluginEffect } from '../../../src/common/editor/native-plugin-effect.ts';
import { createProjectStore } from '../../../src/common/editor/storage.js';
import type { SoundscaperNativePluginFormat } from '../../../src/soundscaper/editor-native-plugin-state.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

const defaults = { format: 'clap', stablePluginId: 'org.soundscaper.fixture.saved-gain', binarySha256: 'a'.repeat(64) } as const;

export async function tracktionSavedPluginProject({ bypassed = false, bytes = Uint8Array.of(29, 0, 128, 255), identity = defaults, frames = 512 }: {
	readonly bypassed?: boolean;
	readonly bytes?: Uint8Array;
	readonly identity?: Readonly<{ format: SoundscaperNativePluginFormat; stablePluginId: string; binarySha256: string }>;
	readonly frames?: number;
} = {}) {
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const stateBody = { kind: 'native-plugin-state', bodyId: `native-plugin-state:${sha256}`, byteLength: bytes.length, sha256 } as const;
	const effect = createNativePluginEffect({ id: 'gain', bypassed, context: identity,
		params: { instanceId: 'saved-gain', latencyFrames: 128 } });
	const project = createSoundscaperProject({ id: 'saved-gain', sampleRate: 48_000,
		sources: [{ id: 'source', frameCount: frames, channelCount: 2 }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'], effects: [effect] }],
		clips: [{ id: 'clip', sourceId: 'source', durationFrames: frames, sourceDurationFrames: frames }],
		nativePluginStates: [{ ...identity, instanceId: 'saved-gain', stateBody, bypassed,
			enabled: true, continuity: bypassed ? 'bypass' : 'live', latencySamples: 128 }],
	});
	const store = Object.assign(createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: randomUUID() }), {
		getNativePluginStateBodyMetadata: () => stateBody,
		loadNativePluginStateBody: () => bytes,
	});
	try {
		const source = project.sources[0]!;
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([new Float32Array(frames).fill(.1), new Float32Array(frames).fill(-.125)]);
		await writer.commit();
		return { project, store, bytes, stateBody, identity };
	} catch (error) { await store.close(); throw error; }
}
