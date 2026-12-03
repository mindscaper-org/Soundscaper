/* SPDX-License-Identifier: AGPL-3.0-only */
import { applyMediaChannelMapping, normalizeMediaExportSettings, type MediaChannelMapping } from './media-export.js';
import { inspectWavBlobPcm, streamWavBlobPcm } from './wav-import.js';
import { writeInterleavedFloat32Pcm } from './interleaved-float32-pcm.ts';
import type { WavPcmDescriptor } from './wav-pcm-chunk-reader.ts';
import { LARGE_AUDIO_DURATION_SECONDS, LARGE_AUDIO_FILE_BYTES, LARGE_AUDIO_PCM_CHUNK_FRAMES } from './large-audio-policy.ts';
import { openBrowserAudioEncodeStreamSession, type BrowserAudioEncodeStreamSession } from './browser-audio-encode-stream-client.ts';
import { createTemporaryFileSink, type TemporaryFileSink } from './controller/export/temporary-export.ts';
import type { BrowserAudioFileFormat } from './browser-audio-export-capabilities.ts';
import { isAmrFormat } from './amr/amr-profile.ts';
import { normalizeAmrExportBitrate } from './amr/amr-export.ts';
import { isLegacyAudioFileFormat, legacyAudioFileEncoderFormat } from './legacy-audio/legacy-audio-export.ts';
import { validateLegacyAudioExportProfile } from './legacy-audio/legacy-audio-profile.ts';
import type { BrowserAudioCodecRuntimeSettings } from './browser-audio-codec-runtime-settings.ts';
import { embedBrowserAudioChapters } from './browser-audio-embedded-chapters.ts';
import type { BrowserAudioEncodeStreamRequest } from './browser-audio-encode-stream-session.ts';
import { validateWmaExportProfile } from './wma/wma-export-profile.ts';
import { validateProfile } from './browser-dedicated-audio-profiles.ts';
import { mp3CodecRateSettings, opusCodecRateSettings } from './media-export.js';
import { streamFfmpegOutputFile, type FfmpegOutputSink } from './ffmpeg-output-stream.ts';
import { validateStreamedAudioOutput } from './browser-streamed-audio-output-validation.ts';
import type { SndfilePcmTransfer } from './desktop-sndfile-pcm-transfer.ts';
import { confirmFileSizeWarning } from './controller/shared/file-size-warning.ts';

interface StreamMedia {
	readonly channelCount: number;
	readonly sampleRate: number;
	readonly channelMapping: MediaChannelMapping;
	readonly extension: string;
	readonly mimeType: string;
	readonly metadata: Readonly<Record<string, string>>;
	readonly compressionLevel?: number;
	readonly quality?: number;
	readonly bitRate?: number;
}
interface StreamEncodeDependencies {
	readonly encodeNativeG711?: (transfer: SndfilePcmTransfer) => Promise<boolean>;
	readonly openSession?: (request: BrowserAudioEncodeStreamRequest, options: Readonly<{ signal?: AbortSignal }>) => Promise<BrowserAudioEncodeStreamSession>;
	readonly createSink?: () => Promise<TemporaryFileSink>;
	readonly validateOutput?: typeof validateStreamedAudioOutput;
}

export function assertStreamedBrowserCodecInput(format: BrowserAudioFileFormat, media: StreamMedia, frames: number): void {
	if (!Number.isSafeInteger(frames) || frames < 1 || frames > media.sampleRate * LARGE_AUDIO_DURATION_SECONDS) {
		throw new RangeError('The streamed audio export exceeds the one-hour duration limit.');
	}
	if (format === 'wma') validateWmaExportProfile(media.sampleRate, media.channelCount, media.bitRate!);
	else if (isAmrFormat(format)) {
		if (media.channelCount !== 1) throw new RangeError('AMR export requires a single channel.');
		normalizeAmrExportBitrate(format, media.sampleRate, media.bitRate);
	} else if (format === 'ac3') {
		validateLegacyAudioExportProfile(format, media.sampleRate, media.channelCount, media.bitRate!);
	} else if (isLegacyAudioFileFormat(format)) {
		validateLegacyAudioExportProfile(legacyAudioFileEncoderFormat(format), media.sampleRate, media.channelCount, media.bitRate!);
	}
	else if (format !== 'aac-m4a') {
		validateProfile(format, { frameCount: Math.min(frames, LARGE_AUDIO_PCM_CHUNK_FRAMES), ...media }, codecSettings(format, media));
	}
}

