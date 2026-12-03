/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deriveDesktopAudioCodecOperation } from '../desktop/desktop-audio-codec-broker.ts';
import { createDesktopAudioCodecRuntimeComposition } from '../desktop/desktop-audio-codec-runtime-composition.ts';
import { ReadCapabilityStore } from '../desktop/file-capabilities.js';
import { registerSelectedReadCapability } from '../desktop/read-selection-service.js';
import { acceptsFile, mimeTypeForPath, validateFileChoice } from '../desktop/validation.js';
import { loadWbPlusCoreRuntime } from '../desktop/wbplus-core-runtime.ts';
import { createDesktopAudioCodecRuntime } from '../src/common/editor/desktop-audio-codec-runtime.ts';
import { identifyDesktopAudioInput } from '../src/common/editor/desktop-audio-input-format.ts';
import { isImportFileName } from '../src/common/editor/import-file-extensions.ts';

const executable = process.env.SCAPE_TEST_WBPLUS_RUST;
const coreRequest = {
	operation: 'audio-decode', format: 'amr-wbplus-core', input: rawCore(),
	sampleRate: null, channelCount: null, settings: { sampleFormat: 'f32le' }, maximumOutputBytes: 4096,
} as const;

function rawCore(mode = 16, packetSize = 28): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(4 * packetSize);
	for (let slot = 0; slot < 4; slot += 1) {
		bytes.set([mode, (slot << 6) | 8], slot * packetSize);
		bytes[slot * packetSize + 8] = 0xc0;
	}
	return bytes;
}

test('admits raw AMR-WB+ by name or MIME without overriding AMR-WB storage magic', () => {
	const file = new File([], 'sample.WB+');
	assert.equal(isImportFileName(file.name), true);
	assert.equal(identifyDesktopAudioInput(file, rawCore(), undefined), 'amr-wbplus-core');
	assert.equal(identifyDesktopAudioInput(new Blob([], { type: 'audio/amr-wb+' }), rawCore(), undefined), 'amr-wbplus-core');
	assert.equal(identifyDesktopAudioInput(file, new TextEncoder().encode('#!AMR-WB\n'), undefined), 'amr-wb');
});

test('native media pickers admit AMR-WB+ only with main-process opt-in', () => {
	for (const purpose of ['media', 'audio', 'audio-video', 'project']) {
		const choice = { purpose, wbPlusImportEnabled: true };
		const path = '/tmp/clip.WB+';
		assert.equal(acceptsFile(purpose, path), false);
		assert.equal(validateFileChoice(choice).extensions.includes('wb+'), false);
		assert.equal(acceptsFile(purpose, path, true), true);
		const enabled = validateFileChoice(choice, true);
		assert.ok(enabled.extensions.includes('wb+'));
		assert.ok(enabled.filters.some((filter: { extensions: readonly string[] }) => filter.extensions.includes('wb+')));
	}
	assert.equal(acceptsFile('video', '/tmp/clip.wb+', true), false);
	assert.equal(mimeTypeForPath('/tmp/clip.WB+'), 'audio/amr-wb+');
});

test('grants a selected AMR-WB+ source the normal owner-bound range capability', async context => {
	const directory = await mkdtemp(join(tmpdir(), 'scape-wbplus-selection-'));
	const store = new ReadCapabilityStore();
	context.after(async () => { await store.dispose(); await rm(directory, { force: true, recursive: true }); });
	const path = join(directory, 'clip.wb+');
	await writeFile(path, rawCore());
	const owner = {};
	assert.throws(() => registerSelectedReadCapability(store, path, { owner, purpose: 'media' }), /selected file type is not allowed/u);
	await assert.rejects(store.registerSelectedRangePath(path, { owner }), /requires an accepted non-Scape path/u);
	const descriptor = await registerSelectedReadCapability(store, path, { owner, purpose: 'media', wbPlusImportEnabled: true });
	assert.equal(descriptor.readProfile, 'selected-range-v1');
	assert.equal(descriptor.mimeType, 'audio/amr-wb+');
	assert.equal(await store.release(descriptor.id, { owner }), true);
});

