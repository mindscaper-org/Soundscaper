/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createTracktionRenderOutput } from '../native/soundscaper-tracktion/wasm/tracktion-render-output.ts';

test('browser Tracktion scratch supports header rewrites and bounded reads across output blocks', async () => {
	const host = createTracktionRenderOutput();
	const removed: string[] = [];
	let mounts = 0;
	const runtime = {
		_soundscaper_mount_render_output() { mounts++; return 1; },
		FS: {
			mkdirTree(path: string) { assert.equal(path, '/stream-exchange'); },
			findObject() { return { isFolder: false }; },
			unlink(path: string) { removed.push(path); return 0; },
			readFile(): never { assert.fail('A native render has no whole-file heap read'); },
			writeFile() {}, readdir() { return []; }, rmdir() {},
		},
	};
	const nativeFile = 19;
	const offset = 256 * 1024 - 2;
	const size = offset + 4;
	const result = await host.render(runtime, 'tone', { maximumBytes: size }, async (): Promise<{ error?: string }> => {
		assert.equal(host.fileOperation('allocate', nativeFile), 0);
		assert.ok(host.fileOperation('allocate', nativeFile + 1) < 0);
		assert.equal(host.fileOperation('write', nativeFile, offset, Uint8Array.of(1, 2, 3, 4)), 4);
		assert.equal(host.fileOperation('write', nativeFile, 0, new TextEncoder().encode('RIFF')), 4);
		assert.ok(host.fileOperation('write', nativeFile, size, Uint8Array.of(1)) < 0);
		assert.equal(host.fileOperation('size', nativeFile), size);
		const tail = new Uint8Array(8);
		assert.equal(host.fileOperation('read', nativeFile, offset, tail), 4);
		assert.deepEqual(tail, Uint8Array.of(1, 2, 3, 4, 0, 0, 0, 0));
		return {};
	});
	assert.ok('outputFile' in result && result.outputFile instanceof Blob);
	assert.equal(await result.outputFile.slice(0, 4).text(), 'RIFF');
	assert.deepEqual(new Uint8Array(await result.outputFile.slice(offset).arrayBuffer()), Uint8Array.of(1, 2, 3, 4));
	assert.ok(host.fileOperation('read', nativeFile, 0, new Uint8Array(4)) < 0);
	await host.render(runtime, 'cancelled', { maximumBytes: size }, async () => ({ error: 'cancelled' }));
	await assert.rejects(host.render(runtime, 'file-only', { maximumBytes: size, requireStorage: true }, async () => {
		assert.fail('A render that needs file storage must stop before starting Tracktion');
	}), /requires temporary browser file storage/u);
	assert.deepEqual(removed, ['/stream-exchange/output/tone.wav', '/stream-exchange/output/cancelled.wav']);
	assert.equal(mounts, 1);
});
