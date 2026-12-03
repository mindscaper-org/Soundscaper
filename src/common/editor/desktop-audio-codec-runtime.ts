/* SPDX-License-Identifier: AGPL-3.0-only */

import { isAmrFormat } from './amr/amr-profile.ts';
import { isLegacyAudioFileFormat } from './legacy-audio/legacy-audio-export.ts';
import { encodeDesktopAudioSettings } from './desktop-audio-encode-settings.ts';
import { inspectEncodedAudioSampleRate } from './audio-file-metadata.js';
/** Renderer adapter for the pathless, main-owned desktop audio codec bridge. */
import {
	DESKTOP_AUDIO_CODEC_FORMATS,
	DESKTOP_AUDIO_CODEC_IPC_MAXIMUM_ACTIVE_INPUT_BYTES,
	DESKTOP_AUDIO_CODEC_OUTPUT_LIMIT_BYTES,
	normalizeDesktopAudioCodecRequest, normalizeDesktopAudioCodecResult,
	type DesktopAudioCodecFormat, type DesktopAudioCodecRequest, type DesktopAudioCodecResult,
} from '../../../desktop/desktop-audio-codec-operation-contract.ts';
import { identifyDesktopAudioInput } from './desktop-audio-input-format.ts';
import {
	normalizeDesktopAudioCodecCapabilityQuery, normalizeDesktopAudioCodecCapabilityResult, type DesktopAudioCodecCapabilityQuery,
	type DesktopAudioCodecCapabilityResult, type DesktopAudioCodecCapabilityTuple,
} from '../../../desktop/desktop-audio-codec-capability-contract.ts';
import {
	createDesktopAudioCodecCapabilityQuery, desktopAudioCodecCapabilityReason,
	desktopAudioCodecMediaExportCapabilities, queryDesktopAudioCodecCapability,
	type DesktopAudioCodecCapabilities,
} from './desktop-audio-codec-capabilities.ts';
import {
	assertDesktopAudioCodecResultCorrelation, projectDesktopAudioDecodeResult,
	type DesktopAudioCodecDecodedResult,
} from './desktop-audio-codec-result.ts';
import { canonicalMediaExportFormat } from './media-export.js';
import {
	FFMPEG_OUTPUT_STREAM_MAXIMUM_CHUNK_BYTES, abortFfmpegOutputSink,
	assertFfmpegOutputReady, streamFfmpegOutputFile, type FfmpegOutputSink,
} from './ffmpeg-output-stream.ts';
import type { DesktopPcmStreamGeometry, PreparedDesktopPcmStream } from './desktop-audio-pcm-stream.ts';
import type { DesktopAudioStreamCommandBridge } from './desktop-audio-stream-encoder.ts';
import { DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER } from './desktop-main-audio-codec-runtime-marker.ts';
import type { FileSizeWarningOptions } from './controller/shared/file-size-warning.ts';
import type { StreamedAudioImportSession } from './browser-streamed-audio-import.ts';
import type { EmbeddedExportChapter } from './export-embedded-chapters.ts';
export interface DesktopAudioCodecRendererBridge {
	capabilities(query: DesktopAudioCodecCapabilityQuery): unknown | Promise<unknown>;
	execute(request: DesktopAudioCodecRequest): unknown | Promise<unknown>;
	cancel(requestId: string): unknown | Promise<unknown>;
	stream?: DesktopAudioStreamCommandBridge;
}
type DesktopAudioCodecLegacyRendererBridge = Pick<DesktopAudioCodecRendererBridge, 'execute' | 'cancel'>;
export interface DesktopAudioCodecRuntimeSettings extends FileSizeWarningOptions {
	readonly format?: string; readonly backend?: string; readonly extension?: string; readonly mimeType?: string;
	readonly capabilities?: unknown; readonly sampleRate?: number; readonly inputChannelCount?: number; readonly channelCount?: number;
	readonly channelMapping?: unknown;
	readonly sampleFormat?: string; readonly bitDepth?: number;
	readonly floatingPoint?: boolean;
	readonly dither?: unknown;
	readonly metadata?: Readonly<Record<string, unknown>>;
	readonly embeddedChapters?: readonly EmbeddedExportChapter[];
	readonly compressionLevel?: number; readonly quality?: number; readonly bitRate?: number;
	readonly bitRateMode?: string; readonly bitRatePreset?: number; readonly vbrQuality?: number;
	readonly averageBitRate?: number; readonly vbrMode?: string;
	readonly applyDither?: boolean;
	readonly requireBundledAac?: boolean;
	readonly maximumOutputBytes?: number; readonly maximumOutputChunkBytes?: number;
	readonly signal?: AbortSignal;
	readonly assertCurrent?: () => void; readonly onProgress?: (value: number) => void;
}

