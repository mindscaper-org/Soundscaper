/* SPDX-License-Identifier: AGPL-3.0-only */
import {
	ALL_FORMATS, BlobSource, BufferSource, BufferTarget, EncodedAudioPacketSource, EncodedPacket,
	EncodedPacketSink, EncodedVideoPacketSource, Input, MovOutputFormat, Mp4OutputFormat, Output,
} from 'mediabunny';
import { AC3_ENCODER_DELAY, AC3_FRAME_SAMPLES, ac3EncodeBitrate, readAc3Syncframe } from '../common/editor/ac3/ac3-syncframes.ts';
import type { IsoBox } from '../common/editor/iso-box-reader.ts';
import { VIDEO_KEYFRAME_ENCODER_MAXIMUM_FRAME_COUNT } from '../common/editor/video-keyframe-encoder-admission.ts';
import { assertFiniteVideoKeyframeContainer } from '../common/editor/video-keyframe-video-container.ts';
import { confirmFileSizeWarning, type FileSizeWarningOptions } from '../common/editor/controller/shared/file-size-warning.ts';
import { isSafeIntegerInRange } from '../common/foundation/safe-integer-range.ts';

export const VIDEO_BUNDLED_AUDIO_SAMPLE_RATE = 48_000;
const AAC_PACKET_SAMPLES = 1024;
const FDK_PRIMING_SAMPLES = 2048;
const AC3_READ_BYTES = 64 * 1024;
const MAXIMUM_MOVIE_HEADERS = 8192;

interface BundledVideoMuxOptions extends FileSizeWarningOptions {
	readonly format: 'mp4' | 'mov';
	readonly codec: 'aac' | 'ac3';
	readonly audio: Blob;
	readonly width: number;
	readonly height: number;
	readonly frameRate: Readonly<{ num: number; den: number }>;
	readonly videoFrameCount: number;
	readonly channelCount: number;
	readonly frameCount: number;
	readonly maximumOutputBytes: number;
	readonly signal?: AbortSignal;
	readonly assertCurrent?: () => void;
}

/** Take custody of the encoded picture before audio encoding or size approval can yield. */
export function prepareSoundscaperVideoAudioMux(picture: Blob | Uint8Array) {
	const pictureInput = picture instanceof Uint8Array ? new Uint8Array(picture) : picture;
	return (options: BundledVideoMuxOptions) => muxDetachedVideoAudio(pictureInput, options);
}

/** Combine admitted H.264 picture and the exact independently encoded desktop audio. */
export async function muxSoundscaperVideoAudio(request: BundledVideoMuxOptions & { readonly picture: Blob | Uint8Array }): Promise<Uint8Array<ArrayBuffer>> {
	request.signal?.throwIfAborted();
	request.assertCurrent?.();
	return prepareSoundscaperVideoAudioMux(request.picture)(request);
}

