/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAssistanceTtsScriptBodyPublicationV1 } from '../src/common/editor/assistance/tts-script-body-publication-v1.ts';
import { createAudioSource } from '../src/common/editor/project-media-factory.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { digestBytes } from '../src/common/media/bytes.ts';
import { readSoundscaperRecoveryAvailableMediaSources } from '../src/soundscaper/editor-project-recovery-media.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('recovery finds each legacy WAV receipt without rereading the whole script list', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const channels = [Float32Array.of(0, -0.5, 0.25, 0.5)];
	const wav = encodeWav(channels, { sampleRate: 24_000, bitDepth: 16, dither: false });
	const contentSha256 = digestBytes(wav);
	const sources = createFixtureArray(64, (index) => createAudioSource({
		id: `speech-${String(index)}`, frameCount: 4, sampleRate: 24_000, originalSampleRate: 24_000,
		channelCount: 1, mimeType: 'audio/wav', byteLength: wav.length, contentSha256,
	}));
	const reviewed = sources.slice(0, -1);
	const references = reviewed.map(source => createAssistanceTtsScriptBodyPublicationV1({
		assetId: `script-${source.id}`, text: 'Saved speech', language: 'a', voiceId: 'af_heart', speed: 1,
		source: { sourceId: source.id, sourceSha256: contentSha256, sourceStartFrame: 0, sourceEndFrame: source.frameCount },
		model: { modelId: 'kokoro-82m-v1.0', modelVersion: '1.0.0', artifactSha256s: ['a'.repeat(64)] },
		recipe: { id: 'kokoro-text-to-speech', version: 1 },
	}).reference);
	const firstReference = references[0]!;
	references.unshift({ ...firstReference, id: 'different-artifact', sourceSha256: 'f'.repeat(64) });
	let indexedReads = 0;
	const assistanceAssets = new Proxy(references, { get(target, key, receiver) {
		if (typeof key === 'string' && /^\d+$/u.test(key)) indexedReads += 1;
		return Reflect.get(target, key, receiver) as unknown;
	} });
	for (const source of sources) {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write(channels);
		await writer.commit();
	}
	const available = await readSoundscaperRecoveryAvailableMediaSources(store, { id: 'wave-provenance-index', sources, assistanceAssets });
	assert.deepEqual(available, new Set(reviewed.map(source => source.id)));
	assert.ok(indexedReads <= references.length * 2, `read ${String(indexedReads)} entries for ${String(references.length)} receipts`);
});