export interface DesktopAudioCodecEncodedResult {
	readonly bytes: Uint8Array | null; readonly blob?: Blob; readonly extension: string; readonly mimeType: string;
	readonly cleanup?: () => Promise<void>;
}

export type { DesktopAudioCodecDecodedResult } from './desktop-audio-codec-result.ts';

export interface DesktopAudioCodecStreamResult<Output> {
	readonly output: Output; readonly byteLength: number; readonly chunkCount: number;
	readonly extension: string; readonly mimeType: string;
}

export interface DesktopAudioCodecRuntime {
	load(): Promise<DesktopAudioCodecRuntime>;
	encode(wav: Blob | ArrayBuffer | ArrayBufferView, format: string,
		settings?: DesktopAudioCodecRuntimeSettings): Promise<DesktopAudioCodecEncodedResult>;
	encodeFile(file: Blob, format: string,
		settings?: DesktopAudioCodecRuntimeSettings): Promise<DesktopAudioCodecEncodedResult>;
	encodeFileToSink<Output>(
		file: Blob, format: string, sink: FfmpegOutputSink<Output>, settings?: DesktopAudioCodecRuntimeSettings,
	): Promise<DesktopAudioCodecStreamResult<Output>>;
	preparePcmStream(geometry: DesktopPcmStreamGeometry, format: string, settings?: DesktopAudioCodecRuntimeSettings): Promise<PreparedDesktopPcmStream | null>;
	openWmaImport?(file: Blob, signal?: AbortSignal): Promise<StreamedAudioImportSession>;
	decode(file: Blob | ArrayBuffer | ArrayBufferView,
		settings?: DesktopAudioCodecRuntimeSettings): Promise<DesktopAudioCodecDecodedResult>;
	encodeVideo(...arguments_: unknown[]): Promise<never>;
	encodeVideoToSink(...arguments_: unknown[]): Promise<never>;
	probeVideoTiming(...arguments_: unknown[]): Promise<never>;
	conformVideoToCfr(...arguments_: unknown[]): Promise<never>;
	runVideoKeyframeEncoderOperation(...arguments_: unknown[]): Promise<never>;
	runTrimMediaOperation(...arguments_: unknown[]): Promise<never>;
	runProxyMediaOperation(...arguments_: unknown[]): Promise<never>;
	dispose(): void; capabilities(): DesktopAudioCodecCapabilities;
	desktopAudioCodecCapabilities(query: DesktopAudioCodecCapabilityQuery): Promise<DesktopAudioCodecCapabilityResult>;
	readonly [DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER]: true;
}

export interface NormalizedMediaSettings {
	readonly extension: string; readonly mimeType: string; readonly sampleRate: number;
	readonly inputChannelCount: number; readonly channelCount: number;
	readonly channelMapping: unknown;
	readonly bitDepth: number | null;
	readonly compressionLevel?: number; readonly quality?: number; readonly bitRate?: number;
	readonly metadata: Readonly<Record<string, unknown>>;
	readonly embeddedChapters?: readonly EmbeddedExportChapter[];
}

