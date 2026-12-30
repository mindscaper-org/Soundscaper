/* SPDX-License-Identifier: AGPL-3.0-only */

import { endianness } from 'node:os';
import { isSafeIntegerInRange } from '../src/common/foundation/safe-integer-range.ts';

export const PROFESSIONAL_PLUGIN_PEER_VERSION = 2;
export const PROFESSIONAL_PLUGIN_PEER_MAXIMUM_FRAME_BYTES = 16 * 1024 ** 2;
export const PROFESSIONAL_PLUGIN_PEER_MAXIMUM_STATE_BYTES = PROFESSIONAL_PLUGIN_PEER_MAXIMUM_FRAME_BYTES - 64;
const LITTLE_ENDIAN_PCM = endianness() === 'LE';

const STATUS = Object.freeze([
	'ok', 'backend-unavailable', 'server-unavailable', 'device-unavailable', 'format-refused',
	'mode-refused', 'unreadable', 'malformed', 'state-too-large', 'state-rejected', 'unsupported',
]);

export interface PeerDescription {
	readonly status: 'ok' | 'no-entry';
	readonly stableId: string;
	readonly name: string;
	readonly vendor: string;
	readonly version: string;
	readonly classification: 'effect' | 'instrument';
	readonly inputChannels: number;
	readonly outputChannels: number;
	readonly realtime: boolean;
	readonly offline: boolean;
	readonly reportedLatencyFrames: number;
}

export function readProfessionalPluginDescription(
	reader: BinaryReader, expectedFormat: string, requireAudioOutput = false,
): PeerDescription {
	if (reader.text(16) !== expectedFormat) throw new Error('The isolated peer returned a different plug-in format.');
	const stableId = reader.text(512);
	const name = reader.text(512);
	const vendor = reader.text(512, true) || '—';
	const version = reader.text(512, true) || '—';
	const inputChannels = reader.unsigned32();
	const outputChannels = reader.unsigned32();
	const instrument = reader.unsigned32();
	if (instrument > 1) throw new Error('The isolated peer returned an invalid plug-in classification.');
	const reportedLatencyFrames = reader.unsigned32();
	if (requireAudioOutput && outputChannels === 0) throw new Error('The isolated peer opened a plug-in without audio outputs.');
	// Successful VST3 moduleinfo discovery can leave both bus counts unobserved until Open.
	const usable = outputChannels > 0 || (!requireAudioOutput && expectedFormat === 'vst3' && inputChannels === 0);
	return Object.freeze({
		status: usable ? 'ok' : 'no-entry', stableId, name, vendor, version,
		classification: instrument === 1 ? 'instrument' : 'effect', inputChannels, outputChannels,
		realtime: usable, offline: usable, reportedLatencyFrames,
	});
}

export function admitProfessionalPluginScanDescriptions(descriptions: readonly PeerDescription[]): readonly PeerDescription[] {
	if (new Set(descriptions.map(({ stableId }) => stableId)).size !== descriptions.length) {
		throw new Error('The isolated peer returned duplicate stable plug-in IDs.');
	}
	// The catalog keys an unsupported binary diagnostic by its digest.
	const diagnostic = descriptions.find(({ status }) => status !== 'ok');
	return Object.freeze(descriptions.filter(description => description.status === 'ok' || description === diagnostic));
}

export function professionalPluginPeerResponse(value: Uint8Array, operation: number): BinaryReader {
	const reader = new BinaryReader(value);
	if (reader.byte() !== PROFESSIONAL_PLUGIN_PEER_VERSION || reader.byte() !== operation) {
		throw new Error('The isolated peer response is misbound.');
	}
	const status = reader.unsigned32();
	if (status !== 0) {
		const message = reader.text(2_048);
		reader.done();
		throw Object.assign(new Error(message), { code: STATUS[status] ?? 'unsupported' });
	}
	const payload = reader.payload(PROFESSIONAL_PLUGIN_PEER_MAXIMUM_FRAME_BYTES - 16);
	reader.done();
	return payload;
}

export class BinaryWriter {
	readonly #parts: Buffer[] = [];
	#length = 0;

