/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { readBoundedRegularFile } from './bounded-regular-file.ts';
import type { DesktopAudioCodecProviderExecutionResult, DesktopAudioCodecProviderRuntime } from './desktop-audio-codec-broker.ts';
import { DesktopCodecOperationQueue } from './desktop-codec-operation-queue.ts';
import { privateExternalFfmpegEnvironment } from './external-ffmpeg-environment.ts';
import { sha256ExternalFfmpegRegularFile } from './external-ffmpeg-process-security.ts';
import { assertFiniteFloat32Pcm } from './finite-float32-pcm.ts';
import { withOwnedPrivateScratchInput } from './private-scratch-directory.ts';

const launch = promisify(execFile);
const CORE_RATE = 12_800;
const SUPERFRAME_BYTES = 1024 * Float32Array.BYTES_PER_ELEMENT;
const UNSUPPORTED = Object.freeze({ disposition: 'unsupported', reason: 'The local Rust decoder only admits raw AMR-WB+ core audio.' } as const);
const SUPPORTED = Object.freeze({ disposition: 'supported', reason: null } as const);

export async function loadWbPlusCoreRuntime(options: Readonly<{
	readonly executable: string;
	readonly scratchRoot: string;
}>): Promise<DesktopAudioCodecProviderRuntime | null> {
	const { executable, scratchRoot } = options;
	if (!isAbsolute(executable) || executable.includes('\0')) return null;
	const digest = await executableDigest(executable).catch(() => null);
	if (digest === null) return null;
	const queue = new DesktopCodecOperationQueue(1);
	const runtime: DesktopAudioCodecProviderRuntime = {
		provider: {
			kind: 'bundled', id: 'local-wbplusrust-core', implementation: 'wbplusrust-core',
			version: '0.1.0', capabilityGeneration: `wbplusrust-${digest}`,
			preflight: (operation) => Promise.resolve(operation.direction === 'decode'
				&& operation.mediaKind === 'audio' && operation.codec === 'amr-wbplus-core'
				&& (operation.sampleRate === null || operation.sampleRate === CORE_RATE)
				&& (operation.channelCount === null || operation.channelCount === 1) ? SUPPORTED : UNSUPPORTED),
		},
		measureDecodeOutput: true,
		async execute(request, { signal }): Promise<DesktopAudioCodecProviderExecutionResult> {
			if (request.operation !== 'audio-decode' || request.format !== 'amr-wbplus-core') {
				return failed('unavailable', UNSUPPORTED.reason);
			}
			return queue.run(() => withOwnedPrivateScratchInput<DesktopAudioCodecProviderExecutionResult>({
				root: scratchRoot, prefix: 'wbplus-', input: request.input, inputFileName: 'input.wb+',
				async run({ inputPath, directory }) {
					if (await executableDigest(executable).catch(() => null) !== digest) {
						return failed('security-failed', 'The local AMR-WB+ decoder changed after activation.');
					}
					const outputPath = join(directory, 'audio.f32le');
					try {
						await runDecoder(executable, [inputPath, outputPath, String(request.maximumOutputBytes)], directory, signal);
					} catch (error) {
						if (signal?.aborted) return failed('cancelled', 'AMR-WB+ import was cancelled.');
						return failed('process-failed', decoderError(error));
					}
					if (signal?.aborted) return failed('cancelled', 'AMR-WB+ import was cancelled.');
					if (await executableDigest(executable).catch(() => null) !== digest) {
						return failed('security-failed', 'The local AMR-WB+ decoder changed during import.');
					}
					const output = await readBoundedRegularFile(outputPath, request.maximumOutputBytes, { signal });
					if (output.status !== 'available' || output.bytes.byteLength % SUPERFRAME_BYTES !== 0) {
						return failed('result-failed', 'The AMR-WB+ decoder returned invalid PCM.');
					}
					try {
						assertFiniteFloat32Pcm(output.bytes, () => new Error('The AMR-WB+ PCM contains nonfinite samples.'));
					} catch {
						return failed('result-failed', 'The AMR-WB+ PCM contains nonfinite samples.');
					}
					return Object.freeze({ status: 'executed', output: output.bytes, decodedGeometry: Object.freeze({
						sampleRate: CORE_RATE, channelCount: 1, frameCount: output.bytes.byteLength / Float32Array.BYTES_PER_ELEMENT,
					}) });
				},
				failed: () => signal?.aborted ? failed('cancelled', 'AMR-WB+ import was cancelled.')
					: failed('execution-failed', 'The local AMR-WB+ decode failed.'),
				cleanupFailed: () => failed('execution-failed', 'Could not remove the AMR-WB+ decoder scratch files.'),
			}), { signal, refused: reason => failed(reason === 'busy' ? 'unavailable' : 'cancelled', `AMR-WB+ import is ${reason}.`) });
		},
	};
	return Object.freeze({ ...runtime, provider: Object.freeze(runtime.provider) });
}

async function runDecoder(executable: string, args: readonly string[], directory: string, signal?: AbortSignal): Promise<void> {
	signal?.throwIfAborted();
	const execution = launch(executable, ['decode-core-pcm', ...args], {
		cwd: directory, windowsHide: true, signal, timeout: 30_000, killSignal: 'SIGKILL',
		maxBuffer: 8_192,
		// Node otherwise copies its coverage directory into an explicit child environment.
		env: { ...privateExternalFfmpegEnvironment(process.env, directory), NODE_V8_COVERAGE: undefined },
	});
	const closed = new Promise<void>(resolve => { execution.child.once('close', () => { resolve(); }); });
	try { await execution; }
	finally { await closed; }
}

async function executableDigest(path: string): Promise<string> {
	await access(path, fsConstants.X_OK);
	return await sha256ExternalFfmpegRegularFile(path, { notRegularFile: () => new Error('The local decoder is not a regular file.') });
}

function failed(
	reason: Extract<DesktopAudioCodecProviderExecutionResult, { status: 'failed' }>['reason'], detail: string,
): DesktopAudioCodecProviderExecutionResult {
	return Object.freeze({ status: 'failed', reason, detail });
}

function decoderError(error: unknown): string {
	const stderr = error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string'
		? error.stderr : '';
	if (stderr.includes('output bound')) return 'AMR-WB+ PCM exceeds the admitted output bound.';
	if (stderr.includes('stereo synthesis')) return 'The local AMR-WB+ decoder only imports mono files.';
	if (stderr.includes('nominal clock')) return 'The local AMR-WB+ decoder requires the nominal internal clock.';
	return 'The local AMR-WB+ decoder could not read this raw file.';
}
