/* SPDX-License-Identifier: AGPL-3.0-only */
import { normalizeDesktopAudioCodecCapabilityQuery,
	type DesktopAudioCodecCapabilityTuple } from './desktop-audio-codec-capability-contract.ts';
import { LARGE_AUDIO_FILE_BYTES, LARGE_AUDIO_DURATION_SECONDS, LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../src/common/editor/large-audio-policy.ts';

export const DESKTOP_AUDIO_STREAM_MAXIMUM_BYTES = Number.MAX_SAFE_INTEGER;
export const DESKTOP_AUDIO_STREAM_MAXIMUM_PCM_BYTES = LARGE_AUDIO_DURATION_SECONDS * 192_000 * 8 * 4;
export const DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES = 1024 * 1024;
export const DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_FRAMES = LARGE_AUDIO_PCM_CHUNK_FRAMES;
export interface DesktopAudioStreamPlan {
	readonly schemaVersion: 1;
	readonly tuple: Extract<DesktopAudioCodecCapabilityTuple, { operation: 'audio-encode' }>;
	readonly frameCount: number;
	readonly maximumOutputBytes: number;
}
export interface DesktopWmaDecodePlan {
	readonly schemaVersion: 1;
	readonly inputBytes: number;
	readonly maximumOutputBytes: number;
}
export interface DesktopVoxDecodePlan {
	readonly schemaVersion: 1;
	readonly inputBytes: number;
	readonly maximumOutputBytes: number;
	readonly voxSampleRate: number;
}
export interface DesktopSndfilePcmPlan {
	readonly schemaVersion: 1;
	readonly pcmFormat: 'wav' | 'aiff';
	readonly bitDepth: 16 | 24;
	readonly frameCount: number;
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly maximumOutputBytes: number;
}
export const DESKTOP_SNDFILE_PCM_HEADER_BYTES = 20;
export interface DesktopSndfileDecodePlan extends DesktopWmaDecodePlan {
	readonly pcmDecode: true;
}
export type DesktopAudioTransferPlan = DesktopSndfileDecodePlan | DesktopAudioStreamPlan | DesktopWmaDecodePlan | DesktopVoxDecodePlan | DesktopSndfilePcmPlan;

export function desktopSndfilePcmBytes(plan: Pick<DesktopSndfilePcmPlan, 'pcmFormat' | 'bitDepth' | 'channelCount' | 'frameCount'>): number {
	const dataBytes = plan.frameCount * plan.channelCount * (plan.bitDepth / 8);
	const headerBytes = plan.pcmFormat === 'aiff' ? 54 : 44;
	return headerBytes + dataBytes + dataBytes % 2;
}

export function desktopAudioTransferFrames(plan: DesktopAudioTransferPlan): number {
	return 'frameCount' in plan ? plan.frameCount : 0;
}
export function desktopAudioStreamInputBytes(plan: DesktopAudioTransferPlan): number {
	if ('inputBytes' in plan) return plan.inputBytes;
	return plan.frameCount * ('tuple' in plan ? plan.tuple.channelCount : plan.channelCount) * 4;
}
export type DesktopAudioStreamCommand =
	| Readonly<{ type: 'begin'; plan: DesktopAudioStreamPlan }>
	| Readonly<{ type: 'begin-wma-decode'; plan: DesktopWmaDecodePlan }>
	| Readonly<{ type: 'begin-sndfile-decode'; plan: DesktopSndfileDecodePlan }>
	| Readonly<{ type: 'begin-vox-decode'; plan: DesktopVoxDecodePlan }>
	| Readonly<{ type: 'begin-sndfile-pcm'; plan: DesktopSndfilePcmPlan }>
	| Readonly<{ type: 'write'; operationId: string; offset: number; bytes: Uint8Array }>
	| Readonly<{ type: 'execute' | 'stat' | 'status' | 'delete'; operationId: string }>
	| Readonly<{ type: 'read'; operationId: string; offset: number; maximumBytes: number }>;

export function normalizeDesktopAudioStreamPlan(value: unknown): DesktopAudioStreamPlan {
	const record = audioStreamRecord(value, ['schemaVersion', 'tuple', 'frameCount', 'maximumOutputBytes']);
	const tuple = normalizeDesktopAudioCodecCapabilityQuery({ schemaVersion: 2, operations: [record.tuple] }).operations[0]!;
	if (record.schemaVersion !== 1 || tuple.operation !== 'audio-encode') {
		throw new TypeError('Desktop streaming audio requires a reviewed bundled encoder.');
	}
	const frameCount = audioStreamInteger(record.frameCount, 1, LARGE_AUDIO_DURATION_SECONDS * tuple.sampleRate, 'frame count');
	if (tuple.channelCount > 8 || frameCount * tuple.channelCount * 4 > DESKTOP_AUDIO_STREAM_MAXIMUM_PCM_BYTES) {
		throw new RangeError('Desktop streaming PCM exceeds its one-hour profile byte bound.');
	}
	return Object.freeze({ schemaVersion: 1, tuple, frameCount,
		maximumOutputBytes: audioStreamInteger(record.maximumOutputBytes, 1,
			DESKTOP_AUDIO_STREAM_MAXIMUM_BYTES - frameCount * tuple.channelCount * 4, 'output bound') });
}
export function normalizeDesktopAudioTransferPlan(value: unknown): DesktopAudioTransferPlan {
	if (value && typeof value === 'object' && Object.hasOwn(value, 'tuple')) return normalizeDesktopAudioStreamPlan(value);
	if (value && typeof value === 'object' && Object.hasOwn(value, 'pcmFormat')) return normalizeSndfilePcmPlan(value);
	if (value && typeof value === 'object' && Object.hasOwn(value, 'pcmDecode')) return normalizeSndfileDecodePlan(value);
	if (value && typeof value === 'object' && Object.hasOwn(value, 'voxSampleRate')) {
		const record = audioStreamRecord(value, ['schemaVersion', 'inputBytes', 'maximumOutputBytes', 'voxSampleRate']);
		const inputBytes = audioStreamInteger(record.inputBytes, 1, (LARGE_AUDIO_FILE_BYTES - 44) / 4, 'VOX input length');
		const voxSampleRate = audioStreamInteger(record.voxSampleRate, 1_000, 192_000, 'VOX sample rate');
		if (record.schemaVersion !== 1 || record.maximumOutputBytes !== inputBytes * 4 + 44) {
			throw new TypeError('Invalid desktop VOX decode plan.');
		}
		return Object.freeze({ schemaVersion: 1, inputBytes, maximumOutputBytes: inputBytes * 4 + 44, voxSampleRate });
	}
	const record = audioStreamRecord(value, ['schemaVersion', 'inputBytes', 'maximumOutputBytes']);
	if (record.schemaVersion !== 1) throw new TypeError('Invalid desktop WMA decode plan.');
	return Object.freeze({
		schemaVersion: 1,
		inputBytes: audioStreamInteger(record.inputBytes, 80, LARGE_AUDIO_FILE_BYTES, 'WMA input length'),
		maximumOutputBytes: audioStreamInteger(record.maximumOutputBytes, 20, LARGE_AUDIO_FILE_BYTES, 'WMA PCM bound'),
	});
}
function normalizeSndfileDecodePlan(value: unknown): DesktopSndfileDecodePlan {
	const record = audioStreamRecord(value, ['schemaVersion', 'inputBytes', 'maximumOutputBytes', 'pcmDecode']);
	const inputBytes = audioStreamInteger(record.inputBytes, 12, DESKTOP_AUDIO_STREAM_MAXIMUM_PCM_BYTES, 'PCM input length');
	const maximumOutputBytes = audioStreamInteger(record.maximumOutputBytes, DESKTOP_SNDFILE_PCM_HEADER_BYTES + 4,
		Math.min(inputBytes * 4, DESKTOP_AUDIO_STREAM_MAXIMUM_PCM_BYTES) + DESKTOP_SNDFILE_PCM_HEADER_BYTES, 'PCM output bound');
	if (record.schemaVersion !== 1 || record.pcmDecode !== true) {
		throw new TypeError('Invalid native PCM decode plan.');
	}
	return Object.freeze({ schemaVersion: 1, inputBytes, maximumOutputBytes, pcmDecode: true });
}
function normalizeSndfilePcmPlan(value: unknown): DesktopSndfilePcmPlan {
	const record = audioStreamRecord(value, [
		'schemaVersion', 'pcmFormat', 'bitDepth', 'frameCount', 'sampleRate', 'channelCount', 'maximumOutputBytes',
	]);
	const { pcmFormat, bitDepth } = record;
	if (record.schemaVersion !== 1 || (pcmFormat !== 'wav' && pcmFormat !== 'aiff') || (bitDepth !== 16 && bitDepth !== 24)) {
		throw new TypeError('Invalid desktop libsndfile PCM profile.');
	}
	const sampleRate = audioStreamInteger(record.sampleRate, 8_000, 192_000, 'PCM sample rate');
	const channelCount = audioStreamInteger(record.channelCount, 1, 2, 'PCM channel count');
	const frameCount = audioStreamInteger(record.frameCount, 1, LARGE_AUDIO_DURATION_SECONDS * sampleRate, 'PCM frame count');
	const geometry = { pcmFormat, bitDepth, frameCount, sampleRate, channelCount } as const;
	const maximumOutputBytes = desktopSndfilePcmBytes(geometry);
	if (maximumOutputBytes !== record.maximumOutputBytes || maximumOutputBytes > 0xffff_ffff) {
		throw new RangeError('The desktop libsndfile PCM file geometry is invalid.');
	}
	return Object.freeze({ schemaVersion: 1, ...geometry, maximumOutputBytes });
}

export function normalizeDesktopAudioStreamCommand(value: unknown): DesktopAudioStreamCommand {
	const type = value && typeof value === 'object' ? (value as Record<string, unknown>).type : null;
	if (type === 'begin') {
		const record = audioStreamRecord(value, ['type', 'plan']);
		return Object.freeze({ type, plan: normalizeDesktopAudioStreamPlan(record.plan) });
	}
	if (type === 'begin-sndfile-pcm') {
		const record = audioStreamRecord(value, ['type', 'plan']);
		return Object.freeze({ type, plan: normalizeSndfilePcmPlan(record.plan) });
	}
	if (type === 'begin-sndfile-decode') {
		const record = audioStreamRecord(value, ['type', 'plan']);
		return Object.freeze({ type, plan: normalizeSndfileDecodePlan(record.plan) });
	}
	if (type === 'begin-vox-decode') {
		const record = audioStreamRecord(value, ['type', 'plan']);
		const plan = normalizeDesktopAudioTransferPlan(record.plan);
		if (!('voxSampleRate' in plan)) throw new TypeError('Invalid desktop VOX decode plan.');
		return Object.freeze({ type, plan });
	}
	if (type === 'begin-wma-decode') {
		const record = audioStreamRecord(value, ['type', 'plan']);
		const plan = normalizeDesktopAudioTransferPlan(record.plan);
		if ('frameCount' in plan || 'voxSampleRate' in plan || 'pcmDecode' in plan) throw new TypeError('Invalid desktop WMA decode plan.');
		return Object.freeze({ type, plan });
	}
	if (type === 'execute' || type === 'stat' || type === 'status' || type === 'delete') {
		const record = audioStreamRecord(value, ['type', 'operationId']);
		return Object.freeze({ type, operationId: audioStreamOperationId(record.operationId) });
	}
	if (type === 'write') {
		const record = audioStreamRecord(value, ['type', 'operationId', 'offset', 'bytes']);
		const bytes = audioStreamPacket(record.bytes);
		return Object.freeze({ type, operationId: audioStreamOperationId(record.operationId),
			offset: audioStreamInteger(record.offset, 0, DESKTOP_AUDIO_STREAM_MAXIMUM_PCM_BYTES, 'offset'), bytes });
	}
	if (type === 'read') {
		const record = audioStreamRecord(value, ['type', 'operationId', 'offset', 'maximumBytes']);
		return Object.freeze({ type, operationId: audioStreamOperationId(record.operationId),
			offset: audioStreamInteger(record.offset, 0, DESKTOP_AUDIO_STREAM_MAXIMUM_BYTES, 'offset'),
			maximumBytes: audioStreamInteger(record.maximumBytes, 1, DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES, 'range length') });
	}
	throw new TypeError('Unknown desktop streaming audio command.');
}
export function audioStreamOperationId(value: unknown): string {
	if (typeof value !== 'string' || !/^desktop-audio-stream-[a-f0-9]{32}$/u.test(value)) {
		throw new TypeError('Invalid desktop streaming audio operation identity.');
	}
	return value;
}
export function audioStreamInteger(value: unknown, minimum: number, maximum: number, label: string): number {
	if (!Number.isSafeInteger(value) || Number(value) < minimum || Number(value) > maximum) {
		throw new RangeError(`Desktop streaming audio ${label} exceeds its bound.`);
	}
	return Number(value);
}

function audioStreamPacket(value: unknown): Uint8Array {
	if (!(value instanceof Uint8Array) || Object.getPrototypeOf(value) !== Uint8Array.prototype) {
		throw new TypeError('Desktop streaming audio packets must be ordinary Uint8Array values.');
	}
	if (typeof SharedArrayBuffer === 'function' && value.buffer instanceof SharedArrayBuffer) {
		throw new TypeError('Desktop streaming audio packets must not use shared memory.');
	}
	if (!(value.buffer instanceof ArrayBuffer)) {
		throw new TypeError('Desktop streaming audio packets need ordinary backing memory.');
	}
	if (value.byteOffset !== 0 || value.byteLength !== value.buffer.byteLength) {
		throw new TypeError('Desktop streaming audio packets must tightly cover their backing storage.');
	}
	if (value.byteLength < 1 || value.byteLength > DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES) {
		throw new RangeError('Desktop streaming audio packet exceeds its bound.');
	}
	// The service may await filesystem work after admission. Own the bytes now so
	// the renderer cannot change what is written or hashed during that interval.
	return value.slice();
}

export function audioStreamRecord(value: unknown, fields: readonly string[]): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
		throw new TypeError('Desktop streaming audio requires a plain record.');
	}
	const descriptors = Object.getOwnPropertyDescriptors(value);
	if (Reflect.ownKeys(descriptors).length !== fields.length || fields.some((field) => {
		const descriptor = descriptors[field]; return !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value');
	})) throw new TypeError('Desktop streaming audio record has an inexact shape.');
	return value as Record<string, unknown>;
}