	byte(value: number): void { this.#append(Buffer.from([boundedProfessionalPeerInteger(value, 0xff)])); }

	unsigned32(value: number): void {
		const bytes = Buffer.allocUnsafe(4);
		bytes.writeUInt32LE(boundedProfessionalPeerInteger(value, 0xffff_ffff));
		this.#append(bytes);
	}

	number(value: number): void {
		if (!Number.isFinite(value)) throw new TypeError('A finite peer number is required.');
		const bytes = Buffer.allocUnsafe(8);
		bytes.writeDoubleLE(value);
		this.#append(bytes);
	}

	text(value: string): void {
		const bytes = Buffer.from(value, 'utf8');
		if (bytes.byteLength < 1 || bytes.includes(0)) throw new TypeError('Peer text is invalid.');
		this.blob(bytes);
	}

	blob(value: Uint8Array): void {
		const bytes = ordinaryBytes(value);
		this.unsigned32(bytes.byteLength);
		this.#append(bytes);
	}

	floats(value: Float32Array): void { this.#append(Buffer.from(value.buffer, value.byteOffset, value.byteLength)); }
	value(): Uint8Array { return Buffer.concat(this.#parts, this.#length); }

	#append(bytes: Buffer): void {
		if (bytes.byteLength > PROFESSIONAL_PLUGIN_PEER_MAXIMUM_FRAME_BYTES - this.#length) {
			throw new RangeError('A peer request is oversized.');
		}
		this.#parts.push(bytes);
		this.#length += bytes.byteLength;
	}
}

export class BinaryReader {
	readonly #bytes: Buffer;
	#offset = 0;

	constructor(value: Uint8Array) { this.#bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength); }
	byte(): number { return this.#bytes.readUInt8(this.#advance(1)); }
	unsigned32(): number { return this.#bytes.readUInt32LE(this.#advance(4)); }

	number(): number {
		const value = this.#bytes.readDoubleLE(this.#advance(8));
		if (!Number.isFinite(value)) throw new Error('The peer returned a non-finite number.');
		return value;
	}

	text(maximum: number, allowEmpty = false): string {
		const start = this.#advanceBlob(maximum);
		const value = this.#bytes.toString('utf8', start, this.#offset);
		if ((!allowEmpty && !value) || value.includes('\0')) throw new Error('The peer returned invalid text.');
		return value;
	}

	blob(maximum: number): Uint8Array { return new Uint8Array(this.#takeBlob(maximum)); }
	payload(maximum: number): BinaryReader { return new BinaryReader(this.#takeBlob(maximum)); }

	floats(output: Float32Array): void {
		const start = this.#advance(output.byteLength);
		const target = Buffer.from(output.buffer, output.byteOffset, output.byteLength);
		if (LITTLE_ENDIAN_PCM) {
			this.#bytes.copy(target, 0, start, start + target.byteLength);
			return;
		}
		for (let offset = 0; offset < target.byteLength; offset += 4) {
			target.writeUInt32BE(this.#bytes.readUInt32LE(start + offset), offset);
		}
	}

	done(): void {
		if (this.#offset !== this.#bytes.byteLength) throw new Error('The peer response has trailing bytes.');
	}

	#takeBlob(maximum: number): Buffer {
		const start = this.#advanceBlob(maximum);
		return this.#bytes.subarray(start, this.#offset);
	}

	#advanceBlob(maximum: number): number {
		const length = this.unsigned32();
		if (length > maximum) throw new Error('The peer returned an oversized blob.');
		return this.#advance(length);
	}

	#advance(length: number): number {
		if (length > this.#bytes.byteLength - this.#offset) throw new Error('The peer response ended early.');
		const start = this.#offset;
		this.#offset += length;
		return start;
	}
}

function ordinaryBytes(value: Uint8Array): Buffer {
	if (!(value instanceof Uint8Array) || value.byteLength > PROFESSIONAL_PLUGIN_PEER_MAXIMUM_STATE_BYTES
		|| (typeof SharedArrayBuffer !== 'undefined' && value.buffer instanceof SharedArrayBuffer)) {
		throw new TypeError('Peer bytes must be bounded ordinary memory.');
	}
	return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

export function boundedProfessionalPeerInteger(value: number, maximum: number): number {
	if (!isSafeIntegerInRange(value, 0) || value > maximum) throw new RangeError('A peer integer is out of range.');
	return value;
}
