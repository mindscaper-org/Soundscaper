/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { encodeWav } from '../src/common/editor/wav.js';

const archive = process.env.SCAPE_AMR_WBPLUS_REFERENCE_ARCHIVE;

test('the local AMR-WB+ build rejects a different reference archive', { skip: process.platform !== 'linux' }, async () => {
	const directory = await mkdtemp(join(tmpdir(), 'amr-wbplus-test-'));
	try {
		const invalid = join(directory, 'invalid.zip');
		await writeFile(invalid, 'wrong file');
		assert.throws(() => execFileSync('bash', ['scripts/build-amr-wbplus.sh', invalid, join(directory, 'bin')],
			{ stdio: 'pipe', timeout: 10_000 }), /checksum did NOT match/u);
	} finally { await rm(directory, { recursive: true, force: true }); }
});

test('the pinned AMR-WB+ tools encode and decode raw mono and stereo', { skip: !archive || process.platform !== 'linux' }, async () => {
	assert.ok(archive);
	const directory = await mkdtemp(join(tmpdir(), 'amr-wbplus-test-'));
	try {
		const bin = join(directory, 'bin');
		execFileSync('bash', ['scripts/build-amr-wbplus.sh', archive, bin], { timeout: 90_000, stdio: 'pipe' });
		const input = join(directory, 'tone.wav');
		const output = join(directory, 'tone.wb+');
		const decoded = join(directory, 'decoded.wav');
		for (const [channelCount, mode] of [[1, 23], [2, 47]] as const) {
			const channels = Array.from({ length: channelCount }, (_, channel) => Float32Array.from(
				{ length: 24_000 }, (_, frame) => Math.sin(2 * Math.PI * (231 + channel * 150) * frame / 48_000) / 2,
			));
			await writeFile(input, encodeWav(channels, { sampleRate: 48_000, bitDepth: 16 }));
			execFileSync(join(bin, 'amr-wbplus-encode'), ['-mi', String(mode), '-ff', 'raw', '-if', input, '-of', output], { timeout: 10_000, stdio: 'pipe' });
			const coded = await readFile(output);
			assert.ok(coded.byteLength > 1000);
			assert.equal(coded[0], mode);
			execFileSync(join(bin, 'amr-wbplus-decode'), ['-ff', 'raw', '-fs', '48000', ...(channelCount === 1 ? ['-mono'] : []),
				'-if', output, '-of', decoded], { timeout: 10_000, stdio: 'pipe' });
			const wave = await readFile(decoded);
			assert.equal(wave.toString('ascii', 0, 4), 'RIFF');
			assert.equal(wave.readUInt16LE(22), channelCount);
			assert.equal(wave.readUInt32LE(24), 48_000);
			assert.ok(wave.readUInt32LE(40) >= 15_000 * channelCount * 2);
			assert.ok(wave.subarray(44).some(value => value !== 0));
		}
	} finally { await rm(directory, { recursive: true, force: true }); }
});
