/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareStandalonePcm } from '../src/common/editor/controller/import/internal/standalone-pcm-import.ts';
import { inspectWavContainerSignature, inspectWavForImport } from '../src/common/editor/controller/import/internal/wav-import-routing.ts';
import { createFixture, deferred } from './audio-editor-project-import-service-fixture.ts';
import type { SndfilePcmImport } from '../src/common/editor/sndfile-pcm-input.ts';
import { createProjectImportService } from './helpers/project-import-runtime-fixture.ts';

test('a project import retains the native PCM stream failure when scratch deletion also fails', async () => {
	const fixture = createFixture();
	const fault = new Error('The scratch read failed.');
	const cleanup = new Error('Scratch deletion failed.');
	const service = createProjectImportService({ ...fixture.runtime, ffmpeg: {
		...fixture.runtime.ffmpeg, async openSndfileImport() {
			return { sampleRate: 48_000, channelCount: 1, frameCount: 4, mimeType: 'audio/x-caf',
				async stream() { throw fault; }, async dispose() { throw cleanup; } };
		},
	} });
	await assert.rejects(service.importFile(new File(['caff', new Uint8Array(64)], 'interview.caf')), error => {
		assert.ok(error instanceof AggregateError);
		assert.equal(error.cause, fault);
		assert.deepEqual(error.errors, [fault, cleanup]);
		return true;
	});
	assert.equal(fixture.commands.length, 0);
});

test('cancelling a project PCM import can finish before native scratch deletion', { timeout: 500 }, async () => {
	const fixture = createFixture();
	const controller = new AbortController();
	const service = createProjectImportService({ ...fixture.runtime, ffmpeg: {
		...fixture.runtime.ffmpeg, async openSndfileImport() {
			return { sampleRate: 48_000, channelCount: 1, frameCount: 4, mimeType: 'audio/x-caf',
				async stream() { controller.abort(); controller.signal.throwIfAborted(); },
				dispose: () => new Promise<void>(() => {}),
			};
		},
	} });
	await assert.rejects(service.importFile(new File(['caff', new Uint8Array(64)], 'interview.caf'), {
		signal: controller.signal,
	}), { name: 'AbortError' });
	assert.equal(fixture.commands.length, 0);
});

test('cancelling WAV admission releases a pending container signature read', { timeout: 500 }, async () => {
	const controller = new AbortController();
	const source = { slice: () => ({ arrayBuffer: () => new Promise<ArrayBuffer>(() => controller.abort()) }) };
	await assert.rejects(inspectWavContainerSignature(source, controller.signal), { name: 'AbortError' });
});

test('cancelling WAV admission releases a pending descriptor inspection without falling through', { timeout: 500 }, async () => {
	const controller = new AbortController();
	const source = new File(['RIFF\x04\0\0\0WAVE'], 'recording.wav');
	const inspecting = inspectWavForImport(source, () => true,
		() => new Promise(() => controller.abort()), 'RIFF', controller.signal);
	await assert.rejects(inspecting, { name: 'AbortError' });
});

test('cancelling AIFF admission releases a pending maintained-reader range without opening libsndfile', { timeout: 500 }, async () => {
	const controller = new AbortController();
	class DelayedAiff extends File {
		override slice(): Blob {
			const part = new Blob();
			part.arrayBuffer = () => new Promise<ArrayBuffer>(() => controller.abort());
			return part;
		}
	}
	const file = new DelayedAiff([new Uint8Array(64)], 'interview.aiff');
	await assert.rejects(prepareStandalonePcm(file, {
		openSndfileImport() { assert.fail('A cancelled AIFF cannot open another decoder.'); },
	}, null, controller.signal), { name: 'AbortError' });
});

test('cancelling a desktop import releases a pending original-file capture', { timeout: 500 }, async () => {
	const fixture = createFixture();
	const controller = new AbortController();
	const service = createProjectImportService({ ...fixture.runtime,
		captureExternalMediaFile: () => new Promise<void>(() => controller.abort()),
	});
	await assert.rejects(service.importFile(new File(['RIFF\x04\0\0\0WAVE'], 'recording.wav'), {
		signal: controller.signal,
	}), { name: 'AbortError' });
	assert.equal(fixture.commands.length, 0);
});

test('cancelling PCM admission abandons a pending codec load and retires a late decoder', { timeout: 500 }, async () => {
	const controller = new AbortController();
	const opening = deferred<SndfilePcmImport>();
	const started = deferred<void>();
	const released = deferred<void>();
	const operation = prepareStandalonePcm(new File(['caff', new Uint8Array(64)], 'interview.caf'), {
		openSndfileImport() { started.resolve(); return opening.promise; },
	}, null, controller.signal);
	await started.promise;
	controller.abort();
	await assert.rejects(operation, { name: 'AbortError' });
	opening.resolve({ sampleRate: 48_000, channelCount: 1, frameCount: 4, mimeType: 'audio/x-caf',
		async stream() { assert.fail('A late session cannot publish PCM.'); },
		async dispose() { released.resolve(); },
	});
	await released.promise;
});
