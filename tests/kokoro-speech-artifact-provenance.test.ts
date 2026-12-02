/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import catalog from '../config/local-model-catalog.json' with { type: 'json' };
import { kokoroSpeechArtifactDigests } from '../src/common/editor/assistance/kokoro-speech-artifact-provenance.ts';
import { KOKORO_VOICES_BY_LANGUAGE } from '../src/common/editor/assistance/kokoro-voices-v1.ts';

test('speech provenance binds the network, vocabulary and selected voice from the authenticated inventory', () => {
	const entry = catalog.entries.find(({ modelId }) => modelId === 'kokoro-82m-v1.0');
	assert.ok(entry);
	const artifacts = new Map(entry.artifacts.map(({ fileName, sha256 }) => [fileName, sha256]));
	const installed = { ...entry, artifactSha256s: [...artifacts.values()].sort() };
	assert.ok(installed.artifactSha256s.length > 32);
	for (const voice of Object.values(KOKORO_VOICES_BY_LANGUAGE).flat()) {
		const expected = ['model.onnx', 'tokenizer.json', `${voice}.bin`].map(name => artifacts.get(name)).sort();
		assert.deepEqual(kokoroSpeechArtifactDigests(installed, voice), expected);
	}
	const voiceDigest = artifacts.get('af_heart.bin');
	assert.throws(() => kokoroSpeechArtifactDigests({ ...installed,
		artifactSha256s: installed.artifactSha256s.filter(digest => digest !== voiceDigest),
	}, 'af_heart'), /authenticated/u);
	assert.throws(() => kokoroSpeechArtifactDigests({ ...installed, version: '2.0.0' }, 'af_heart'), /identity/u);
});
