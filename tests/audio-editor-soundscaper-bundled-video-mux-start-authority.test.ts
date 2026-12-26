/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
	ALL_FORMATS, BlobSource, BufferTarget, EncodedPacketSink, EncodedVideoPacketSource, Input, InputAudioTrack, InputVideoTrack, Mp4OutputFormat, Output,
} from 'mediabunny';
import { muxSoundscaperVideoAudio } from '../src/soundscaper/bundled-video-audio-mux.ts';
import { aacLcM4a48_000Fixture } from './helpers/os-audio-codec-fixtures.ts';
import { unequalAvPreviewFixture } from './helpers/unequal-av-preview-fixture.ts';

for (const phase of ['picture track discovery', 'AAC inspection', 'mux startup', 'mux finalization'] as const) {
	void test(`retirement during ${phase} skips subsequent bundled video mux work`, async context => {
		const { picture, originalPacket } = await pictureOnly();
		const audio = new Blob([Uint8Array.from(aacLcM4a48_000Fixture())], { type: 'audio/mp4' });
		const request = {
			format: 'mp4', codec: 'aac', picture, audio, width: 64, height: 32, frameRate: { num: 30, den: 1 },
			videoFrameCount: 1, frameCount: 1_600, channelCount: 2, maximumOutputBytes: 64_000,
		} as const;
		const retirement = new AbortController();
		const reason = new DOMException('The delivery was retired.', 'AbortError');
		let stale = false;
		const getPictureTrack = Input.prototype.getPrimaryVideoTrack;
		const inspectPictureTrack = context.mock.method(Input.prototype, 'getPrimaryVideoTrack', async function (this: Input) {
			const track = await getPictureTrack.call(this);
			if (phase === 'picture track discovery') retirement.abort(reason);
			return track;
		});
		const inspectPictureConfig = context.mock.method(InputVideoTrack.prototype, 'getDecoderConfig');
		const start = Output.prototype.start;
		const metadata = InputAudioTrack.prototype.getDecoderConfig;
		const inspectAudio = context.mock.method(InputAudioTrack.prototype, 'getDecoderConfig', async function (this: InputAudioTrack) {
			const config = await metadata.call(this);
			assert.ok(config);
			if (phase === 'AAC inspection') retirement.abort(reason);
			return config;
		});
		const startOutput = context.mock.method(Output.prototype, 'start', async function (this: Output) {
			await start.call(this);
			if (phase === 'mux startup') retirement.abort(reason);
		});
		const finalize = Output.prototype.finalize;
		const finalizeOutput = context.mock.method(Output.prototype, 'finalize', async function (this: Output) {
			await finalize.call(this);
			if (phase === 'mux finalization') stale = true;
		});
		const slice = Blob.prototype.slice;
		let retiredReads = 0;
		const readMetadata = context.mock.method(Blob.prototype, 'slice', function (this: Blob, ...bounds: Parameters<Blob['slice']>) {
			if (stale) retiredReads += 1;
			return slice.call(this, ...bounds);
		});
		const packets = context.mock.method(EncodedPacketSink.prototype, 'packets');
		const cancel = context.mock.method(Output.prototype, 'cancel');
		const dispose = context.mock.method(Input.prototype, 'dispose');
		try {
			await assert.rejects(muxSoundscaperVideoAudio({ ...request, signal: retirement.signal, assertCurrent() {
				if (stale) throw reason;
			} }), error => error === reason);
		} finally {
			dispose.mock.restore();
			cancel.mock.restore();
			packets.mock.restore();
			readMetadata.mock.restore();
			finalizeOutput.mock.restore();
			startOutput.mock.restore();
			inspectAudio.mock.restore();
			inspectPictureConfig.mock.restore();
			inspectPictureTrack.mock.restore();
		}
		assert.equal(inspectPictureConfig.mock.callCount(), phase === 'picture track discovery' ? 0 : 1);
		assert.equal(inspectAudio.mock.callCount(), phase === 'picture track discovery' ? 0 : 1);
		assert.equal(retiredReads, 0);
		assert.equal(cancel.mock.callCount(), phase === 'mux finalization' ? 0 : 1);
		assert.equal(dispose.mock.callCount(), 2);
		assert.equal(startOutput.mock.callCount(), phase === 'mux startup' || phase === 'mux finalization' ? 1 : 0);
		assert.equal(packets.mock.callCount(), phase === 'mux finalization' ? 2 : 0);

		const output = await muxSoundscaperVideoAudio(request);
		const reopened = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([output])) });
		try {
			const video = await reopened.getPrimaryVideoTrack();
			const sound = await reopened.getPrimaryAudioTrack();
			assert.ok(video && sound);
			const packet = await new EncodedPacketSink(video).getFirstPacket();
			const soundConfig = await sound.getDecoderConfig();
			assert.deepEqual(packet?.data, originalPacket);
			assert.deepEqual([soundConfig?.codec, soundConfig?.sampleRate, soundConfig?.numberOfChannels], ['mp4a.40.2', 48_000, 2]);
		} finally { reopened.dispose(); }
	});
}