interface ActiveRequest { cancel(reason: unknown): void; }

const FORMATS = new Set<string>(DESKTOP_AUDIO_CODEC_FORMATS);
const ENCODE_SETTING_FIELDS = new Set<string>([
	'format', 'backend', 'extension', 'mimeType', 'capabilities', 'sampleRate',
	'inputChannelCount', 'channelCount', 'channelMapping',
	'bitRateMode', 'bitRatePreset', 'vbrQuality', 'averageBitRate', 'vbrMode',
	'sampleFormat', 'bitDepth', 'floatingPoint', 'dither', 'metadata', 'embeddedChapters',
	'compressionLevel', 'quality', 'bitRate', 'applyDither', 'requireBundledAac', 'maximumOutputBytes',
	'maximumOutputChunkBytes', 'signal', 'assertCurrent', 'onProgress', 'confirmFileSizeWarning',
]);
const DECODE_SETTING_FIELDS = new Set<string>([
	'format', 'sampleRate', 'channelCount', 'maximumOutputBytes', 'signal',
]);
const DEFAULT_CAPABILITY_QUERY = createDesktopAudioCodecCapabilityQuery({ sampleRate: 48_000, channelCount: 2 });
const CAPABILITIES = desktopAudioCodecMediaExportCapabilities(null, DEFAULT_CAPABILITY_QUERY);

export class DesktopAudioCodecRuntimeDisposedError extends Error {
	readonly code = 'DESKTOP_AUDIO_CODEC_RUNTIME_DISPOSED';
	constructor() { super('The desktop audio codec runtime was disposed.'); this.name = 'DesktopAudioCodecRuntimeDisposedError'; }
}
export class DesktopAudioCodecRuntimeUnsupportedError extends Error {
	readonly code = 'DESKTOP_AUDIO_CODEC_RUNTIME_UNSUPPORTED';
	constructor(message: string) { super(message); this.name = 'DesktopAudioCodecRuntimeUnsupportedError'; }
}

