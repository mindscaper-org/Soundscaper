/* SPDX-License-Identifier: AGPL-3.0-only */

import { createWriteStream } from 'node:fs';
import { open, rm, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { privateExternalFfmpegEnvironment } from './external-ffmpeg-environment.ts';
import { externalFfmpegExecutablePairFromRuntimeAdmission, externalFfmpegExecutablePairMatches } from './external-ffmpeg-executable-pair-admission.ts';
import type { ExternalFfmpegPreferenceService } from './external-ffmpeg-preference-service.ts';
import { sha256ExternalFfmpegRegularFile, spawnExternalFfmpegProcess, superviseExternalFfmpegProcess } from './external-ffmpeg-process-security.ts';
import { exactOriginalFileIdentity } from './original-file-identity.ts';
import { createPrivateScratchDirectory } from './private-scratch-directory.ts';
import { shouldDetachProcessTree } from './process-tree-termination.ts';

interface ImportOptions {
	readonly scratchRoot: string;
	readonly preferences: Pick<ExternalFfmpegPreferenceService, 'admission' | 'invalidateAdmission'>;
	readonly environment: Readonly<Record<string, string | undefined>>;
}

export interface PreparedCineFormImport {
	readonly path: string;
	readonly displayName: string;
	dispose(): Promise<void>;
}

const MAXIMUM_INPUT_BYTES = 4 * 1024 ** 3;
const MAXIMUM_OUTPUT_BYTES = 2 * 1024 ** 3;
const MAXIMUM_PIXELS = 4096 * 2160;
const MOV_INPUT = ['-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0'] as const;
const PROBE_FIELDS = 'stream=codec_name,codec_type,width,height,pix_fmt,color_transfer,time_base,nb_read_packets';

export function createDesktopCineFormImporter(options: ImportOptions) {
	let active: { owner: object; controller: AbortController; completion: Promise<unknown> } | null = null;
	let disposed = false;
	return Object.freeze({
		async import<Output>(owner: object, path: string, register: (media: PreparedCineFormImport) => Promise<Output>): Promise<Output> {
			if (active || disposed) throw new Error('A CineForm import cannot start right now.');
			const controller = new AbortController();
			const completion = importSelectedCineForm(path, options, controller.signal, register);
			active = { owner, controller, completion };
			try { return await completion; }
			finally { active = null; }
		},
		async revokeOwner(owner: object): Promise<void> {
			if (active?.owner !== owner) return;
			active.controller.abort();
			await active.completion.catch(() => undefined);
		},
		async dispose(): Promise<void> {
			disposed = true;
			active?.controller.abort();
			await active?.completion.catch(() => undefined);
		},
	});
}

async function importSelectedCineForm<Output>(
	path: string, options: ImportOptions, signal: AbortSignal, register: (media: PreparedCineFormImport) => Promise<Output>,
): Promise<Output> {
	const admission = options.preferences.admission();
	const pair = externalFfmpegExecutablePairFromRuntimeAdmission(admission);
	if (!admission || !pair || !admission.capabilities.decoders.includes('cfhd')
		|| !['libx264', 'aac'].every(codec => admission.capabilities.encoders.includes(codec))
		|| !admission.capabilities.muxers.includes('mp4')) {
		throw new Error('CineForm import needs a compatible external FFmpeg. Manage it in Edit > Preferences > General.');
	}
	const digest = (file: string) => sha256ExternalFfmpegRegularFile(file, { notRegularFile: providerChanged });
	const requireCurrentProvider = async (): Promise<void> => {
		signal.throwIfAborted();
		if (options.preferences.admission() !== admission) throw providerChanged();
		if (!await externalFfmpegExecutablePairMatches(pair, digest).catch(() => false)) {
			await options.preferences.invalidateAdmission(admission, 'identity-changed');
			throw providerChanged();
		}
		signal.throwIfAborted();
	};
	const directory = await createPrivateScratchDirectory(options.scratchRoot, 'cineform-');
	const input = join(directory, 'input.mov');
	const output = join(directory, 'output.mp4');
	const dispose = () => rm(directory, { recursive: true, force: true, maxRetries: 2, retryDelay: 25 });
	const run = (binary: string, args: readonly string[], duration: number) => runCineFormProcess(
		binary, args, directory, privateExternalFfmpegEnvironment(options.environment, directory), duration, signal,
	);
	let registered = false;
	try {
		await stageSelectedFile(path, input, signal);
		await requireCurrentProvider();
		const probe = (file: string) => run(pair.ffprobePath, [
			'-v', 'error', ...MOV_INPUT, '-count_packets', '-show_entries', PROBE_FIELDS, '-of', 'json', '-i', file,
		], 120_000);
		const source = admitCineFormImportProbe(await probe(input));
		if (!source.timeBase || !source.packets) throw new Error('CineForm import could not verify the source frame timing.');
		await requireCurrentProvider();
		await run(pair.executablePath, cineFormImportArguments(input, output, source.timeBase), 30 * 60_000);
		const result = await stat(output);
		if (!result.isFile() || result.size < 1 || result.size >= MAXIMUM_OUTPUT_BYTES) {
			throw new RangeError('CineForm import could not produce a complete MP4 within 2 GiB.');
		}
		const streams = readProbeStreams(await probe(output));
		const video = streams.find(stream => stream.codec_type === 'video');
		const audio = streams.filter(stream => stream.codec_type === 'audio');
		if (video?.codec_name !== 'h264' || video.width !== source.width || video.height !== source.height
			|| video.nb_read_packets !== source.packets || audio.length !== Number(source.hasAudio)
			|| (source.hasAudio && audio[0]?.codec_name !== 'aac')) {
			throw new Error('CineForm import could not verify the complete converted picture and audio.');
		}
		await requireCurrentProvider();
		await rm(input);
		signal.throwIfAborted();
		const imported = await register(Object.freeze({ path: output, displayName: `${basename(path, extname(path))}.mp4`, dispose }));
		registered = true;
		return imported;
	} finally {
		if (!registered) await dispose();
	}
}

function providerChanged(): Error {
	return new Error('The configured FFmpeg changed during CineForm import. Rescan it in Edit > Preferences > General.');
}

export function admitCineFormImportProbe(output: string) {
	const streams = readProbeStreams(output);
	const videos = streams.filter(stream => stream.codec_type === 'video');
	const video = videos[0];
	if (videos.length !== 1 || video?.codec_name !== 'cfhd') throw new TypeError('Select a MOV with one CineForm video track.');
	const width = video.width, height = video.height;
	if (!isPositiveInteger(width) || !isPositiveInteger(height) || width % 2 !== 0 || height % 2 !== 0
		|| width > 4096 || height > 4096 || width * height > MAXIMUM_PIXELS
		|| !['yuv422p10le', 'gbrp12le'].includes(String(video.pix_fmt))
		|| ['smpte2084', 'arib-std-b67'].includes(String(video.color_transfer))) {
		throw new RangeError('CineForm import requires even-sized SDR 4:2:2 or RGB video without alpha, up to 4096 × 2160 pixels.');
	}
	return Object.freeze({ width, height, hasAudio: streams.some(stream => stream.codec_type === 'audio'),
		...(typeof video.time_base === 'string' && /^[1-9]\d{0,8}\/[1-9]\d{0,8}$/u.test(video.time_base)
			? { timeBase: video.time_base } : {}),
		...(typeof video.nb_read_packets === 'string' && /^[1-9]\d{0,8}$/u.test(video.nb_read_packets)
			? { packets: video.nb_read_packets } : {}),
	});
}

export function cineFormImportArguments(input: string, output: string, timeBase = '1/90000'): readonly string[] {
	return [
		'-nostdin', '-n', '-v', 'error', '-xerror', ...MOV_INPUT,
		'-threads', '2', '-max_pixels', String(MAXIMUM_PIXELS), '-noautorotate', '-i', input,
		'-map', '0:v:0', '-map', '0:a:0?', '-map_chapters', '-1', '-sn', '-dn',
		'-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', '-preset', 'fast', '-crf', '15',
		'-enc_time_base', timeBase, '-fps_mode', 'passthrough',
		'-c:a', 'aac', '-b:a', '320k', '-movflags', '+faststart',
		'-fs', String(MAXIMUM_OUTPUT_BYTES), '-f', 'mp4', output,
	];
}

function readProbeStreams(output: string): readonly Record<string, unknown>[] {
	const value: unknown = JSON.parse(output);
	if (!isRecord(value) || !Array.isArray(value.streams) || !value.streams.every(isRecord)) {
		throw new TypeError('FFmpeg returned invalid CineForm import metadata.');
	}
	return value.streams;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

async function stageSelectedFile(source: string, target: string, signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();
	const file = await open(source, 'r');
	try {
		const details = await file.stat({ bigint: true });
		if (!details.isFile() || details.size < 1n || details.size > BigInt(MAXIMUM_INPUT_BYTES)) {
			throw new RangeError('CineForm import requires a regular MOV file up to 4 GiB.');
		}
		const identity = exactOriginalFileIdentity(details);
		await pipeline(file.createReadStream({ autoClose: false, end: Number(details.size) - 1 }),
			createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal });
		const after = exactOriginalFileIdentity(await file.stat({ bigint: true }));
		if (!Object.keys(identity).every(key => identity[key as keyof typeof identity] === after[key as keyof typeof after])
			|| (await stat(target)).size !== Number(details.size)) throw new Error('The selected CineForm file changed while being read.');
	} finally { await file.close(); }
}

function runCineFormProcess(
	executable: string, args: readonly string[], directory: string, environment: Readonly<Record<string, string>>,
	maximumDurationMs: number, signal: AbortSignal,
): Promise<string> {
	signal.throwIfAborted();
	const child = spawnExternalFfmpegProcess(executable, args, {
		cwd: directory, env: environment, stdio: ['ignore', 'pipe', 'pipe'], detached: shouldDetachProcessTree(),
	});
	const stdout: Buffer[] = [];
	let outputBytes = 0;
	const operation = superviseExternalFfmpegProcess({
		child, signal, environment, maximumDurationMs, terminationGraceMs: 500, killWaitMs: 500,
		timeout: () => new Error('CineForm import timed out.'), cancelled: () => signal.reason,
		terminated: reason => { throw reason; },
		error: () => { throw new Error('Could not launch the configured FFmpeg for CineForm import.'); },
		close: code => {
			if (code !== 0) throw new Error('FFmpeg could not process the selected CineForm movie.');
			return Buffer.concat(stdout).toString('utf8');
		},
	});
	const collect = (chunk: Buffer, retain: boolean): void => {
		if (!operation.acceptsOutput()) return;
		outputBytes += chunk.byteLength;
		if (outputBytes > 64 * 1024) operation.terminate(new Error('CineForm import exceeded its FFmpeg diagnostic limit.'));
		else if (retain) stdout.push(chunk);
	};
	child.stdout?.on('data', (chunk: Buffer) => collect(chunk, true));
	child.stderr?.on('data', (chunk: Buffer) => collect(chunk, false));
	return operation.completion;
}
