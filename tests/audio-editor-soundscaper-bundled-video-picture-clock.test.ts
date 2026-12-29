/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_FORMATS, BlobSource, BufferTarget, EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output } from 'mediabunny';
import { AC3_ENCODER_DELAY, AC3_FRAME_SAMPLES, readAc3Syncframe } from '../src/common/editor/ac3/ac3-syncframes.ts';
import { muxSoundscaperVideoAudio } from '../src/soundscaper/bundled-video-audio-mux.ts';
import { videoOnlyFragmentedAvcFixture } from './browser/fixtures/video-only-fragmented-avc.js';
import { nativeDolbyFixture } from './helpers/dolby-native-audio-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const RATE = { num: 30_000, den: 1001 };
const FRAME_SECONDS = RATE.den / RATE.num;

for (const timing of ['authored', 'shifted', 'duplicate'] as const) {
	void test(`bundled video admits only the authored picture slots with ${timing} presentations`, async () => {
		const picture = await createPicture(timing);
		const frameCount = Math.ceil(picture.packets.length * FRAME_SECONDS * 48_000);
		const encoded = new Uint8Array(await nativeDolbyFixture('ac3').arrayBuffer());
		const audioFrame = readAc3Syncframe(encoded);
		assert.ok(audioFrame);
		const audioPacket = encoded.slice(0, audioFrame.byteLength);
		const audio = new Blob(createFixtureArray(Math.ceil((frameCount + AC3_ENCODER_DELAY) / AC3_FRAME_SAMPLES), () => audioPacket));
		const request = {
			format: 'mp4', codec: 'ac3', width: 64, height: 48, frameRate: RATE, frameCount, channelCount: 2,
			picture: picture.blob, audio, videoFrameCount: picture.packets.length, maximumOutputBytes: 120_000,
		} as const;
		if (timing !== 'authored') {
			await assert.rejects(muxSoundscaperVideoAudio(request), /picture frame timestamps do not match the delivery plan/u);
			return;
		}
		const result = await muxSoundscaperVideoAudio(request);
		const reopened = await readPicture(new Blob([result]));
		assert.deepEqual(reopened.packets.map(packet => packet.data), picture.packets.map(packet => packet.data));
		for (const [index, packet] of reopened.packets.entries()) {
			assert.ok(Math.abs(packet.timestamp - picture.packets[index]!.timestamp) <= 1 / reopened.timescale);
		}
	});
}

async function createPicture(timing: 'authored' | 'shifted' | 'duplicate') {
	const fixture = await readPicture(new Blob([Uint8Array.from(videoOnlyFragmentedAvcFixture().buffer)]));
	const byPresentation = fixture.packets.slice().sort((left, right) => left.timestamp - right.timestamp);
	const index = new Map(byPresentation.map((packet, slot) => [packet, slot]));
	const target = new BufferTarget();
	const output = new Output({ target, format: new Mp4OutputFormat() });
	const video = new EncodedVideoPacketSource('avc');
	output.addVideoTrack(video);
	await output.start();
	for (const [position, packet] of fixture.packets.entries()) {
		const slot = index.get(packet)!;
		const presentation = slot === 4 ? slot + (timing === 'shifted' ? 0.25 : timing === 'duplicate' ? 1 : 0) : slot;
		await video.add(new EncodedPacket(packet.data, packet.type, presentation * FRAME_SECONDS, FRAME_SECONDS, position),
			position === 0 ? { decoderConfig: fixture.decoderConfig } : undefined);
	}
	video.close();
	await output.finalize();
	assert.ok(target.buffer);
	const blob = new Blob([target.buffer]);
	const result = await readPicture(blob);
	assert.equal(result.packets.length, fixture.packets.length);
	assert.ok(result.packets.some((packet, index) => index > 0 && result.packets[index - 1]!.timestamp > packet.timestamp));
	assert.ok(Math.abs(Math.max(...result.packets.map(packet => packet.timestamp + packet.duration))
		- result.packets.length * FRAME_SECONDS) <= 1 / result.timescale);
	return { blob, packets: result.packets };
}

async function readPicture(blob: Blob) {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
	try {
		const video = await input.getPrimaryVideoTrack();
		const decoderConfig = await video?.getDecoderConfig();
		assert.ok(video && decoderConfig);
		const packets: EncodedPacket[] = [];
		for await (const packet of new EncodedPacketSink(video).packets()) packets.push(packet);
		return { packets, decoderConfig, timescale: await video.getTimeResolution() };
	} finally { input.dispose(); }
}