async function muxDetachedVideoAudio(pictureInput: Blob | Uint8Array, request: BundledVideoMuxOptions): Promise<Uint8Array<ArrayBuffer>> {
	const pictureSize = pictureInput instanceof Uint8Array ? pictureInput.byteLength : pictureInput.size;
	const assertCurrent = () => { request.signal?.throwIfAborted(); request.assertCurrent?.(); };
	assertCurrent();
	await confirmFileSizeWarning(pictureSize + request.audio.size, request.maximumOutputBytes, 'Video export', request);
	assertCurrent();
	const picture = new Input({ formats: ALL_FORMATS,
		source: pictureInput instanceof Uint8Array ? new BufferSource(pictureInput) : new BlobSource(pictureInput) });
	const aac = request.codec === 'aac' ? new Input({ formats: ALL_FORMATS, source: new BlobSource(request.audio) }) : null;
	const format = request.format === 'mp4' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new MovOutputFormat({ fastStart: 'in-memory' });
	const target = new BufferTarget();
	const output = new Output({ target, format });
	const videoOutput = new EncodedVideoPacketSource('avc');
	const audioOutput = new EncodedAudioPacketSource(request.codec);
	const movieRate = request.frameRate.num / request.frameRate.den;
	output.addVideoTrack(videoOutput, { frameRate: movieRate });
	output.addAudioTrack(audioOutput);
	const delay = aac ? FDK_PRIMING_SAMPLES : AC3_ENCODER_DELAY;
	const packetFrames = aac ? AAC_PACKET_SAMPLES : AC3_FRAME_SAMPLES;
	try {
		const video = await picture.getPrimaryVideoTrack();
		assertCurrent();
		const videoConfig = await video?.getDecoderConfig();
		assertCurrent();
		const videoCodec = video && videoConfig && await video.getCodec();
		assertCurrent();
		const trackCount = videoCodec === 'avc' ? (await picture.getTracks()).length : 0;
		assertCurrent();
		if (!video || !videoConfig || videoCodec !== 'avc' || trackCount !== 1
			|| videoConfig.codedWidth !== request.width || videoConfig.codedHeight !== request.height) {
			throw new Error('The picture encoder did not produce the admitted AVC track.');
		}
		const aacTrack = await aac?.getPrimaryAudioTrack();
		assertCurrent();
		const audioConfig: AudioDecoderConfig | null | undefined = aac ? await aacTrack?.getDecoderConfig()
			: { codec: 'ac-3', sampleRate: VIDEO_BUNDLED_AUDIO_SAMPLE_RATE, numberOfChannels: request.channelCount };
		assertCurrent();
		if (!audioConfig || audioConfig.codec !== (aac ? 'mp4a.40.2' : 'ac-3') || (aac && !aacTrack)
			|| audioConfig.sampleRate !== VIDEO_BUNDLED_AUDIO_SAMPLE_RATE || audioConfig.numberOfChannels !== request.channelCount) {
			throw new Error('The bundled encoder did not produce the admitted video audio track.');
		}
		const timescale = await video.getTimeResolution();
		assertCurrent();
		const admitPictureTimestamp = createPictureTimestampAdmission(request, timescale);
		await output.start();
		assertCurrent();
		let videoPackets = 0;
		let pictureEnd = 0;
		for await (const packet of new EncodedPacketSink(video).packets()) {
			assertCurrent();
			if (videoPackets >= request.videoFrameCount) throw new Error('Video export contains extra picture frames.');
			admitPictureTimestamp(packet.timestamp);
			pictureEnd = Math.max(pictureEnd, packet.timestamp + packet.duration);
			await videoOutput.add(packet, videoPackets++ === 0 ? { decoderConfig: videoConfig } : undefined);
			assertCurrent();
		}
		if (videoPackets !== request.videoFrameCount) throw new Error('Video export contains fewer picture frames than planned.');
		const pictureEndTicks = Math.round(pictureEnd * timescale);
		if (!Number.isSafeInteger(pictureEndTicks)) {
			throw new Error('Video export has an invalid picture presentation clock.');
		}
		const rateNumerator = BigInt(request.frameRate.num);
		const plannedEnd = BigInt(videoPackets) * BigInt(request.frameRate.den) * BigInt(timescale);
		const endDifference = BigInt(pictureEndTicks) * rateNumerator - plannedEnd;
		// Timestamp and duration can each round to the encoded track clock.
		if (endDifference < -rateNumerator || endDifference > rateNumerator) {
			throw new Error('The picture presentation duration does not match the delivery plan.');
		}
		videoOutput.close();
		let audioPackets = 0;
		const rate = VIDEO_BUNDLED_AUDIO_SAMPLE_RATE;
		const maxPackets = Math.ceil((request.frameCount + delay) / packetFrames);
		const packets = aacTrack ? aacPackets(aacTrack) : ac3Packets(request, assertCurrent);
		for await (const bytes of packets) {
			assertCurrent();
			if (audioPackets >= maxPackets + (aac ? 1 : 0)) throw new Error('Video audio contains extra packets.');
			await audioOutput.add(new EncodedPacket(bytes, 'key', (audioPackets * packetFrames - delay) / rate,
				packetFrames / rate, audioPackets), audioPackets === 0 ? { decoderConfig: audioConfig } : undefined);
			assertCurrent();
			audioPackets++;
		}
		if (audioPackets < maxPackets) throw new Error('Video audio cannot cover the authored duration.');
		audioOutput.close();
		assertCurrent();
		await output.finalize();
		assertCurrent();
		if (!target.buffer) throw new Error('The video muxer returned no output.');
		const bytes = new Uint8Array(target.buffer);
		assertFiniteVideoKeyframeContainer(bytes, request.format);
		trimAudioPresentation(bytes, request, delay);
		await confirmFileSizeWarning(bytes.byteLength, Math.max(request.maximumOutputBytes, pictureSize + request.audio.size), 'Video export', request);
		assertCurrent();
		return bytes;
	} catch (error) {
		if (output.state !== 'finalized') await output.cancel().catch(() => undefined);
		throw error;
	} finally {
		picture.dispose();
		aac?.dispose();
	}
}

