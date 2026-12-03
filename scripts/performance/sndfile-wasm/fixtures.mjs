/* SPDX-License-Identifier: AGPL-3.0-only */

import { closeSync, openSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { createAiffStreamEncoder } from '../../../src/common/editor/aiff.js';
import { createWavStreamEncoder } from '../../../src/common/editor/wav.js';
import { openG711WaveEncoder } from '../../../src/common/editor/legacy-audio/g711-wave-encoder.ts';
import { AUDIO_EDITOR_PCM_CHUNK_FRAMES } from '../../../src/common/editor/pcm-chunks.js';

export const cases = [
	{ name: 'WAV PCM16 stereo', container: 'wav', bitDepth: 16, channelCount: 2 },
	{ name: 'WAV Float32 stereo', container: 'wav', bitDepth: 32, float: true, channelCount: 2 },
	{ name: 'BW64 PCM24 8ch', container: 'wav', bw64: true, bitDepth: 24, channelCount: 8 },
	{ name: 'AIFF PCM24 stereo', container: 'aiff', bitDepth: 24, channelCount: 2 },
];

export function writeFixture(path, profile, seconds) {
	const sampleRate = 48_000;
	const totalFrames = Math.round(sampleRate * seconds);
	const packetFrames = AUDIO_EDITOR_PCM_CHUNK_FRAMES;
	const { container, channelCount, bitDepth, float } = profile;
	const file = openSync(path, 'wx', 0o600);
	const create = container === 'aiff' ? createAiffStreamEncoder : createWavStreamEncoder;
	const samples = Array.from({ length: channelCount }, (_, channel) => Float32Array.from({ length: packetFrames },
		(_, frame) => frame === 0 ? -1 : frame === 1 ? 1 : 0.79 * Math.sin(frame * (0.013 + channel * 0.003)),
	));
	try {
		const encoder = create({ sampleRate, totalFrames, channelCount, bitDepth, float,
			...(container === 'wav' ? { container: profile.bw64 ? 'bw64' : 'auto' } : {}), dither: 'none', collect: false,
			onChunk(bytes) {
				if (writeSync(file, bytes) !== bytes.byteLength) throw new Error('The PCM fixture write was incomplete.');
			},
		});
		for (let position = 0; position < totalFrames; position += packetFrames) {
			const frames = Math.min(packetFrames, totalFrames - position);
			encoder.write(frames === packetFrames ? samples : samples.map(channel => channel.subarray(0, frames)));
		}
		encoder.finalize();
	} finally { closeSync(file); }
	return { sampleRate, channelCount, frameCount: totalFrames };
}

export function writeCafFixture(directory) {
	const bytes = Buffer.alloc(76);
	bytes.write('caff');
	bytes.writeUInt16BE(1, 4);
	bytes.write('desc', 8);
	bytes.writeBigUInt64BE(32n, 12);
	bytes.writeDoubleBE(44_100, 20);
	bytes.write('lpcm', 28);
	[1, 4, 1, 1, 32].forEach((value, index) => bytes.writeUInt32BE(value, 32 + index * 4));
	bytes.write('data', 52);
	bytes.writeBigUInt64BE(12n, 56);
	bytes.writeFloatBE(0.75, 68);
	bytes.writeFloatBE(-0.5, 72);
	const path = join(directory, 'float.caf');
	writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
	return path;
}

export function writeG711Fixture(directory) {
	const encoder = openG711WaveEncoder({ format: 'g711-alaw', sampleRate: 8000, channelCount: 1, frameCount: 4, bitrateKbps: 64 });
	const path = join(directory, 'g711.wav');
	writeFileSync(path, Buffer.concat([encoder.write(new Uint8Array(16), 4), encoder.finish()]), { flag: 'wx', mode: 0o600 });
	return path;
}