/** Read, map, encode and stage one packet at a time, preserving the final file's storage owner. */
export async function encodeBrowserAudioFileStreamed(
	file: Blob,
	format: BrowserAudioFileFormat,
	settings: BrowserAudioCodecRuntimeSettings,
	capabilities: unknown,
	dependencies: StreamEncodeDependencies = {},
) {
	const signal = settings.signal;
	const assertCurrent = (): void => {
		if (signal?.aborted) throw signal.reason ?? new DOMException('The audio export was cancelled.', 'AbortError');
		settings.assertCurrent?.();
	};
	assertCurrent();
	const descriptor = await inspectWavBlobPcm(file, signal ? { signal } : {}) as WavPcmDescriptor;
	assertCurrent();
	if (settings.frameCount !== undefined && settings.frameCount !== descriptor.frameCount) {
		throw new RangeError('The staged WAV frame count does not match its codec plan.');
	}
	if (settings.inputChannelCount !== undefined && settings.inputChannelCount !== descriptor.channelCount) {
		throw new RangeError('The staged WAV channel count does not match its codec plan.');
	}
	const media = normalizeMediaExportSettings(format, {
		...settings, capabilities, inputChannelCount: descriptor.channelCount,
		sampleRate: settings.sampleRate ?? descriptor.sampleRate,
	}) as StreamMedia;
	if (media.sampleRate !== descriptor.sampleRate) throw new RangeError('The staged WAV must already have the requested export sample rate.');
	if (settings.channelCount !== undefined && settings.channelCount !== media.channelCount) {
		throw new RangeError('The mapped WAV output channel count does not match its codec plan.');
	}
	assertStreamedBrowserCodecInput(format, media, descriptor.frameCount);
	const mapping = media.channelMapping;
	const preserve = mapping.inputChannelCount === mapping.outputChannelCount && mapping.channels.every(({ inputs }, index) =>
		inputs.length === 1 && inputs[0]?.channel === index && inputs[0].gain === 1);
	let maximum = settings.maximumOutputBytes ?? LARGE_AUDIO_FILE_BYTES;
	if (!Number.isSafeInteger(maximum) || maximum < 1) throw new RangeError('The audio export file-byte warning threshold is invalid.');
	const sink = await (dependencies.createSink ?? defaultSink)();
	if (!sink.persistent) maximum = Math.min(maximum, 96 * 1024 ** 2);
	let byteLength = 0;
	let session: BrowserAudioEncodeStreamSession | null = null;
	const write = async (bytes: Uint8Array): Promise<void> => {
		assertCurrent();
		if (!Number.isSafeInteger(byteLength + bytes.byteLength)) throw new RangeError('The encoded audio export exceeds the supported byte count.');
		if (bytes.byteLength > maximum - byteLength) {
			await confirmFileSizeWarning(byteLength + bytes.byteLength, maximum, 'Compressed audio export', { ...settings, assertCurrent });
			maximum = Number.MAX_SAFE_INTEGER;
		}
		if (bytes.byteLength) await sink.write(bytes);
		byteLength += bytes.byteLength;
		assertCurrent();
	};
	const readPcm = async (accept: (bytes: Uint8Array<ArrayBuffer>, frames: number, offset: number) => Promise<void>): Promise<void> => {
		await streamWavBlobPcm(file, {
			descriptor, chunkFrames: LARGE_AUDIO_PCM_CHUNK_FRAMES, ...(signal ? { signal } : {}),
			async onChunk(packet: readonly Float32Array[], details: Readonly<{ frames: number; frameOffset: number }>) {
				assertCurrent();
				const channels = preserve ? packet : applyMediaChannelMapping(packet, mapping) as readonly Float32Array[];
				if (channels.length !== media.channelCount) throw new RangeError('The streamed channel mapping changed its geometry.');
				const bytes = new Uint8Array(details.frames * channels.length * 4);
				writeInterleavedFloat32Pcm(bytes, channels, {
					frameCount: details.frames, nonFinite: 'zero',
				});
				await accept(bytes, details.frames, details.frameOffset);
				settings.onProgress?.((details.frameOffset + details.frames) / descriptor.frameCount);
				assertCurrent();
			},
		});
	};
	try {
		assertCurrent();
		settings.onProgress?.(0);
		assertCurrent();
		if (format === 'aac-m4a') {
			const { encodeBrowserAacStreamed } = await import('./browser-webcodecs-aac-stream.ts');
			assertCurrent();
			await encodeBrowserAacStreamed({
				...media, frameCount: descriptor.frameCount, bitrate: media.bitRate! * 1000,
				readPcm, write, ...(signal ? { signal } : {}),
			});
		} else if (!await dependencies.encodeNativeG711?.({
			frameCount: descriptor.frameCount, sampleRate: media.sampleRate, channelCount: media.channelCount,
			readPcm, write, assertCurrent, ...(signal ? { signal } : {}),
		})) {
			session = await (dependencies.openSession ?? openBrowserAudioEncodeStreamSession)({
				format, frameCount: descriptor.frameCount, channelCount: media.channelCount, sampleRate: media.sampleRate,
				settings: codecSettings(format, media),
			}, signal ? { signal } : {});
			const active = session;
			assertCurrent();
			await readPcm(async (bytes, frames) => write(await active.write(bytes, frames)));
			const final = await active.finish();
			session = null;
			active.close();
			await write(final.bytes);
			if (final.prefixPatch.byteLength) {
				if (final.prefixPatch.byteLength > byteLength) throw new RangeError('The codec header patch exceeds the encoded file.');
				await sink.writeAt(0, final.prefixPatch);
			}
		}
		assertCurrent();
		const blob = await sink.close(media.mimeType);
		if (blob.size !== byteLength) throw new Error('The encoded file size does not match its streamed writes.');
		await (dependencies.validateOutput ?? validateStreamedAudioOutput)(blob, {
			format, frameCount: descriptor.frameCount, channelCount: media.channelCount, sampleRate: media.sampleRate,
			...(isLegacyAudioFileFormat(format) || isAmrFormat(format) ? { settings: codecSettings(format, media) } : {}),
			...(signal ? { signal } : {}),
		});
		assertCurrent();
		const delivered = await embedBrowserAudioChapters(blob, format, settings, media.sampleRate, maximum);
		assertCurrent();
		return Object.freeze({ blob: delivered, bytes: new Uint8Array(new ArrayBuffer(0)), extension: `.${media.extension}`, mimeType: media.mimeType, cleanup: () => sink.remove() });
	} catch (error) {
		const failures = [error];
		try { session?.close(); }
		catch (closeError) { failures.push(closeError); }
		try { await sink.abort(); }
		catch (cleanupError) { failures.push(cleanupError); }
		if (failures.length > 1) throw new AggregateError(failures, 'Audio export and resource cleanup did not both complete.', { cause: error });
		throw error;
	}
}

