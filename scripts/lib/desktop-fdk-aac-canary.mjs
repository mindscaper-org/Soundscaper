/* SPDX-License-Identifier: AGPL-3.0-only */
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

// The first ADTS access unit from 48 kHz stereo silence encoded by upstream
// FDK 2.0.3 with AOT 29, dual-rate SBR and 32 kbps. ADTS signals an LC mono core.
const HE_AAC_V2 = '//FYQBVCVAFAIoCjZvUgAQAAAAAABKgABvgRClpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWl4=';

export async function smokeDesktopFdkAac(executable, cwd) {
	const timeout = 10_000;
	const frames = 4096;
	for (const [command, coreRate, channels, bitrate, delay, ratio] of [
		['encode', '48000', 2, '160000', 2048, '1'],
		['encode-he', '24000', 2, '48000', 5058, '2'],
		['encode-he', '24000', 1, '32000', 5058, '2'],
	]) {
		await writeFile(join(cwd, 'canary.pcm'), Buffer.alloc(frames * channels * 4));
		const encoded = await run(executable, [command, '48000', String(channels), bitrate, '32768', 'canary.pcm', 'canary.aac'], { cwd, timeout });
		if (encoded.stdout.trim() !== String(delay)) throw new Error('FDK AAC encoder priming canary failed.');
		const decoded = await run(executable, ['decode', coreRate, String(channels), '81920', 'canary.aac', 'decoded.pcm'], { cwd, timeout });
		const pcm = await readFile(join(cwd, 'decoded.pcm'));
		const packetFrames = 1024 * Number(ratio);
		if (decoded.stdout.trim() !== ratio || pcm.length !== Math.ceil((frames + delay) / packetFrames) * packetFrames * channels * 4
			|| !pcm.every(byte => byte === 0)) throw new Error('FDK AAC decoder canary failed.');
	}

	await writeFile(join(cwd, 'canary-ps.aac'), Buffer.from(HE_AAC_V2, 'base64'));
	const refused = await run(executable, ['decode', '24000', '1', '81920', 'canary-ps.aac', 'decoded.pcm'], { cwd, timeout })
		.then(() => false, error => {
			if (error.code !== 3) throw error;
			return true;
		});
	if (!refused || (await readFile(join(cwd, 'decoded.pcm'))).length) {
		throw new Error('FDK AAC accepted an in-band Parametric Stereo extension.');
	}
}
