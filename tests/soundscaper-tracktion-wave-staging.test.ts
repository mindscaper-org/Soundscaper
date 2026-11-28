/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, open, readFile, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { stageTracktionWave } from '../desktop/tracktion-project-files.ts';
import { wavFixture } from '../native/soundscaper-tracktion/tests/wave_fixture.ts';

void test('large Tracktion WAV staging copies bounded full blocks and the exact trailing bytes', async (context) => {
	const directory = await mkdtemp(join(tmpdir(), 'tracktion-wave-staging-'));
	context.after(async () => rm(directory, { recursive: true, force: true }));
	const input = join(directory, 'source.wav');
	const staged = join(directory, 'staged.wav');
	const block = 1024 * 1024;
	const wave = wavFixture(block / 2 + 100);
	await writeFile(input, wave);

	const sample = await open(input);
	const fileHandle = Object.getPrototypeOf(sample) as FileHandle;
	await sample.close();
	const createReadStream = fileHandle.createReadStream;
	const chunks: number[] = [];
	context.mock.method(fileHandle, 'createReadStream', function readWave(
		this: FileHandle, options?: Parameters<FileHandle['createReadStream']>[0],
	) {
		const stream = createReadStream.call(this, options);
		stream.on('data', (bytes: Buffer) => { chunks.push(bytes.byteLength); });
		return stream;
	});

	await stageTracktionWave(input, staged, new AbortController().signal);
	assert.deepEqual(await readFile(staged), wave);
	assert.deepEqual(chunks, [block, block, wave.byteLength - 2 * block]);
});