function codecSettings(format: Exclude<BrowserAudioFileFormat, 'aac-m4a'>, media: StreamMedia): Readonly<Record<string, number>> {
	if (format === 'mp3') return mp3CodecRateSettings(media);
	if (format === 'opus') return opusCodecRateSettings(media);
	if (format === 'flac' || format === 'wavpack') return { compressionLevel: media.compressionLevel! };
	if (format === 'ogg-vorbis') return { quality: media.quality! };
	return { bitrateKbps: media.bitRate! };
}
function defaultSink(): Promise<TemporaryFileSink> {
	return createTemporaryFileSink(`encoded-audio-${crypto.randomUUID()}.tmp`, {
		temporaryExportClosed: 'The audio export file is closed.', largeStemsStorageRequired: 'Large exports require file storage.', stemArchiveClosed: 'The archive is closed.',
	});
}

export async function streamBrowserAudioEncodedResult<Output>(
	encoded: Readonly<{ blob?: Blob; bytes: Uint8Array; extension: string; mimeType: string; cleanup?: () => Promise<void> }>,
	sink: FfmpegOutputSink<Output>, settings: BrowserAudioCodecRuntimeSettings,
) {
	let result: Awaited<ReturnType<typeof streamFfmpegOutputFile<Output>>>;
	try {
		result = await streamFfmpegOutputFile({
			async statFile() { return { size: encoded.blob?.size ?? encoded.bytes.byteLength }; },
			async readFileRange(_path, offset, maximumBytes) {
				return encoded.blob ? new Uint8Array(await encoded.blob.slice(offset, offset + maximumBytes).arrayBuffer())
					: encoded.bytes.slice(offset, offset + maximumBytes);
			},
		}, 'audio-encoded-file', sink, {
			...(settings.signal ? { signal: settings.signal } : {}),
			...(settings.assertCurrent ? { assertCurrent: settings.assertCurrent } : {}),
			...(settings.maximumOutputChunkBytes ? { maximumChunkBytes: settings.maximumOutputChunkBytes } : {}),
		});
	} catch (error) {
		try { await encoded.cleanup?.(); }
		catch (cleanupError) { throw cleanupFailure(error, cleanupError); }
		throw error;
	}
	await encoded.cleanup?.();
	return Object.freeze({ ...result, extension: encoded.extension, mimeType: encoded.mimeType });
}

function cleanupFailure(primary: unknown, cleanup: unknown): AggregateError {
	return new AggregateError([primary, cleanup], 'Audio export failed and its staged file could not be removed.', { cause: primary });
}
