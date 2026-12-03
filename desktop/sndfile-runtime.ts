/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { readBoundedRegularFile } from './bounded-regular-file.ts';
import { desktopAudioStreamInputBytes, normalizeDesktopAudioTransferPlan,
	type DesktopAudioTransferPlan } from './desktop-audio-stream-contract.ts';
import type { DesktopAudioStreamJob } from './desktop-audio-stream-service.ts';

export const SNDFILE_RUNTIME_DIR = 'sndfile';
export const SNDFILE_VERSION = '1.2.2';
export const SNDFILE_MANIFEST = 'sndfile-manifest.json';
const TOOL_PROTOCOL = 1;
const run = promisify(execFile);
type Identity = Readonly<{ executable: string; sha256: string; byteLength: number }>;

export function readSndfileIdentity(bytes: Uint8Array, runtimeRoot: string, target: string): Identity {
	if (bytes.byteLength > 1024) throw new RangeError('The desktop libsndfile manifest exceeds its bound.');
	const pin: unknown = JSON.parse(new TextDecoder().decode(bytes));
	if (!pin || typeof pin !== 'object' || Object.keys(pin).sort().join() !== 'byteLength,protocol,sha256,target,version') {
		throw new TypeError('The desktop libsndfile manifest is invalid.');
	}
	const { version, protocol, target: pinnedTarget, sha256, byteLength } = pin as Readonly<Record<string, unknown>>;
	if (version !== SNDFILE_VERSION || protocol !== TOOL_PROTOCOL || pinnedTarget !== target
		|| typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(sha256)
		|| typeof byteLength !== 'number' || !Number.isSafeInteger(byteLength)
		|| byteLength < 1 || byteLength > 12 * 1024 * 1024) {
		throw new TypeError('The desktop libsndfile manifest identity is invalid.');
	}
	return Object.freeze({ executable: join(runtimeRoot, SNDFILE_RUNTIME_DIR,
		target.startsWith('win-') ? 'sndfile-tool.exe' : 'sndfile-tool'), sha256, byteLength });
}

export async function verifySndfileExecutable(identity: Identity): Promise<void> {
	const file = await readBoundedRegularFile(identity.executable, identity.byteLength);
	if (file.status !== 'available' || file.bytes.byteLength !== identity.byteLength
		|| createHash('sha256').update(file.bytes).digest('hex') !== identity.sha256) {
		throw new Error('The desktop libsndfile executable failed authentication.');
	}
}

function command(plan: DesktopAudioTransferPlan): readonly string[] | null {
	if ('voxSampleRate' in plan) {
		return ['vox', String(plan.voxSampleRate), String(plan.inputBytes), String(plan.maximumOutputBytes)];
	}
	if ('pcmFormat' in plan) {
		const profile = { wav: '1', aiff: '2', 'g711-alaw': '5', 'g711-mulaw': '6' }[plan.pcmFormat];
		return ['encode', profile, String(plan.sampleRate), String(plan.channelCount), String(plan.bitDepth), '0',
			String(plan.frameCount), String(plan.maximumOutputBytes)];
	}
	if (!('tuple' in plan)) return null;
	const { sampleRate, channelCount, format } = plan.tuple;
	if (format === 'flac' && 'compressionLevel' in plan.tuple.settings && 'bitDepth' in plan.tuple.settings
		&& plan.tuple.settings.bitDepth === 24 && plan.tuple.settings.compressionLevel <= 8) {
		return ['encode', '3', String(sampleRate), String(channelCount), '24',
			String(plan.tuple.settings.compressionLevel), String(plan.frameCount), String(plan.maximumOutputBytes)];
	}
	if (format === 'ogg-vorbis' && 'quality' in plan.tuple.settings && channelCount <= 2) {
		return ['encode', '4', String(sampleRate), String(channelCount), '0',
			String(plan.tuple.settings.quality), String(plan.frameCount), String(plan.maximumOutputBytes)];
	}
	if (format === 'opus' && 'vbrMode' in plan.tuple.settings && plan.tuple.settings.vbrMode === 1
		&& sampleRate === 48_000 && channelCount <= 2) {
		return ['encode', '7', String(sampleRate), String(channelCount), '0',
			String(plan.tuple.settings.bitrateKbps), String(plan.frameCount), String(plan.maximumOutputBytes)];
	}
	return null;
}

type SndfileRuntime = Readonly<{
	execute(job: DesktopAudioStreamJob, signal: AbortSignal): Promise<number | null>;
}>;

export async function loadSndfileRuntime(options: Readonly<{
	target: string; desktopRoot: string; runtimeRoot: string;
}>): Promise<SndfileRuntime | null> {
	const manifest = await readBoundedRegularFile(join(options.desktopRoot, SNDFILE_MANIFEST), 1024);
	if (manifest.status === 'unavailable' && manifest.reason === 'missing') return null;
	if (manifest.status !== 'available') throw new Error('The desktop libsndfile manifest cannot be read.');
	const identity = readSndfileIdentity(manifest.bytes, options.runtimeRoot, options.target);
	await verifySndfileExecutable(identity);
	return Object.freeze({
		async execute(job: DesktopAudioStreamJob, signal: AbortSignal): Promise<number | null> {
			const plan = normalizeDesktopAudioTransferPlan(job.plan);
			const argumentsForTool = command(plan);
			if (!argumentsForTool) return null;
			const cwd = dirname(job.inputPath);
			if (job.inputPath !== join(cwd, 'input.pcm') || job.outputPath !== join(cwd, 'output.audio')) {
				throw new TypeError('The desktop libsndfile job scratch paths are invalid.');
			}
			const input = await lstat(job.inputPath);
			if (!input.isFile() || input.size !== desktopAudioStreamInputBytes(plan)) {
				throw new Error('The desktop libsndfile scratch input changed.');
			}
			const hash = createHash('sha256');
			for await (const bytes of createReadStream(job.inputPath, { signal })) hash.update(bytes as Buffer);
			if (hash.digest('hex') !== job.inputSha256) throw new Error('The desktop libsndfile input digest changed.');

			await verifySndfileExecutable(identity);
			signal.throwIfAborted();
			const execution = run(identity.executable, argumentsForTool, {
				cwd, signal, maxBuffer: 4096, timeout: 3_600_000, killSignal: 'SIGKILL', windowsHide: true,
				env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
			});
			const closed = new Promise<void>(resolve => { execution.child.once('close', () => { resolve(); }); });
			try {
				await execution;
			} catch (error) {
				await closed;
				signal.throwIfAborted();
				await verifySndfileExecutable(identity);
				if ('tuple' in plan && error instanceof Error && 'code' in error && error.code === 3) {
					await unlink(job.outputPath);
					return null;
				}
				throw new Error('The desktop libsndfile codec failed.', { cause: error });
			}
			await verifySndfileExecutable(identity);
			signal.throwIfAborted();
			const output = await lstat(job.outputPath);
			if (!output.isFile() || output.size < 1 || output.size > plan.maximumOutputBytes
				|| ('voxSampleRate' in plan || 'pcmFormat' in plan) && output.size !== plan.maximumOutputBytes) {
				throw new Error('The desktop libsndfile scratch output is invalid.');
			}
			return output.size;
		},
	});
}
