/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

interface FixtureFfmpeg {
	exec(...args: string[]): number;
	reset(): void;
	setLogger(logger: (entry: { message: string }) => void): void;
	FS: {
		readFile(path: string): Uint8Array;
		writeFile(path: string, bytes: Uint8Array): void;
		unlink(path: string): void;
	};
}

let fixtures: ReturnType<typeof createFixtures> | undefined;
let core: Promise<FixtureFfmpeg> | undefined;

export function matroskaAudioImportFixtures() {
	return fixtures ??= createFixtures();
}

async function createFixtureFfmpeg(): Promise<FixtureFfmpeg> {
	const url = new URL('../../node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.js', import.meta.url);
	const scope = globalThis as unknown as { self?: typeof globalThis; location?: URL };
	scope.self ??= globalThis;
	scope.location ??= url;
	const [{ default: createCore }, wasmBinary] = await Promise.all([
		import(url.href), readFile(new URL('ffmpeg-core.wasm', url)),
	]);
	return await createCore({ wasmBinary }) as FixtureFfmpeg;
}

async function createFixtures() {
	const ffmpeg = await (core ??= createFixtureFfmpeg());
	const sine = (frequency: number, rate: number) => [
		'-f', 'lavfi', '-i', `sine=frequency=${frequency}:sample_rate=${rate}:duration=0.25`,
	];
	function generate(name: string, args: readonly string[]): File {
		const log: string[] = [];
		ffmpeg.setLogger(({ message }) => { log.push(message); });
		const exitCode = ffmpeg.exec('-hide_banner', '-y', ...args, '-metadata', 'artist=Matroska fixture',
			'-f', 'matroska', name);
		ffmpeg.reset();
		assert.equal(exitCode, 0, log.join('\n'));
		const bytes = Uint8Array.from(ffmpeg.FS.readFile(name));
		ffmpeg.FS.unlink(name);
		assert.ok(Buffer.from(bytes.subarray(0, 64)).includes('matroska'));
		return new File([bytes], name, { type: 'audio/x-matroska' });
	}
	return {
		opus: generate('Opus.mka', [...sine(440, 48_000), '-c:a', 'libopus']),
		mp3: generate('MP3.mka', [...sine(440, 44_100), '-c:a', 'libmp3lame']),
		flac: generate('FLAC.mka', [...sine(440, 96_000), '-c:a', 'flac']),
		aac: generate('AAC.mka', [...sine(440, 44_100), '-c:a', 'aac']),
		vorbis: generate('Vorbis.mka', [...sine(440, 44_100), '-c:a', 'vorbis', '-ac', '2', '-strict', 'experimental']),
		ac3: generate('AC3.mka', [...sine(440, 48_000), '-c:a', 'ac3']),
		defaultPcm: generate('Default PCM.mka', [...sine(440, 44_100), ...sine(880, 96_000),
			'-map', '0:a:0', '-map', '1:a:0', '-c:a:0', 'libmp3lame', '-c:a:1', 'pcm_s24le',
			'-disposition:a:0', '0', '-disposition:a:1', 'default']),
		alternateAc3: generate('Default AC3.mka', [...sine(440, 48_000), ...sine(880, 48_000),
			'-map', '0:a:0', '-map', '1:a:0', '-c:a:0', 'pcm_s24le', '-c:a:1', 'ac3',
			'-disposition:a:0', '0', '-disposition:a:1', 'default']),
	};
}


export async function decodeMatroskaFixtureWithFfmpeg(input: Uint8Array,
	plan: Readonly<{ inputName: string; outputName: string; arguments: readonly string[] }>): Promise<Uint8Array> {
	const ffmpeg = await (core ??= createFixtureFfmpeg());
	const log: string[] = [];
	ffmpeg.setLogger(({ message }) => { log.push(message); });
	ffmpeg.FS.writeFile(plan.inputName, input);
	try {
		assert.equal(ffmpeg.exec(...plan.arguments), 0, log.join('\n'));
		return Uint8Array.from(ffmpeg.FS.readFile(plan.outputName));
	} finally {
		ffmpeg.reset();
		ffmpeg.FS.unlink(plan.inputName);
		try { ffmpeg.FS.unlink(plan.outputName); } catch { /* No output was staged. */ }
	}
}
