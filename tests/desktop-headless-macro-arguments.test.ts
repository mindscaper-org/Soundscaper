/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { parseHeadlessMacroArguments, readHeadlessMacroSource } from '../desktop/headless-macro-arguments.ts';

const cwd = resolve('cli-fixture');

test('only the run subcommand selects CLI mode and help needs no files', () => {
	assert.equal(parseHeadlessMacroArguments(['session.sscape'], cwd), null);
	assert.deepEqual(parseHeadlessMacroArguments(['run', '--help'], cwd), { kind: 'help' });
});

test('run resolves explicit paths and preserves input order', () => {
	assert.deepEqual(parseHeadlessMacroArguments([
		'run', './trim.js', '--input', 'one.wav', '--out-dir', './processed', '--input', 'two.flac', '--format', 'flac',
	], cwd), {
		kind: 'run', script: join(cwd, 'trim.js'), inputs: [join(cwd, 'one.wav'), join(cwd, 'two.flac')],
		outputDirectory: join(cwd, 'processed'), format: 'flac',
	});
	assert.equal(parseHeadlessMacroArguments(['run', 'trim.js', '--input', 'one.wav', '--out-dir', 'out'], cwd)?.kind, 'run');
});

test('run rejects missing values, ambiguous options and unsupported outputs', () => {
	assert.throws(() => parseHeadlessMacroArguments(['run'], cwd), /script/u);
	assert.throws(() => parseHeadlessMacroArguments(['run', 'code.js', '--input', '--out-dir', 'out'], cwd), /--input requires/u);
	assert.throws(() => parseHeadlessMacroArguments(['run', 'code.js', '--input', 'in.wav'], cwd), /--out-dir/u);
	assert.throws(() => parseHeadlessMacroArguments(['run', 'code.js', '--out-dir', 'out'], cwd), /--input/u);
	const args = ['run', 'code.js', '--input', 'in.wav', '--out-dir', 'out'];
	assert.throws(() => parseHeadlessMacroArguments([...args, '--format', 'ogg'], cwd), /wav, flac or mp3/u);
	assert.throws(() => parseHeadlessMacroArguments([...args, '--out-dir', 'elsewhere'], cwd), /only be specified once/u);
	assert.throws(() => parseHeadlessMacroArguments([...args, '--unknown', 'value'], cwd), /Unknown option/u);
	assert.throws(() => parseHeadlessMacroArguments([...args, ...Array.from({ length: 100 }, () => ['--input', 'in.wav']).flat()], cwd), /at most 100/u);
});

test('run reads UTF-8 macro source without evaluating it and rejects excess bytes', async (context) => {
	const directory = await mkdtemp(join(tmpdir(), 'scape-cli-test-'));
	context.after(() => rm(directory, { recursive: true, force: true }));
	const script = join(directory, 'mix.js');
	const source = 'sound.log.info("Übernahme");\n';
	await writeFile(script, source);
	assert.equal(await readHeadlessMacroSource(script), source);
	await writeFile(script, new Uint8Array(256 * 1024 + 1));
	await assert.rejects(readHeadlessMacroSource(script), /256 KiB/u);
	await writeFile(script, Uint8Array.of(0xff));
	await assert.rejects(readHeadlessMacroSource(script), /UTF-8/u);
});