void test('bundled video updates finalized movie metadata without copying it into a Blob', async context => {
	const { picture, originalPacket } = await pictureOnly();
	const audio = new Blob([Uint8Array.from(aacLcM4a48_000Fixture())], { type: 'audio/mp4' });
	const metadata = new WeakSet<Blob>();
	let copiedMetadataBytes = 0;
	let metadataReads = 0;
	const BlobConstructor = globalThis.Blob;
	const slice = BlobConstructor.prototype.slice;
	const observation = context.mock.method(BlobConstructor.prototype, 'slice', function (this: Blob, start?: number, end?: number, type?: string) {
		if (metadata.has(this)) ++metadataReads;
		return slice.call(this, start, end, type);
	});
	globalThis.Blob = new Proxy(BlobConstructor, {
		construct(target, args, newTarget) {
			const created = Reflect.construct(target, args, newTarget) as Blob;
			const parts: unknown = args[0];
			const bytes: unknown = Array.isArray(parts) ? parts[0] : undefined;
			if (bytes instanceof Uint8Array && bytes.byteLength >= 8
				&& new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4) === 0x6d6f6f76) {
				copiedMetadataBytes += bytes.byteLength;
				metadata.add(created);
			}
			return created;
		},
	});
	const delivered = await muxSoundscaperVideoAudio({
		format: 'mp4', codec: 'aac', picture, audio, width: 64, height: 32, frameRate: { num: 30, den: 1 },
		videoFrameCount: 1, frameCount: 1_600, channelCount: 2, maximumOutputBytes: 64_000,
	}).finally(() => { globalThis.Blob = BlobConstructor; observation.mock.restore(); });
	const movie = Buffer.from(delivered);
	const edit = movie.indexOf('elst');
	assert.ok(edit >= 0);
	assert.equal(movie.readUInt32BE(edit + 12), 1_920);
	assert.equal(movie.readInt32BE(edit + 16), 2_048);
	const original = new Input({ formats: ALL_FORMATS, source: new BlobSource(audio) });
	const reopened = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([delivered])) });
	try {
		const video = await reopened.getPrimaryVideoTrack();
		assert.ok(video);
		assert.deepEqual((await new EncodedPacketSink(video).getFirstPacket())?.data, originalPacket);
		assert.deepEqual(await audioPackets(reopened), await audioPackets(original));
	} finally { reopened.dispose(); original.dispose(); }
	context.diagnostic(`${String(copiedMetadataBytes)} bytes copied into a metadata Blob and ${String(metadataReads)} header reads from it`);
	assert.deepEqual({ copiedMetadataBytes, metadataReads }, { copiedMetadataBytes: 0, metadataReads: 0 });
});

async function audioPackets(input: Input) {
	const track = await input.getPrimaryAudioTrack();
	assert.ok(track);
	const packets: Uint8Array[] = [];
	for await (const packet of new EncodedPacketSink(track).packets()) packets.push(packet.data);
	return packets;
}

async function pictureOnly() {
	const source = new Input({ formats: ALL_FORMATS, source: new BlobSource(unequalAvPreviewFixture(2)) });
	try {
		const video = await source.getPrimaryVideoTrack();
		assert.ok(video);
		const packet = await new EncodedPacketSink(video).getFirstPacket();
		const decoderConfig = await video.getDecoderConfig();
		assert.ok(packet && decoderConfig);
		const target = new BufferTarget();
		const output = new Output({ target, format: new Mp4OutputFormat() });
		const stream = new EncodedVideoPacketSource('avc');
		output.addVideoTrack(stream, { frameRate: 30 });
		await output.start();
		await stream.add(packet, { decoderConfig });
		stream.close();
		await output.finalize();
		assert.ok(target.buffer);
		return { picture: new Blob([target.buffer]), originalPacket: packet.data };
	} finally { source.dispose(); }
}