export function createDesktopAudioCodecRuntime(bridgeValue: DesktopAudioCodecRendererBridge | DesktopAudioCodecLegacyRendererBridge,
	options: Pick<FileSizeWarningOptions, 'confirmFileSizeWarning'> = {},
): DesktopAudioCodecRuntime {
	const bridge = rendererBridge(bridgeValue);
	const active = new Map<string, ActiveRequest>();
	let disposed = false;

	const rejectVideo = (): Promise<never> => Promise.reject(new DesktopAudioCodecRuntimeUnsupportedError(
		'Desktop video operations are not admitted by the audio codec bridge.',
	));

	const runtime: DesktopAudioCodecRuntime = Object.freeze({
		async load(): Promise<DesktopAudioCodecRuntime> {
			assertActive();
			return runtime;
		},
		async encode(wav: Blob | ArrayBuffer | ArrayBufferView, formatValue: string,
			settingsValue: DesktopAudioCodecRuntimeSettings = {}): Promise<DesktopAudioCodecEncodedResult> {
			return encodeStagedWav(wavBlob(wav), formatValue, settingsValue);
		},
		async encodeFile(file: Blob, formatValue: string,
			settingsValue: DesktopAudioCodecRuntimeSettings = {}): Promise<DesktopAudioCodecEncodedResult> {
			if (!(file instanceof Blob)) throw new TypeError('Expected a staged WAV Blob.');
			return encodeStagedWav(file, formatValue, settingsValue);
		},
		async encodeFileToSink<Output>(file: Blob, formatValue: string, sink: FfmpegOutputSink<Output>,
			settingsValue: DesktopAudioCodecRuntimeSettings = {},
		): Promise<DesktopAudioCodecStreamResult<Output>> {
			let streamOwnsFailure = false;
			const settings = withWarningDefault(settingsRecord(settingsValue, ENCODE_SETTING_FIELDS, 'encode'));
			try {
				assertFfmpegOutputReady(settings);
				if (isLegacyAudioFileFormat(canonicalMediaExportFormat(formatValue))) {
					const { streamBrowserAudioEncodedResult } = await import('./browser-audio-streamed-encode.ts');
					const encoded = await encodeStagedWav(file, formatValue, settings);
					if (!encoded.bytes) throw new Error('The bundled audio result is missing its byte view.');
					streamOwnsFailure = true;
					return await streamBrowserAudioEncodedResult({ ...encoded, bytes: encoded.bytes }, sink, settings);
				}
				const streamedRequest = bridge.stream ? await (await import('./desktop-audio-stream-request.ts')).buildDesktopAudioStreamRequest(file, desktopFormat(formatValue), settings, bridge.capabilities) : null;
				if (streamedRequest) {
					const encoder = await import('./desktop-audio-stream-encoder.ts'); assertActive(); streamOwnsFailure = true;
					return await encoder.withDesktopAudioStreamOwnership(streamedRequest, mintRequestId(active), active,
						(request) => encoder.encodeDesktopAudioStreamToSink(request, bridge.stream!, sink));
				}
				const encoded = await encodeStagedWav(file, formatValue, settings);
				if (!encoded.bytes) throw new Error('A short desktop codec result requires owned bytes.');
				const encodedBytes = encoded.bytes;
				assertFfmpegOutputReady(settings);
				streamOwnsFailure = true;
				const streamed = await streamFfmpegOutputFile({
					async statFile() { return { size: encodedBytes.byteLength }; },
					async readFileRange(_name, offset, maximumBytes) {
						return encodedBytes.slice(offset, offset + maximumBytes);
					},
				}, 'desktop-audio-codec-result', sink, {
					signal: settings.signal,
					assertCurrent: settings.assertCurrent,
					maximumChunkBytes: settings.maximumOutputChunkBytes
						?? FFMPEG_OUTPUT_STREAM_MAXIMUM_CHUNK_BYTES,
				});
				streamOwnsFailure = false;
				return Object.freeze({
					...streamed, extension: encoded.extension, mimeType: encoded.mimeType,
				});
			} catch (error) {
				if (streamOwnsFailure) throw error;
				const primary = settings.signal?.aborted ? abortReason(settings.signal) : error;
				throw await abortFfmpegOutputSink(sink, primary);
			}
		},
		async preparePcmStream(geometry: DesktopPcmStreamGeometry, formatValue: string,
			settingsValue: DesktopAudioCodecRuntimeSettings = {}): Promise<PreparedDesktopPcmStream | null> {
			assertActive();
			const settings = withWarningDefault(settingsRecord(settingsValue, ENCODE_SETTING_FIELDS, 'encode'));
			assertFfmpegOutputReady(settings);
			if (!bridge.stream || isLegacyAudioFileFormat(canonicalMediaExportFormat(formatValue))) return null;
			const { prepareDesktopPcmStream } = await import('./desktop-audio-pcm-stream.ts');
			return await prepareDesktopPcmStream(geometry, desktopFormat(formatValue), settings, {
				bridge: bridge.stream, queryCapability: bridge.capabilities, active, assertActive,
				mintRequestId: () => mintRequestId(active),
			});
		},
		...(bridge.stream ? {
			async openWmaImport(file: Blob, signal?: AbortSignal): Promise<StreamedAudioImportSession> {
				assertActive();
				const { openDesktopWmaImport } = await import('./wma/wma-desktop-import.ts');
				assertActive();
				const controller = new AbortController();
				const id = mintRequestId(active);
				active.set(id, { cancel: reason => controller.abort(reason) });
				try {
					const operationSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
					const session = await openDesktopWmaImport(file, bridge.stream!, async () => {
						const capability = await queryDesktopAudioCodecCapability(bridge.capabilities, {
							operation: 'audio-decode', format: 'wma', sampleRate: 48_000, channelCount: 2,
							settings: { sampleFormat: 'f32le' },
						});
						assertActive();
						return capability.available && capability.provider === 'bundled';
					}, operationSignal);
					return Object.freeze({ ...session, dispose() { active.delete(id); session.dispose(); } });
				} catch (error) { active.delete(id); throw error; }
			},
		} : {}),
		async decode(file: Blob | ArrayBuffer | ArrayBufferView,
			settingsValue: DesktopAudioCodecRuntimeSettings = {}): Promise<DesktopAudioCodecDecodedResult> {
			assertActive();
			const settings = settingsRecord(settingsValue, DECODE_SETTING_FIELDS, 'decode');
			throwIfAborted(settings.signal);
			const input = await boundedInputBytes(file, settings.signal);
			const format = identifyDesktopAudioInput(file, input, settings.format);
			const originalSampleRate = format === 'matroska' || format === 'wma' || format === 'dts' || format === 'dtshd'
				? null : inspectEncodedAudioSampleRate(input);
			const maximumOutputBytes = desktopAudioOutputBound(format, settings.maximumOutputBytes);
			const request = normalizeDesktopAudioCodecRequest({
				operation: 'audio-decode', format, input, sampleRate: null, channelCount: null,
				settings: { sampleFormat: 'f32le' }, maximumOutputBytes,
				requestId: mintRequestId(active),
			});
			const result = await executeRequest(request, settings.signal);
			return projectDesktopAudioDecodeResult(result, originalSampleRate);
		},
		encodeVideo: rejectVideo,
		encodeVideoToSink: rejectVideo,
		probeVideoTiming: rejectVideo,
		conformVideoToCfr: rejectVideo,
		runVideoKeyframeEncoderOperation: rejectVideo,
		runTrimMediaOperation: rejectVideo,
		runProxyMediaOperation: rejectVideo,
		dispose(): void {
			if (disposed) return;
			disposed = true;
			const reason = new DesktopAudioCodecRuntimeDisposedError();
			for (const request of [...active.values()]) request.cancel(reason);
		},
		[DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER]: true as const,
		capabilities: () => CAPABILITIES,
		async desktopAudioCodecCapabilities(query: DesktopAudioCodecCapabilityQuery) {
			assertActive(); const normalized = normalizeDesktopAudioCodecCapabilityQuery(query);
			return normalizeDesktopAudioCodecCapabilityResult(await bridge.capabilities(normalized), normalized);
		},
	});
	return runtime;
	function withWarningDefault(settings: DesktopAudioCodecRuntimeSettings): DesktopAudioCodecRuntimeSettings {
		return { ...settings, confirmFileSizeWarning: settings.confirmFileSizeWarning ?? options.confirmFileSizeWarning };
	}

	async function encodeStagedWav(file: Blob, formatValue: string,
		settingsValue: DesktopAudioCodecRuntimeSettings,
	): Promise<DesktopAudioCodecEncodedResult> {
		assertActive();
		const settings = withWarningDefault(settingsRecord(settingsValue, ENCODE_SETTING_FIELDS, 'encode'));
		throwIfAborted(settings.signal);
		const canonical = canonicalMediaExportFormat(formatValue);
		if (isLegacyAudioFileFormat(canonical)) {
			const id = mintRequestId(active);
			const abort = new AbortController();
			active.set(id, { cancel: reason => abort.abort(reason) });
			try {
				const signal = settings.signal ? AbortSignal.any([settings.signal, abort.signal]) : abort.signal;
				const { encodeBrowserAudioFileStreamed } = await import('./browser-audio-streamed-encode.ts');
				const { desktopSndfileG711Encoder } = await import('./desktop-sndfile-g711.ts');
				const encodeNativeG711 = desktopSndfileG711Encoder(canonical, bridge.stream);
				return await encodeBrowserAudioFileStreamed(file, canonical, { ...settings, signal }, CAPABILITIES,
					encodeNativeG711 ? { encodeNativeG711 } : {});
			} finally { active.delete(id); }
		}
		const format = desktopFormat(canonical);
		const { buildDesktopAudioStreamRequest, stagedDesktopWavPcm } = await import('./desktop-audio-stream-request.ts');
		const streamedRequest = bridge.stream ? await buildDesktopAudioStreamRequest(file, format, settings, bridge.capabilities) : null;
		if (streamedRequest) {
			const encoder = await import('./desktop-audio-stream-encoder.ts'); assertActive();
			return await encoder.withDesktopAudioStreamOwnership(streamedRequest, mintRequestId(active), active,
				(request) => encoder.encodeDesktopAudioStreamFile(request, bridge.stream!));
		}
		const staged = await stagedDesktopWavPcm(file, format, settings, (message) => new DesktopAudioCodecRuntimeUnsupportedError(message));
		const codecSettings = encodeDesktopAudioSettings(format, staged.media);
		await assertCapability({
			operation: 'audio-encode', format,
			sampleRate: staged.media.sampleRate, channelCount: staged.media.channelCount,
			settings: codecSettings,
		}, settings.signal);
		const request = normalizeDesktopAudioCodecRequest({
			operation: 'audio-encode', format, input: staged.input,
			sampleRate: staged.media.sampleRate, channelCount: staged.media.channelCount,
			settings: codecSettings,
			maximumOutputBytes: desktopAudioOutputBound(format, settings.maximumOutputBytes),
			requestId: mintRequestId(active),
		});
		const result = await executeRequest(request, settings.signal);
		if (result.operation !== 'audio-encode') throw new Error('The desktop audio bridge returned a decode result for encode.');
		let bytes = result.bytes;
		if (staged.media.embeddedChapters?.length) {
			const { finalizeDesktopAudioBlob } = await import('./desktop-audio-embedded-chapters.ts');
			const assertCurrent = (): void => { assertActive(); assertFfmpegOutputReady(settings); };
			const blob = await finalizeDesktopAudioBlob(new Blob([Uint8Array.from(bytes)], { type: staged.media.mimeType }),
				format, staged.media.sampleRate, { ...settings, embeddedChapters: staged.media.embeddedChapters, assertCurrent });
			bytes = new Uint8Array(await blob.arrayBuffer());
			assertCurrent();
		}
		return Object.freeze({
			bytes,
			extension: `.${staged.media.extension}`,
			mimeType: staged.media.mimeType,
		});
	}

	async function executeRequest(request: DesktopAudioCodecRequest, signal?: AbortSignal,
	): Promise<DesktopAudioCodecResult> {
		assertActive();
		throwIfAborted(signal);
		const requestId = request.requestId;
		if (requestId === undefined) throw new Error('The desktop audio request has no cancellation identity.');
		let rejectCancellation!: (reason: unknown) => void;
		let cancelled = false;
		const cancellation = new Promise<never>((_resolve, reject) => { rejectCancellation = reject; });
		const state: ActiveRequest = Object.freeze({
			cancel(reason: unknown): void {
				if (cancelled) return;
				cancelled = true;
				void Promise.resolve().then(() => bridge.cancel(requestId)).catch(() => undefined);
				rejectCancellation(reason);
			},
		});
		const onAbort = (): void => { state.cancel(signal ? abortReason(signal) : abortError()); };
		active.set(requestId, state);
		signal?.addEventListener('abort', onAbort, { once: true });
		if (signal?.aborted === true) onAbort();
		try {
			const execution = Promise.resolve().then(() => cancelled ? cancellation : bridge.execute(request));
			const value = await Promise.race([execution, cancellation]);
			const result = normalizeDesktopAudioCodecResult(value, request.maximumOutputBytes);
			assertDesktopAudioCodecResultCorrelation(result, request);
			return result;
		} finally {
			signal?.removeEventListener('abort', onAbort);
			active.delete(requestId);
		}
	}

	async function assertCapability(tuple: DesktopAudioCodecCapabilityTuple, signal?: AbortSignal): Promise<void> {
		throwIfAborted(signal);
		const capability = await queryDesktopAudioCodecCapability(
			(query) => bridge.capabilities(query), tuple,
		);
		throwIfAborted(signal);
		if (!capability.available) {
			throw new DesktopAudioCodecRuntimeUnsupportedError(
				desktopAudioCodecCapabilityReason(capability.reason),
			);
		}
	}

	function assertActive(): void {
		if (disposed) throw new DesktopAudioCodecRuntimeDisposedError();
	}
}

