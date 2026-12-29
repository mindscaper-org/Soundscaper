/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAssistanceTtsScriptBodyPublicationV1 } from '../src/common/editor/assistance/tts-script-body-publication-v1.ts';
import { createAudioSource } from '../src/common/editor/project-media-factory.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperFreezePcmAccess } from '../src/soundscaper/editor-audio-track-freeze-pcm.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('freeze admission indexes speech receipts once and rechecks the stored generation', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	const pcm = createSoundscaperFreezePcmAccess(store);
	context.after(async () => { pcm.dispose(); await store.close(); });
	const samples = Float32Array.of(0, -0.5, 0.25, 0.5);
	const wave = encodeWav([samples], { sampleRate: 24_000, bitDepth: 16, dither: false });
	const contentSha256 = digestBytes(wave);
	const source = createAudioSource({ id: 'legacy-speech-63', frameCount: samples.length, sampleRate: 24_000,
		originalSampleRate: 24_000, channelCount: 1, mimeType: 'audio/wav', byteLength: wave.length, contentSha256 });
	const references = createFixtureArray(64, (index) => createAssistanceTtsScriptBodyPublicationV1({
		assetId: `freeze-script-${String(index)}`, text: 'Saved speech', language: 'a', voiceId: 'af_heart', speed: 1,
		source: { sourceId: `legacy-speech-${String(index)}`, sourceSha256: contentSha256, sourceStartFrame: 0, sourceEndFrame: samples.length },
		model: { modelId: 'kokoro-82m-v1.0', modelVersion: '1.0.0', artifactSha256s: ['a'.repeat(64)] },
		recipe: { id: 'kokoro-text-to-speech', version: 1 },
	}).reference);
	let indexedReads = 0;
	const assistanceAssets = new Proxy(references, { get(target, key, receiver) {
		if (typeof key === 'string' && /^\d+$/u.test(key)) indexedReads += 1;
		return Reflect.get(target, key, receiver) as unknown;
	} });
	const commit = async (data: Float32Array) => {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([data]);
		return await writer.commit();
	};
	const stored = await commit(samples);
	const verify = pcm.createInputVerifier('frozen-speech-review', { assistanceAssets });
	const proof = await verify(source);
	assert.equal(proof.contentSha256, contentSha256);
	for (let index = 0; index < 7; index += 1) assert.equal(await verify(source), proof);
	assert.ok(indexedReads <= references.length, `read ${String(indexedReads)} entries for ${String(references.length)} receipts`);

	const withoutReceipt = pcm.createInputVerifier('frozen-speech-review', { assistanceAssets: [] });
	await assert.rejects(withoutReceipt(source), /does not match its project digest/u);
	assert.equal(await store.discardSourceIfCurrent(stored), true);
	await commit(Float32Array.of(0, 0.5, 0.25, 0.5));
	await assert.rejects(verify(source), /does not match its project digest/u);
});
