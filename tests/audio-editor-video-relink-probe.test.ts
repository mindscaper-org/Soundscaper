/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { admitChangedContentVideoCandidate } from '../src/common/editor/controller/import/internal/linked-media/video-relink-probe.ts';
import { createDeterministicSilentVideoFixture } from './browser/fixtures/deterministic-av-media.js';
import { deferred } from './helpers/async-test-control.ts';

const source = { width: 1_920, height: 1_080, sampleFrameCount: 48_000, sampleRate: 48_000 };

function frameExtractor() {
	return { metadata: { width: 1_920, height: 1_080, durationSeconds: 1 }, dispose() {} };
}

test('changed-content video relink admits the persisted sample-frame duration', async () => {
	let disposals = 0;
	const runtime = {
		createAudioEditorVideoFrameExtractor: () => ({
			metadata: { width: 1_920, height: 1_080, durationSeconds: 1 },
			dispose() { disposals += 1; },
		}),
		engine: { async decodeAudioData() { throw new Error('silent'); } },
		ffmpeg: { async decode() { throw new Error('silent'); } },
	};
	await admitChangedContentVideoCandidate(new Blob(), {
		width: 1_920, height: 1_080, sampleFrameCount: 48_000, sampleRate: 48_000,
	}, runtime);
	assert.equal(disposals, 1);
});

test('a known silent linked-video replacement skips the audio decoder', async () => {
	const file = createDeterministicSilentVideoFixture('silent.webm');
	let audioAttempts = 0;
	await admitChangedContentVideoCandidate(new Blob([Uint8Array.from(file.buffer)], { type: file.mimeType }), source, {
		createAudioEditorVideoFrameExtractor: frameExtractor,
		engine: { async decodeAudioData() { audioAttempts++; throw new Error('Unnecessary native decode'); } },
		ffmpeg: { async decode() { audioAttempts++; throw new Error('Unnecessary codec decode'); } },
	});
	assert.equal(audioAttempts, 0);
});

test('linked-video replacement passes project cancellation to the frame extractor', async () => {
	const scope = new AbortController();
	let passedSignal: AbortSignal | undefined;
	await assert.rejects(admitChangedContentVideoCandidate(new Blob(), source, {
		createAudioEditorVideoFrameExtractor: (_file, options) => {
			passedSignal = options?.signal;
			scope.abort();
			return frameExtractor();
		},
		engine: { async decodeAudioData() { throw new Error('unused'); } },
		ffmpeg: { async decode() { throw new Error('unused'); } },
	}, { signal: scope.signal }), { name: 'AbortError' });
	assert.equal(passedSignal, scope.signal);
});

test('linked-video replacement retires when the user leaves during a stalled audio decode', async () => {
	const scope = new AbortController();
	const started = deferred<void>();
	const decode = deferred<never>();
	const operation = admitChangedContentVideoCandidate(new Blob([new Uint8Array(16)]), source, {
		createAudioEditorVideoFrameExtractor: frameExtractor,
		engine: { decodeAudioData() { started.resolve(); return decode.promise; } },
		ffmpeg: { async decode() { throw new Error('unused'); } },
	}, { signal: scope.signal });
	try {
		await started.promise;
		scope.abort();
		const rejected = await Promise.race([
			operation.then(() => false, (error: unknown) => error instanceof DOMException && error.name === 'AbortError'),
			new Promise<boolean>(resolve => { setImmediate(() => resolve(false)); }),
		]);
		assert.equal(rejected, true);
	} finally {
		decode.reject(new Error('Retire the test decoder.'));
		await operation.catch(() => undefined);
	}
});