async function boundedInputBytes(value: Blob | ArrayBuffer | ArrayBufferView, signal?: AbortSignal,
): Promise<Uint8Array> {
	throwIfAborted(signal);
	const byteLength = value instanceof Blob ? value.size : value.byteLength;
	const limit = DESKTOP_AUDIO_CODEC_IPC_MAXIMUM_ACTIVE_INPUT_BYTES;
	if (byteLength > limit) throw new RangeError(`The desktop audio decode input exceeds ${String(limit / 1024 ** 2)} MiB.`);
	if (value instanceof Blob) {
		if (!Number.isSafeInteger(value.size) || value.size < 1) {
			throw new RangeError('The desktop audio decode input must have a positive safe byte count.');
		}
		const input = new Uint8Array(value.size);
		for (let offset = 0; offset < value.size; offset += 4 * 1024 ** 2) {
			throwIfAborted(signal);
			const end = Math.min(value.size, offset + 4 * 1024 ** 2);
			const buffer = await value.slice(offset, end).arrayBuffer();
			throwIfAborted(signal);
			if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== end - offset) {
				throw new Error('The desktop audio decode Blob returned unexpected bytes.');
			}
			input.set(new Uint8Array(buffer), offset);
		}
		return input;
	}
	const bytes = ownedBytes(value);
	if (bytes.byteLength < 1) {
		throw new RangeError('The desktop audio decode input must be non-empty.');
	}
	return bytes;
}

