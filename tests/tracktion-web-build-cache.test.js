/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

import { bulkCopyTracktionWasmFileWrites } from '../scripts/lib/tracktion-wasm-platform.mjs';
import { prepareTracktionWasmCore, tracktionEngineInputDigest } from '../scripts/lib/vite-tracktion-web.mjs';

const worklet = 'src/soundscaper/tracktion-audio-worklet.ts';
const platformSource = 'native/soundscaper-tracktion/wasm/juce_headless_core.inc';

void test('the pinned browser WASM file wrapper bulk copies to the heap after allocation', () => {
	const wrapper = 'var FS_writeFile=(path,data)=>{var dataBuffer=_malloc(data.length);'
		+ 'for(var i=0;i<data.length;i++){GROWABLE_HEAP_I8()[dataBuffer+i]=data[i]}'
		+ 'var ret=__wasmfs_write_file(path,dataBuffer,data.length);return ret};';
	let heap = new Int8Array(1);
	let heapReads = 0;
	let recorded;
	const write = runInNewContext(`${bulkCopyTracktionWasmFileWrites(wrapper)} FS_writeFile`, {
		_malloc(length) { heap = new Int8Array(length + 3); return 3; },
		GROWABLE_HEAP_I8() { heapReads += 1; return heap; },
		__wasmfs_write_file(path, pointer, length) {
			recorded = { path, bytes: Array.from(new Uint8Array(heap.buffer, pointer, length)) };
			return 41;
		},
	});
	assert.equal(write('/projects/media/example.wav', Uint8Array.of(0, 127, 128, 255)), 41);
	assert.equal(heapReads, 1);
	assert.deepEqual(recorded, { path: '/projects/media/example.wav', bytes: [0, 127, 128, 255] });
	assert.throws(() => bulkCopyTracktionWasmFileWrites('missing wrapper'), /requalify/u);
	assert.throws(() => bulkCopyTracktionWasmFileWrites(wrapper + wrapper), /requalify/u);
});

async function fixture(context) {
	const root = await mkdtemp(join(tmpdir(), 'tracktion-web-build-cache-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	async function put(name, content) {
		const file = join(root, name);
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, content);
	}
	await Promise.all([
		'config/soundscaper-tracktion-sources.json',
		'scripts/lib/tracktion-sources.mjs',
		'scripts/lib/tracktion-editor-build.mjs',
		'scripts/lib/tracktion-wasm-platform.mjs',
		'scripts/lib/tracktion-web-static.mjs',
		'scripts/lib/milestone-5-source-archive-extraction.mjs',
		'scripts/lib/exclusive-rename.mjs',
		'native/framescaper-media-host/build/source-authentication.mjs',
		'native/soundscaper-tracktion/wasm/tracktion-project-worker.ts',
		worklet, platformSource,
	].map((file) => put(file, 'initial source')));
	await put('scripts/probe-tracktion-wasm.mjs', `
		import assert from 'node:assert/strict';
		import { appendFile, readFile, writeFile } from 'node:fs/promises';
		import { join } from 'node:path';
		const [, , flag, destination] = process.argv;
		assert.equal(flag, '--build-browser-core');
		await appendFile('compilations', 'compiled\\n');
		const body = await readFile('${platformSource}');
		for (const name of ['edit-core.js', 'edit-core.wasm']) {
			await writeFile(join(destination, name), body);
		}
	`);
	return { root, put };
}

test('Tracktion bridge and worker edits reuse the native WASM input digest', async (context) => {
	const { root, put } = await fixture(context);
	const initial = await tracktionEngineInputDigest(root);
	const before = await prepareTracktionWasmCore(root);
	await put(worklet, 'updated AudioWorklet');
	await put('native/soundscaper-tracktion/wasm/tracktion-project-worker.ts', 'updated browser worker');
	assert.equal(await tracktionEngineInputDigest(root), initial);
	assert.deepEqual(await prepareTracktionWasmCore(root), before);
	assert.equal(await readFile(join(root, 'compilations'), 'utf8'), 'compiled\n');
});

test('changes to copied Tracktion platform code invalidate the WASM digest', async (context) => {
	const { root, put } = await fixture(context);
	const initial = await tracktionEngineInputDigest(root);
	const before = await prepareTracktionWasmCore(root);
	await put(platformSource, 'updated JUCE platform implementation');
	assert.notEqual(await tracktionEngineInputDigest(root), initial);
	const after = await prepareTracktionWasmCore(root);
	assert.notDeepEqual(after.get('edit-core.wasm'), before.get('edit-core.wasm'));
	assert.equal(await readFile(join(root, 'compilations'), 'utf8'), 'compiled\ncompiled\n');
});

test('Tracktion can reuse a complete legacy core cache with or without the unused worker placeholder', async (context) => {
	const { root, put } = await fixture(context);
	const stamp = await tracktionEngineInputDigest(root);
	const directory = join('.native-build/tracktion-wasm-core', stamp);
	const placeholder = join(directory, 'edit-core.worker.js');
	await put(join(directory, 'edit-core.js'), 'cached script');
	await put(join(directory, 'edit-core.wasm'), 'cached module');
	await put(placeholder, 'throw new Error("Dummy worker.js file should never be used");');
	const legacy = await prepareTracktionWasmCore(root);
	assert.deepEqual([...legacy.keys()], ['edit-core.js', 'edit-core.wasm']);
	assert.equal(legacy.get('edit-core.js')?.body.toString('utf8'), 'cached script');
	assert.equal(legacy.get('edit-core.wasm')?.body.toString('utf8'), 'cached module');
	await rm(join(root, placeholder));
	assert.deepEqual(await prepareTracktionWasmCore(root), legacy);
	await assert.rejects(readFile(join(root, 'compilations')), { code: 'ENOENT' });
});

test('an incomplete cached core is rebuilt and published as a complete set', async (context) => {
	const { root } = await fixture(context);
	const stamp = await tracktionEngineInputDigest(root);
	const expected = await prepareTracktionWasmCore(root);
	await rm(join(root, '.native-build/tracktion-wasm-core', stamp, 'edit-core.wasm'));
	assert.deepEqual(await prepareTracktionWasmCore(root), expected);
	assert.deepEqual(await prepareTracktionWasmCore(root), expected);
	assert.equal(await readFile(join(root, 'compilations'), 'utf8'), 'compiled\ncompiled\n');
});