function createPictureTimestampAdmission(request: BundledVideoMuxOptions, timescale: number): (timestamp: number) => void {
	const { frameRate, videoFrameCount } = request;
	if (!isSafeIntegerInRange(timescale, 1)
		|| !isSafeIntegerInRange(videoFrameCount, 0) || videoFrameCount > VIDEO_KEYFRAME_ENCODER_MAXIMUM_FRAME_COUNT) {
		throw new Error('Video export has an invalid picture presentation clock.');
	}
	const rate = frameRate.num / frameRate.den;
	const numerator = BigInt(frameRate.num);
	const ticksPerFrameNumerator = BigInt(timescale) * BigInt(frameRate.den);
	const seen = new Uint8Array(videoFrameCount);
	return timestamp => {
		const slot = Math.round(timestamp * rate);
		const ticks = Math.round(timestamp * timescale);
		if (!Number.isSafeInteger(ticks) || !isSafeIntegerInRange(slot, 0) || slot >= seen.length || seen[slot] !== 0) {
			throw new Error('The picture frame timestamps do not match the delivery plan.');
		}
		const difference = BigInt(ticks) * numerator - BigInt(slot) * ticksPerFrameNumerator;
		// The encoded timestamp may round to the nearest container tick.
		if (difference < -numerator || difference > numerator) throw new Error('The picture frame timestamps do not match the delivery plan.');
		seen[slot] = 1;
	};
}

async function* aacPackets(track: NonNullable<Awaited<ReturnType<Input['getPrimaryAudioTrack']>>>) {
	for await (const packet of new EncodedPacketSink(track).packets()) yield packet.data;
}

async function* ac3Packets(request: BundledVideoMuxOptions, assertCurrent: () => void) {
	const { audio, channelCount } = request;
	if (audio.size === 0) return;
	const bitrate = ac3EncodeBitrate(channelCount);
	if (bitrate === undefined) throw new RangeError('Video AC-3 packets do not match the admitted track.');
	// This delivery admits only constant-bitrate 48 kHz AC-3, whose frames have an integral byte length.
	const frameBytes = bitrate * 1_000 * AC3_FRAME_SAMPLES / (8 * VIDEO_BUNDLED_AUDIO_SAMPLE_RATE);
	const blockBytes = AC3_READ_BYTES - AC3_READ_BYTES % frameBytes;
	let block = new Uint8Array(new ArrayBuffer(0));
	let start = 0;
	for (let offset = 0; offset < audio.size;) {
		assertCurrent();
		if (offset === start + block.byteLength) {
			start = offset;
			try { block = new Uint8Array(await audio.slice(offset, offset + blockBytes).arrayBuffer()); }
			finally { assertCurrent(); }
		}
		const local = offset - start;
		const frame = readAc3Syncframe(block, local);
		if (!frame || frame.channelCount !== channelCount || frame.bitrateKbps !== bitrate
			|| frame.sampleRate !== VIDEO_BUNDLED_AUDIO_SAMPLE_RATE || frameBytes > block.byteLength - local) {
			throw new RangeError('Video AC-3 packets do not match the admitted track.');
		}
		yield block.subarray(local, local + frameBytes);
		offset += frameBytes;
	}
}

