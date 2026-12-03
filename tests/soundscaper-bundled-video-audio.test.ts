/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_FORMATS, BlobSource, BufferTarget, EncodedPacketSink, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output } from 'mediabunny';
import { muxSoundscaperVideoAudio } from '../src/soundscaper/bundled-video-audio-mux.ts';
import { nativeDolbyFixture } from './helpers/dolby-native-audio-fixture.ts';
import { unequalAvPreviewFixture } from './helpers/unequal-av-preview-fixture.ts';

for (const format of ['mp4', 'mov'] as const) test(`${format} carries AVC and AC-3 with the authored audio edit`, async () => {
	const original = new Input({ formats: ALL_FORMATS, source: new BlobSource(unequalAvPreviewFixture(2)) });
	const video = await original.getPrimaryVideoTrack();
	assert.ok(video);
	const packet = await new EncodedPacketSink(video).getFirstPacket();
	const decoderConfig = await video.getDecoderConfig();
	assert.ok(packet && decoderConfig);
	const pictureTarget = new BufferTarget();
	const picture = new Output({ target: pictureTarget, format: new Mp4OutputFormat() });
	const source = new EncodedVideoPacketSource('avc');
	picture.addVideoTrack(source, { frameRate: 30 });
	await picture.start();
	await source.add(packet, { decoderConfig });
	source.close();
	await picture.finalize();
	original.dispose();
	assert.ok(pictureTarget.buffer);
	const bytes = await muxSoundscaperVideoAudio({
		format, width: 64, height: 32, frameRate: { num: 30, den: 1 }, videoFrameCount: 1,
		picture: new Blob([pictureTarget.buffer]), audio: nativeDolbyFixture('ac3'), codec: 'ac3',
		channelCount: 2, frameCount: 5_200, maximumOutputBytes: 64_000,
	});
	const output = Buffer.from(bytes);
	assert.equal(output.toString('ascii', 8, 12).trim(), format === 'mov' ? 'qt' : 'isom');
	const entry = output.indexOf('elst');
	assert.equal(output.readUInt32BE(entry + 12), 6_240);
	assert.equal(output.readInt32BE(entry + 16), 256);
	assert.ok(output.includes(Buffer.from('dac3')));
});