test('the local AMR-WB+ provider rejects a non-executable decoder file', { skip: process.platform === 'win32' }, async context => {
	const root = await mkdtemp(join(tmpdir(), 'scape-wbplus-permission-'));
	context.after(async () => { await rm(root, { force: true, recursive: true }); });
	const path = join(root, 'decoder');
	await writeFile(path, '#!/bin/sh\nexit 0\n', { mode: 0o600 });
	assert.equal(await loadWbPlusCoreRuntime({ executable: path, scratchRoot: root }), null);
});

test('the local AMR-WB+ provider classifies and discards nonfinite decoder output', { skip: process.platform === 'win32' }, async context => {
	const root = await mkdtemp(join(tmpdir(), 'scape-wbplus-nonfinite-'));
	context.after(async () => { await rm(root, { force: true, recursive: true }); });
	const previousCoverage = process.env.NODE_V8_COVERAGE;
	process.env.NODE_V8_COVERAGE = join(root, 'parent-coverage');
	context.after(() => {
		if (previousCoverage === undefined) delete process.env.NODE_V8_COVERAGE;
		else process.env.NODE_V8_COVERAGE = previousCoverage;
	});
	const path = join(root, 'decoder');
	await writeFile(path, [
		'#!/bin/sh',
		'test -z "${NODE_V8_COVERAGE+x}" || exit 1',
		'printf \'\\000\\000\\300\\177\' > "$3"',
		'index=1',
		'while [ "$index" -lt 1024 ]; do',
		'  printf \'\\000\\000\\000\\000\'',
		'  index=$((index + 1))',
		'done >> "$3"',
		'',
	].join('\n'), { mode: 0o700 });
	const runtime = await loadWbPlusCoreRuntime({ executable: path, scratchRoot: root });
	assert.ok(runtime);
	assert.deepEqual(await runtime.execute(coreRequest, { operation: deriveDesktopAudioCodecOperation(coreRequest) }), {
		status: 'failed', reason: 'result-failed', detail: 'The AMR-WB+ PCM contains nonfinite samples.',
	});
	assert.deepEqual(await readdir(root), ['decoder']);
});

test('decodes AMR-WB+ through the desktop broker, bounds output, and cleans scratch files', { skip: !executable }, async () => {
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'scape-wbplus-core-'));
	try {
		const wbplus = await loadWbPlusCoreRuntime({ executable, scratchRoot: root });
		assert.ok(wbplus);
		const service = createDesktopAudioCodecRuntimeComposition({
			target: 'linux-x64', scratchRoot: root, bundledWbPlusRuntime: wbplus,
			externalFfmpegPreferences: { admission: () => null, invalidateAdmission: () => Promise.reject(new Error('Unexpected FFmpeg invalidation.')) },
		});
		const request = coreRequest;
		const options = { signal: new AbortController().signal };
		const result = await service.execute(request, options);
		assert.equal(result.operation, 'audio-decode');
		assert.equal(result.metadata.sampleRate, 12800);
		assert.equal(result.metadata.channelCount, 1);
		assert.equal(result.metadata.frameCount, 1024);
		assert.equal(result.bytes.length, 4096);
		assert.ok(result.bytes.some(value => value !== 0));
		const renderer = createDesktopAudioCodecRuntime({
			execute: value => service.execute(value, options),
			capabilities: value => service.capabilities(value),
			cancel: () => false,
		});
		const imported = await renderer.decode(new File([rawCore()], 'example.wb+'));
		assert.equal(imported.sampleRate, 12800);
		assert.equal(imported.channels.length, 1);
		assert.equal(imported.channels[0]?.length, 1024);
		await assert.rejects(service.execute({ ...request, input: rawCore(24, 33) }, options), /only imports mono files/u);
		await assert.rejects(service.execute({ ...request, maximumOutputBytes: 4095 }, options), /output bound/u);
		assert.deepEqual(await readdir(root), []);
	} finally {
		await rm(root, { force: true, recursive: true });
	}
});
