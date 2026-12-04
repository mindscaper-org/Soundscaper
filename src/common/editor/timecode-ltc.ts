/* SPDX-License-Identifier: AGPL-3.0-only */
import { timecodeFromFrames, timecodeRate, timecodeToFrames, type TimecodeRate } from './timecode-sync-format.ts';
import { instantiateLtc } from './ltc/runtime.ts';
export { LtcDecoder, type LtcReading } from './ltc/decoder.ts';

// SMPTE ST 12-1, tables 2, 3 and 5. Bits are stored in transmission order.
const SYNC = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1];
const DIGITS = [[0, 4], [8, 2], [16, 4], [24, 3], [32, 4], [40, 3], [48, 4], [56, 2]];

let wireEncoder: ReturnType<typeof instantiateLtc> | undefined;

export function encodeLtcFrame(frame: number, rate: TimecodeRate, module?: WebAssembly.Module): Uint8Array {
	const { hours, minutes, seconds, frames } = timecodeFromFrames(frame, rate);
	wireEncoder ??= instantiateLtc(module);
	const word = wireEncoder.scltc_pack(hours << 24 | minutes << 16 | seconds << 8 | frames,
		rate === '25' ? 1 : rate === '24' ? 3 : 0, Number(rate === '29.97df'));
	const bits = new Uint8Array(80);
	const view = new DataView(new ArrayBuffer(8));
	view.setBigUint64(0, word, true);
	for (let byte = 0; byte < 8; byte++) {
		const value = view.getUint8(byte);
		for (let bit = 0; bit < 8; bit++) bits[byte * 8 + bit] = (value >> bit) & 1;
	}
	bits.set(SYNC, 64);
	return bits;
}

export function decodeLtcFrame(bits: Uint8Array, rate: TimecodeRate): number | null {
	if (bits.length !== 80 || !SYNC.every((bit, index) => bits[64 + index] === bit)) return null;
	if ((rate === '30' || rate === '29.97df') && bits[10] !== (rate === '29.97df' ? 1 : 0)) return null;
	const digits = DIGITS.map(([start, width]) => {
		let value = 0;
		for (let bit = 0; bit < width; bit += 1) value |= bits[start + bit] << bit;
		return value;
	});
	if (digits.some((digit, index) => index % 2 === 0 && digit > 9)) return null;
	try {
		return timecodeToFrames({ frames: digits[0] + 10 * digits[1], seconds: digits[2] + 10 * digits[3],
			minutes: digits[4] + 10 * digits[5], hours: digits[6] + 10 * digits[7] }, rate);
	} catch { return null; }
}

/** Fractional half-bit boundaries derive from an absolute sample clock, avoiding per-frame drift. */
export class LtcEncoder {
	private sample = 0;
	private origin = 0;
	private previousHalf = -1;
	private polarity = 0.25;
	private bits: Uint8Array = new Uint8Array(80);
	constructor(private readonly sampleRate: number, private readonly rate: TimecodeRate, private readonly speed = 1,
		private readonly module?: WebAssembly.Module) {}
	seek(frame: number, offsetSamples = 0): void {
		this.origin = frame; this.sample = offsetSamples; this.previousHalf = -1; this.polarity = 0.25;
	}
	write(output: Float32Array): void {
		const halfBitsPerSample = timecodeRate(this.rate) * 160 * this.speed / this.sampleRate;
		for (let index = 0; index < output.length; index += 1) {
			const half = Math.floor(this.sample++ * halfBitsPerSample);
			if (half !== this.previousHalf) {
				if (half % 160 === 0 || this.previousHalf < 0) this.bits = encodeLtcFrame(this.origin + Math.floor(half / 160), this.rate, this.module);
				if (half % 2 === 0 || this.bits[Math.floor(half / 2) % 80]) this.polarity = -this.polarity;
				this.previousHalf = half;
			}
			output[index] = this.polarity;
		}
	}
}
