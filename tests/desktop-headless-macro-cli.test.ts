/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { floatWave } from './helpers/float32-wave-fixture.ts';
import { readWavePcm } from './helpers/read-wave-pcm.ts';

const selection = process.env.SOUNDSCAPER_TEST_HEADLESS_CLI;
const enabled = { skip: !selection && 'Set SOUNDSCAPER_TEST_HEADLESS_CLI to staged or an installed executable.' };
const require = createRequire(import.meta.url);
const source = 'await sound.select.frames(6000, 12000);\nawait sound.edit.deleteAndCloseGap();\n';

function run(cwd: string, args: readonly string[], interrupt?: (stdout: string) => boolean) {
	const staged = selection === 'staged';
	const program: unknown = staged ? require('electron') : selection;
	assert.ok(typeof program === 'string');
	const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: cwd, TEMP: cwd, TMP: cwd };
	delete env.ELECTRON_RUN_AS_NODE;
	delete env.DISPLAY;
	delete env.WAYLAND_DISPLAY;
	delete env.WAYLAND_SOCKET;
	const command = staged ? [resolve('.desktop-build/app'), ...args] : [...args];
	return new Promise<{ code: number; stdout: string; stderr: string }>((resolveRun, reject) => {
		const child = execFile(program, command, { cwd, env, timeout: 60_000, killSignal: 'SIGKILL', windowsHide: true },
			(error, stdout, stderr) => {
				if (!error) resolveRun({ code: 0, stdout, stderr });
				else if (typeof error.code === 'number') resolveRun({ code: error.code, stdout, stderr });
				else reject(error);
			});
		if (interrupt) {
			let lines = '';
			child.stdout?.on('data', (value: string) => {
				lines += value;
				if (interrupt(lines)) child.kill('SIGINT');
			});
		}
	});
}

function audio(): Uint8Array {
	const pcm = new Uint8Array(12_000 * 4);
	const samples = new DataView(pcm.buffer);
	for (let frame = 0; frame < 12_000; frame++) {
		samples.setFloat32(frame * 4, .25 * Math.sin(2 * Math.PI * 440 * frame / 48_000), true);
	}
	return floatWave(48_000, 1, pcm);
}

test('the CLI runs a script without a display and preserves existing input and output files', enabled, async context => {
	const cwd = await mkdtemp(join(tmpdir(), 'scape-cli-smoke-'));
	context.after(() => rm(cwd, { force: true, recursive: true }));
	await mkdir(join(cwd, 'processed'));
	const input = audio();
	await Promise.all([
		writeFile(join(cwd, 'take.wav'), input),
		writeFile(join(cwd, 'trim.js'), source),
		writeFile(join(cwd, 'processed/take-processed.wav'), 'existing'),
	]);
	const result = await run(cwd, ['run', 'trim.js', '--input', 'take.wav', '--out-dir', 'processed']);
	assert.equal(result.code, 0, result.stderr);
	assert.deepEqual(result.stdout.trim().split('\n').map(line => JSON.parse(line) as unknown), [
		{ name: 'take.wav', status: 'started' },
		{ name: 'take.wav', status: 'completed', output: 'take-processed-2.wav' },
	]);
	assert.equal(await readFile(join(cwd, 'processed/take-processed.wav'), 'utf8'), 'existing');
	assert.deepEqual(await readFile(join(cwd, 'take.wav')), Buffer.from(input));
	const pcm = readWavePcm(await readFile(join(cwd, 'processed/take-processed-2.wav')));
	assert.equal(pcm.sampleRate, 48_000);
	assert.equal(pcm.channels[0]?.length, 6000);
	assert.ok(pcm.channels[0]?.some(sample => Math.abs(sample) > .1));
	assert.ok(!(await readdir(cwd)).some(name => name.startsWith('soundscaper-run-')), 'The job profile must be removed.');
});

test('the CLI exports both compressed batch formats', enabled, async context => {
	const cwd = await mkdtemp(join(tmpdir(), 'scape-cli-smoke-'));
	context.after(() => rm(cwd, { force: true, recursive: true }));
	await Promise.all([
		writeFile(join(cwd, 'take.wav'), audio()),
		writeFile(join(cwd, 'trim.js'), source),
	]);
	for (const format of ['flac', 'mp3']) {
		const result = await run(cwd, ['run', 'trim.js', '--input', 'take.wav', '--out-dir', 'processed', '--format', format]);
		assert.equal(result.code, 0, `${format}: ${result.stdout || result.stderr}`);
		const output = await readFile(join(cwd, 'processed', `take-processed.${format}`));
		if (format === 'flac') assert.equal(output.toString('ascii', 0, 4), 'fLaC');
		else assert.ok(output.toString('ascii', 0, 3) === 'ID3' || (output[0] === 255 && (output[1]! & 224) === 224));
	}
});

test('CLI failures report a status and leave failed inputs without an export', enabled, async context => {
	const cwd = await mkdtemp(join(tmpdir(), 'scape-cli-smoke-'));
	context.after(() => rm(cwd, { force: true, recursive: true }));
	await Promise.all([
		writeFile(join(cwd, 'broken.wav'), 'invalid audio'),
		writeFile(join(cwd, 'take.wav'), audio()),
		writeFile(join(cwd, 'trim.js'), source),
	]);
	const help = await run(cwd, ['run', '--help']);
	assert.equal(help.code, 0);
	assert.match(help.stdout, /soundscaper run SCRIPT/u);
	const invalid = await run(cwd, ['run', 'trim.js']);
	assert.equal(invalid.code, 2);
	assert.match(invalid.stderr, /--input/u);
	const result = await run(cwd, ['run', 'trim.js', '--input', 'broken.wav', '--input', 'take.wav', '--out-dir', 'processed']);
	assert.equal(result.code, 1, result.stderr);
	assert.match(result.stdout, /"name":"broken\.wav","status":"failed"/u);
	assert.match(result.stdout, /"name":"take\.wav","status":"completed"/u);
	assert.deepEqual(await readdir(join(cwd, 'processed')), ['take-processed.wav']);
});

test('interrupting the CLI cancels the active file and skips the rest', {
	skip: enabled.skip || (process.platform === 'win32' && 'This test sends a POSIX SIGINT to the process.'),
}, async context => {
	const cwd = await mkdtemp(join(tmpdir(), 'scape-cli-smoke-'));
	context.after(() => rm(cwd, { force: true, recursive: true }));
	await Promise.all([
		writeFile(join(cwd, 'one.wav'), audio()),
		writeFile(join(cwd, 'two.wav'), audio()),
		writeFile(join(cwd, 'loop.js'), 'while (true) { await sound.project.selection(); }'),
	]);
	let interrupted = false;
	const result = await run(cwd, ['run', 'loop.js', '--input', 'one.wav', '--input', 'two.wav', '--out-dir', 'processed'], stdout => {
		if (interrupted || !stdout.includes('"status":"started"')) return false;
		interrupted = true;
		return true;
	});
	assert.equal(result.code, 130, result.stderr);
	assert.match(result.stdout, /"name":"one\.wav","status":"cancelled"/u);
	assert.match(result.stdout, /"name":"two\.wav","status":"skipped"/u);
	assert.deepEqual(await readdir(join(cwd, 'processed')), []);
	assert.ok(!(await readdir(cwd)).some(name => name.startsWith('soundscaper-run-')), 'The interrupted job profile must be removed.');
});