/** Preserve the complete coded sample table, and bound the audio track's presented interval. */
function trimAudioPresentation(bytes: Uint8Array<ArrayBuffer>, request: BundledVideoMuxOptions, delay: number): void {
	const metadata = finalizedMovieBytes(bytes, request.signal);
	const view = new DataView(metadata.buffer, metadata.byteOffset, metadata.byteLength);
	const readBoxes = createFinalizedMovieBoxReader(view);
	const children = ({ start, end }: IsoBox) => readBoxes(start, end);
	const child = (boxes: readonly IsoBox[], type: string): IsoBox => {
		const box = boxes.find(candidate => candidate.type === type);
		if (!box) throw new Error(`Video output is missing ${type}.`);
		return box;
	};
	const movie = children(child(readBoxes(0, metadata.byteLength), 'moov'));
	const movieHeader = child(movie, 'mvhd');
	const tracks = movie.filter(box => box.type === 'trak');
	if (tracks.length !== 2) throw new Error('Video output requires one picture track and one audio track.');
	const videoHeader = child(children(tracks[0]!), 'tkhd');
	const audio = children(tracks[1]!);
	const audioHeader = child(audio, 'tkhd');
	const media = children(child(audio, 'mdia'));
	const handler = child(media, 'hdlr');
	const edits = child(children(child(audio, 'edts')), 'elst');
	const mediaInfo = media.find(box => box.type === 'minf');
	const sampleTable = mediaInfo && children(mediaInfo).find(box => box.type === 'stbl');
	const sampleDescription = sampleTable && children(sampleTable).find(box => box.type === 'stsd');
	const audioTag = request.codec === 'ac3' ? 0x61632d33 : 0x6d703461;
	if (!sampleDescription || view.getUint32(sampleDescription.start + 4) !== 1
		|| view.getUint32(sampleDescription.start + 12) !== audioTag || view.getUint32(handler.start + 8) !== 0x736f756e) {
		throw new Error('Video output contains an unexpected audio codec or track.');
	}
	const movieTimescaleOffset = movieHeader.start + (view.getUint8(movieHeader.start) === 1 ? 20 : 12);
	const movieTimescale = view.getUint32(movieTimescaleOffset);
	const duration = Math.round(request.frameCount * movieTimescale / VIDEO_BUNDLED_AUDIO_SAMPLE_RATE);
	const wideEdit = view.getUint8(edits.start) === 1;
	const firstEntry = edits.start + 8;
	const mediaStart = wideEdit ? Number(view.getBigInt64(firstEntry + 8)) : view.getInt32(firstEntry + 4);
	if (view.getUint32(edits.start + 4) !== 1 || mediaStart !== delay || duration < 1) {
		throw new Error('Video output has an unexpected audio presentation edit.');
	}
	writeDuration(firstEntry, duration, wideEdit);
	const tkhdDurationOffset = (box: IsoBox) => box.start + (view.getUint8(box.start) === 1 ? 28 : 20);
	const wideVideo = view.getUint8(videoHeader.start) === 1;
	const videoDuration = wideVideo ? Number(view.getBigUint64(tkhdDurationOffset(videoHeader))) : view.getUint32(tkhdDurationOffset(videoHeader));
	writeDuration(tkhdDurationOffset(audioHeader), duration, view.getUint8(audioHeader.start) === 1);
	writeDuration(movieTimescaleOffset + 4, Math.max(videoDuration, duration), view.getUint8(movieHeader.start) === 1);
	function writeDuration(offset: number, value: number, wide: boolean): void {
		if (!Number.isSafeInteger(value) || (!wide && value > 0xffff_ffff)) throw new Error('Video duration exceeds its container field.');
		if (wide) view.setBigUint64(offset, BigInt(value));
		else view.setUint32(offset, value);
	}
}

/** Inspect the completed mux buffer in place, within each parent box. */
function createFinalizedMovieBoxReader(view: DataView) {
	let headers = 0;
	return (start: number, end: number): IsoBox[] => {
		const boxes: IsoBox[] = [];
		for (let offset = start; offset < end;) {
			if (++headers > MAXIMUM_MOVIE_HEADERS || end - offset < 8) invalidMovieBox();
			const compactSize = view.getUint32(offset);
			const width = compactSize === 1 ? 16 : 8;
			if (end - offset < width) invalidMovieBox();
			const size = compactSize === 0 ? end - offset
				: compactSize === 1 ? Number(view.getBigUint64(offset + 8)) : compactSize;
			if (!Number.isSafeInteger(size) || size < width || size > end - offset) invalidMovieBox();
			const type = String.fromCharCode(view.getUint8(offset + 4), view.getUint8(offset + 5),
				view.getUint8(offset + 6), view.getUint8(offset + 7));
			boxes.push({ type, offset, start: offset + width, end: offset + size });
			offset += size;
		}
		return boxes;
	};
}

function invalidMovieBox(): never {
	throw new RangeError('The ISO media box geometry is invalid or exceeds its bounded inspection limit.');
}

/** Locate movie metadata in the muxer's already validated top-level box layout. */
function finalizedMovieBytes(bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal | undefined): Uint8Array<ArrayBuffer> {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	for (let offset = 0; offset < bytes.byteLength;) {
		signal?.throwIfAborted();
		const size = view.getUint32(offset);
		const end = size === 0 ? bytes.byteLength : offset + (size === 1 ? Number(view.getBigUint64(offset + 8)) : size);
		if (view.getUint32(offset + 4) === 0x6d6f6f76) return bytes.subarray(offset, end);
		offset = end;
	}
	throw new Error('Video output is missing moov.');
}