function wavBlob(value: Blob | ArrayBuffer | ArrayBufferView): Blob {
	if (value instanceof Blob) return value;
	return new Blob([ownedBytes(value)], { type: 'audio/wav' });
}

function ownedBytes(value: ArrayBuffer | ArrayBufferView): Uint8Array<ArrayBuffer> {
	if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
	if (ArrayBuffer.isView(value)) {
		return Uint8Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
	}
	throw new TypeError('Expected a Blob, ArrayBuffer, or typed-array payload.');
}

function desktopAudioOutputBound(format: string, requested?: number): number {
	const maximum = requested ?? Number.MAX_SAFE_INTEGER;
	return format === 'ac3' || format === 'amr-wbplus-core' || isAmrFormat(format) || format === 'dts' || format === 'dtshd'
		? Math.min(maximum, DESKTOP_AUDIO_CODEC_OUTPUT_LIMIT_BYTES) : maximum;
}

function desktopFormat(value: unknown): DesktopAudioCodecFormat {
	const canonical = canonicalMediaExportFormat(value) as string;
	if (canonical === 'custom-ffmpeg') {
		throw new DesktopAudioCodecRuntimeUnsupportedError(
			'Custom FFmpeg operations are not admitted by the desktop audio codec bridge.',
		);
	}
	if (!FORMATS.has(canonical)) throw new TypeError('The desktop audio codec format is unsupported.');
	return canonical as DesktopAudioCodecFormat;
}

