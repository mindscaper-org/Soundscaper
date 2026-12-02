/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { admitCineFormImportProbe, cineFormImportArguments } from '../desktop/desktop-cineform-import.ts';
import { ReadCapabilityStore } from '../desktop/file-capabilities.js';

const sourceVideo = { codec_name: 'cfhd', codec_type: 'video', width: 1920, height: 1080, pix_fmt: 'yuv422p10le' };

test('CineForm import admits the actual selected video and maps optional first audio into a browser-playable copy', () => {
	const probe = { streams: [sourceVideo, { codec_name: 'pcm_s24le', codec_type: 'audio' }] };
	assert.deepEqual(admitCineFormImportProbe(JSON.stringify(probe)), { width: 1920, height: 1080, hasAudio: true });
	const args = cineFormImportArguments('/private/input.mov', '/private/output.mp4');
	assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'file');
	assert.equal(args[args.indexOf('-enable_drefs') + 1], '0');
	assert.equal(args[args.indexOf('-i') + 1], '/private/input.mov');
	assert.equal(args[args.indexOf('-fps_mode') + 1], 'passthrough');
	assert.equal(args[args.indexOf('-c:v') + 1], 'libx264');
	assert.equal(args[args.indexOf('-c:a') + 1], 'aac');
	assert.ok(args.includes('0:a:0?'));
	assert.equal(args.at(-1), '/private/output.mp4');
});

test('CineForm import refuses renamed codecs, alpha, HDR, and unsupported geometry', () => {
	for (const wrong of [
		{ codec_name: 'h264' }, { pix_fmt: 'gbrap12le' }, { color_transfer: 'smpte2084' }, { width: 32768 },
	]) {
		assert.throws(() => admitCineFormImportProbe(JSON.stringify({ streams: [{ ...sourceVideo, ...wrong }] })), /CineForm/u);
	}
});

test('a converted desktop import is readable only for the lifetime of its temporary capability', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'scape-cineform-test-'));
	const path = join(directory, 'output.mp4');
	const reads = new ReadCapabilityStore();
	const owner = {};
	try {
		await writeFile(path, Uint8Array.of(1, 2, 3));
		const descriptor = await reads.registerSelectedRangePath(path, {
			owner, temporary: { displayName: 'Imported movie.mp4', dispose: () => rm(path) },
		});
		assert.equal(descriptor.name, 'Imported movie.mp4');
		assert.equal(descriptor.mimeType, 'video/mp4');
		assert.equal((await reads.resolveHelperGrant(descriptor.id, { owner }))?.path, path);
		assert.equal(await reads.resolveHelperGrant(descriptor.id, { owner, persistent: true }), null);
		assert.equal(await reads.resolveOriginalFileGrant(descriptor.id, { owner }), null);
		assert.equal(await reads.release(descriptor.id, { owner }), true);
		await assert.rejects(() => stat(path), { code: 'ENOENT' });
	} finally {
		await reads.dispose();
		await rm(directory, { recursive: true, force: true });
	}
});
