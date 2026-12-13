/* SPDX-License-Identifier: AGPL-3.0-only */

import type { Readable } from 'node:stream';

export const DELIVERY_FILESYSTEM_MAGIC = Buffer.from('SDF1');
export const DELIVERY_FILESYSTEM_VERSION = 1;
export const DELIVERY_FILESYSTEM_HEADER_BYTES = 16;
export const DELIVERY_FILESYSTEM_MAXIMUM_CONTROL_BYTES = 64 * 1024;
const MAXIMUM_FRAME_BYTES = DELIVERY_FILESYSTEM_HEADER_BYTES + DELIVERY_FILESYSTEM_MAXIMUM_CONTROL_BYTES;

export interface DeliveryFilesystemFrame {
	readonly opcode: number;
	readonly requestId: number;
	readonly payload: Buffer;
}

export class DeliveryFilesystemFrameReader {
	#buffer = Buffer.allocUnsafe(DELIVERY_FILESYSTEM_HEADER_BYTES);
	#bufferedBytes = 0;
	#waiting: (() => void) | null = null;
	#error: Error | null = null;

	constructor(stream: Readable) {
		stream.on('data', (chunk: Buffer) => {
			if (this.#error !== null) return;
			const requiredBytes = this.#bufferedBytes + chunk.byteLength;
			if (requiredBytes > MAXIMUM_FRAME_BYTES) {
				this.fail(new Error('Soundscaper delivery helper exceeded its response bound.'));
				stream.destroy();
				return;
			}
			if (requiredBytes > this.#buffer.byteLength) {
				const capacity = Math.min(MAXIMUM_FRAME_BYTES, Math.max(requiredBytes, this.#buffer.byteLength * 2));
				const expanded = Buffer.allocUnsafe(capacity);
				this.#buffer.copy(expanded, 0, 0, this.#bufferedBytes);
				this.#buffer = expanded;
			}
			chunk.copy(this.#buffer, this.#bufferedBytes);
			this.#bufferedBytes = requiredBytes;
			this.#waiting?.();
		});
		const closed = () => { this.fail(new Error('Soundscaper delivery helper closed unexpectedly.')); };
		stream.on('end', closed);
		stream.on('close', closed);
		stream.on('error', (error) => { this.fail(error); });
	}

	fail(error: Error): void {
		this.#error ??= error;
		this.#waiting?.();
	}

	async read(): Promise<DeliveryFilesystemFrame> {
		while (this.#bufferedBytes < DELIVERY_FILESYSTEM_HEADER_BYTES) await this.#more();
		const header = this.#buffer;
		if (header.compare(DELIVERY_FILESYSTEM_MAGIC, 0, DELIVERY_FILESYSTEM_MAGIC.byteLength, 0, DELIVERY_FILESYSTEM_MAGIC.byteLength) !== 0
			|| header[4] !== DELIVERY_FILESYSTEM_VERSION || header[6] !== 0 || header[7] !== 0) {
			throw new Error('Soundscaper delivery helper returned a malformed frame header.');
		}
		const length = header.readUInt32BE(12);
		if (length > DELIVERY_FILESYSTEM_MAXIMUM_CONTROL_BYTES) {
			throw new Error('Soundscaper delivery helper response is too large.');
		}
		const opcode = header[5]!;
		const requestId = header.readUInt32BE(8);
		const frameBytes = DELIVERY_FILESYSTEM_HEADER_BYTES + length;
		while (this.#bufferedBytes < frameBytes) await this.#more();
		const payload = Buffer.allocUnsafe(length);
		this.#buffer.copy(payload, 0, DELIVERY_FILESYSTEM_HEADER_BYTES, frameBytes);
		this.#buffer.copyWithin(0, frameBytes, this.#bufferedBytes);
		this.#bufferedBytes -= frameBytes;
		return Object.freeze({ opcode, requestId, payload });
	}

	async #more(): Promise<void> {
		if (this.#error) throw this.#error;
		await new Promise<void>((resolve) => { this.#waiting = resolve; });
		this.#waiting = null;
	}
}