function settingsRecord(value: unknown, permitted: ReadonlySet<string>, operation: string,
): DesktopAudioCodecRuntimeSettings {
	if (!value || typeof value !== 'object' || Array.isArray(value)
		|| Object.getPrototypeOf(value) !== Object.prototype) {
		throw new TypeError(`Desktop audio ${operation} settings must be a plain record.`);
	}
	const result: Record<string, unknown> = {};
	for (const key of Reflect.ownKeys(value)) {
		if (typeof key !== 'string' || !permitted.has(key)) {
			throw new TypeError(`Desktop audio ${operation} settings contain an unsupported field.`);
		}
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
			throw new TypeError(`Desktop audio ${operation} settings must contain only data properties.`);
		}
		result[key] = descriptor.value;
	}
	if (result.signal !== undefined && !(result.signal instanceof AbortSignal)) {
		throw new TypeError(`Desktop audio ${operation} signal must be an AbortSignal.`);
	}
	if (result.assertCurrent !== undefined && typeof result.assertCurrent !== 'function') {
		throw new TypeError('Desktop audio encode assertCurrent must be a function.');
	}
	if (result.confirmFileSizeWarning !== undefined && typeof result.confirmFileSizeWarning !== 'function') {
		throw new TypeError('Desktop audio encode confirmFileSizeWarning must be a function.');
	}
	return Object.freeze(result) as DesktopAudioCodecRuntimeSettings;
}

