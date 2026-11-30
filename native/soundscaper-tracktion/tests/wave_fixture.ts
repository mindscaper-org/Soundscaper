/* SPDX-License-Identifier: AGPL-3.0-only */

export function wavFixture(samples = 64, channels: 1 | 2 = 2): Buffer {
	return pcm16Wave(samples, channels, 48_000, (_frame, channel) => channel === 0 ? 4096 : -2048);
}

export function pcm16Fixture(planes: readonly Float32Array[], rate: number): Buffer {
	return pcm16Wave(planes[0]!.length, planes.length, rate, (frame, channel) => Math.round(planes[channel]![frame]! * 32_768));
}

function pcm16Wave(samples: number, channels: number, rate: number, sampleAt: (frame: number, channel: number) => number): Buffer {
	const stride = channels * 2;
	const pcm = Buffer.alloc(44 + samples * stride);
	pcm.write('RIFF');
	pcm.writeUInt32LE(pcm.byteLength - 8, 4);
	pcm.write('WAVEfmt ', 8);
	pcm.writeUInt32LE(16, 16);
	pcm.writeUInt16LE(1, 20);
	pcm.writeUInt16LE(channels, 22);
	pcm.writeUInt32LE(rate, 24);
	pcm.writeUInt32LE(rate * stride, 28);
	pcm.writeUInt16LE(stride, 32);
	pcm.writeUInt16LE(16, 34);
	pcm.write('data', 36);
	pcm.writeUInt32LE(samples * stride, 40);
	for (let frame = 0; frame < samples; frame += 1) {
		for (let channel = 0; channel < channels; channel++) {
			pcm.writeInt16LE(sampleAt(frame, channel), 44 + frame * stride + channel * 2);
		}
	}
	return pcm;
}

export function waveData(wave: Buffer): Buffer {
	return waveChunk(wave, 'data');
}

export function waveSampleRate(wave: Buffer): number {
	return waveChunk(wave, 'fmt ').readUInt32LE(4);
}

function waveChunk(wave: Buffer, tag: string): Buffer {
	for (let offset = 12; offset + 8 <= wave.length;) {
		const bytes = wave.readUInt32LE(offset + 4);
		if (wave.toString('ascii', offset, offset + 4) === tag) return wave.subarray(offset + 8, offset + 8 + bytes);
		offset += 8 + bytes + (bytes % 2);
	}
	throw new Error(`The rendered WAV has no ${tag.trim()} chunk.`);
}
