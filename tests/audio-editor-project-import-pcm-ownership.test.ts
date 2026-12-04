/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createFixture } from './audio-editor-project-import-service-fixture.ts';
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