function rendererBridge(value: unknown): DesktopAudioCodecRendererBridge {
	const execute = dataMethod(value, 'execute', 'desktop audio codec bridge');
	const cancel = dataMethod(value, 'cancel', 'desktop audio codec bridge');
	return Object.freeze({
		...((value as { stream?: unknown })?.stream ? { stream: (command: Parameters<DesktopAudioStreamCommandBridge>[0]) => Reflect.apply(dataMethod(value, 'stream', 'desktop audio codec bridge'), value, [command]) } : {}),
		capabilities(query: DesktopAudioCodecCapabilityQuery) {
			return Reflect.apply(dataMethod(value, 'capabilities', 'desktop audio codec bridge'), value, [query]);
		},
		execute(request: DesktopAudioCodecRequest) {
			return Reflect.apply(execute, value, [request]);
		},
		cancel(requestId: string) {
			return Reflect.apply(cancel, value, [requestId]);
		},
	});
}

function dataMethod(value: unknown, key: string, label: string): (...arguments_: never[]) => unknown {
	if (!value || (typeof value !== 'object' && typeof value !== 'function')) {
		throw new TypeError(`The ${label} is invalid.`);
	}
	let owner: object | null = value;
	while (owner !== null) {
		const descriptor = Object.getOwnPropertyDescriptor(owner, key);
		if (descriptor) {
			if (!Object.hasOwn(descriptor, 'value') || typeof descriptor.value !== 'function') {
				throw new TypeError(`The ${label}.${key} method is invalid.`);
			}
			return descriptor.value as (...arguments_: never[]) => unknown;
		}
		owner = Object.getPrototypeOf(owner) as object | null;
	}
	throw new TypeError(`The ${label}.${key} method is unavailable.`);
}

function mintRequestId(active: ReadonlyMap<string, ActiveRequest>): string {
	const cryptoValue = globalThis.crypto;
	if (!cryptoValue || typeof cryptoValue.getRandomValues !== 'function') {
		throw new Error('Secure desktop audio request IDs are unavailable.');
	}
	for (let attempt = 0; attempt < 8; attempt += 1) {
		const entropy = cryptoValue.getRandomValues(new Uint8Array(16));
		const requestId = `desktop-audio-${[...entropy].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
		if (!active.has(requestId)) return requestId;
	}
	throw new Error('A unique desktop audio request ID could not be minted.');
}


function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) throw abortReason(signal);
}

function abortReason(signal: AbortSignal): unknown {
	return signal.reason ?? abortError();
}

function abortError(): Error {
	return typeof DOMException === 'function'
		? new DOMException('The desktop audio operation was aborted.', 'AbortError')
		: Object.assign(new Error('The desktop audio operation was aborted.'), { name: 'AbortError' });
}
