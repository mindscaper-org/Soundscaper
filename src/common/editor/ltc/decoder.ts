/* SPDX-License-Identifier: AGPL-3.0-only */

import { timecodeRate, timecodeToFrames, type TimecodeRate } from '../timecode-sync-format.ts';
import { instantiateLtc } from './runtime.ts';

export interface LtcReading { readonly frame: number; readonly direction: -1 | 1; readonly sample: number }

const BLOCK_FRAMES = 1_024;
const READING_BYTES = 24;

/** Read libltc's completed wire frames in audio sample coordinates. */
export class LtcDecoder {
	private readonly api: ReturnType<typeof instantiateLtc>;
	private readonly decoder: number;
	private readonly samples: number;
	private readonly reading: number;
	private position = 0;

	constructor(sampleRate: number, private readonly rate: TimecodeRate, module?: WebAssembly.Module) {
		this.api = instantiateLtc(module);
		this.decoder = this.api.ltc_decoder_create(Math.floor(sampleRate / timecodeRate(rate)), 16);
		this.samples = this.api.malloc(BLOCK_FRAMES * Float32Array.BYTES_PER_ELEMENT);
		this.reading = this.api.malloc(READING_BYTES);
		if (!this.decoder || !this.samples || !this.reading) throw new Error('libltc could not initialize the decoder.');
	}

	push(input: Float32Array): LtcReading[] {
		const readings: LtcReading[] = [];
		for (let offset = 0; offset < input.length; offset += BLOCK_FRAMES) {
			const samples = input.subarray(offset, offset + BLOCK_FRAMES);
			new Float32Array(this.api.memory.buffer, this.samples, samples.length).set(samples);
			this.api.ltc_decoder_write_float(this.decoder, this.samples, samples.length, BigInt(this.position));
			this.position += samples.length;
			while (this.api.scltc_read(this.decoder, this.reading)) {
				const view = new DataView(this.api.memory.buffer, this.reading, READING_BYTES);
				const bytes = view.getUint32(0, true);
				const dropFrame = view.getUint32(4, true) !== 0;
				if (bytes === 0xffff_ffff || ((this.rate === '29.97df' || this.rate === '30') && dropFrame !== (this.rate === '29.97df'))) continue;
				let frame: number;
				try {
					frame = timecodeToFrames({ hours: bytes >>> 24, minutes: bytes >>> 16 & 255,
						seconds: bytes >>> 8 & 255, frames: bytes & 255 }, this.rate);
				} catch { continue; }
				readings.push({ frame, direction: view.getUint32(8, true) ? -1 : 1, sample: view.getFloat64(16, true) });
			}
		}
		return readings;
	}
}
