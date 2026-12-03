/* SPDX-License-Identifier: AGPL-3.0-only */
import { openAsBlob } from 'node:fs';
import { open, stat, writeFile, type FileHandle } from 'node:fs/promises';
import {
	ADTS, MP4, QTFF, BufferSource, EncodedAudioPacketSource, EncodedPacket, EncodedPacketSink,
	FilePathSource, Input, Mp4OutputFormat, Output, StreamTarget,
} from 'mediabunny';
import { hasAdtsAudioSync } from './desktop-audio-decode-formats.ts';
import { exactAudioSpecificConfig } from './os-audio-codec-source-inspection.ts';

import { AAC_PACKET_FRAMES, supportsFdkAacGeometry } from './fdk-aac-geometry.ts';
import { AAC_RATES, exactHeAacAudioSpecificConfig, heAacAudioSpecificConfig } from '../src/common/editor/aac-export-profile.ts';
import { readIsoAudioPresentationEnd } from '../src/common/editor/iso-audio-presentation-edit.ts';
import { createIsoBoxReader, type IsoBox } from '../src/common/editor/iso-box-reader.ts';

type Geometry = Readonly<{ sampleRate: number; channelCount: number }>;
type DecodePlan = Geometry & Readonly<{
	coreRate: number; declaredRatio: number; maximumRatio: number;
	leadingFrames: number; decodedFrames: number; frameCount: number;
}>;
const MAXIMUM_TRIMMED_PREROLL = 8 * AAC_PACKET_FRAMES;
const ADTS_HEADER_BYTES = 7;
const ADTS_STAGING_BYTES = 128 * 1024;

/** Stage one contiguous AAC track using the core clock for ADTS framing. */
export async function writeFdkAdts(inputBytes: Uint8Array, adtsPath: string, maximumPcmBytes: number,
	signal?: AbortSignal): Promise<DecodePlan | null> {
	signal?.throwIfAborted();
	if (hasAdtsAudioSync(inputBytes)) {
		const raw = inspectRawAdts(inputBytes, maximumPcmBytes);
		if (!raw) return null;
		await writeFile(adtsPath, inputBytes, { flag: 'wx', mode: 0o600, signal });
		return raw;
	}
	await using file = await open(adtsPath, 'wx', 0o600);
	const input = new Input({ formats: [MP4, QTFF], source: new BufferSource(inputBytes) });
	try {
		const tracks = await input.getAudioTracks();
		const track = tracks.length === 1 ? tracks[0] : null;
		if (!track || await track.getCodec() !== 'aac') return null;
		const config = await track.getDecoderConfig();
		if (!config || !supportsFdkAacGeometry(config.sampleRate, config.numberOfChannels)) return null;
		const { sampleRate, numberOfChannels: channelCount } = config;
		let declaredRatio = 1;
		let mayExpand = false;
		const data = config.description;
		if (!data) return null;
		const description = ArrayBuffer.isView(data)
			? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
		if (exactHeAacAudioSpecificConfig(description, sampleRate, channelCount)) {
			declaredRatio = 2;
		} else {
			if (config.codec !== 'mp4a.40.2' || !exactAudioSpecificConfig(description, sampleRate, channelCount)) return null;
			mayExpand = description.byteLength === 2;
		}
		const coreRate = sampleRate / declaredRatio;
		const frequency = AAC_RATES.findIndex(rate => rate === coreRate);
		const packetFrames = AAC_PACKET_FRAMES * declaredRatio;
		const maximumRatio = mayExpand && channelCount <= 2 && AAC_RATES.some(rate => rate === sampleRate * 2)
			? 2 : declaredRatio;
		const staging = new Uint8Array(ADTS_STAGING_BYTES);
		let staged = 0;
		let decodedFrames = 0, endFrame = 0, firstFrame = 0;
		for await (const packet of new EncodedPacketSink(track).packets()) {
			signal?.throwIfAborted();
			const timestamp = packet.timestamp * sampleRate;
			const start = Math.round(timestamp);
			const duration = Math.round(packet.duration * sampleRate);
			if (decodedFrames === 0) firstFrame = start;
			if (!Number.isSafeInteger(start) || Math.abs(timestamp - start) > 0.01
				|| start !== firstFrame + decodedFrames || (decodedFrames !== 0 && start !== endFrame)
				|| duration < 1 || duration > packetFrames
				|| packet.byteLength < 1 || packet.byteLength > 8184) return null;
			decodedFrames += packetFrames;
			endFrame = start + duration;
			// The final PCM budget is for presented samples. Allow bounded
			// preroll and a partial last AAC packet in scratch.
			if (decodedFrames - MAXIMUM_TRIMMED_PREROLL - packetFrames > maximumPcmBytes / (channelCount * 4)) return null;
			const size = packet.byteLength + ADTS_HEADER_BYTES;
			if (size > staging.byteLength - staged) {
				await file.writeFile(staging.subarray(0, staged), { signal });
				staged = 0;
			}
			staging.set([0xff, 0xf1, 0x40 | frequency << 2 | channelCount >> 2,
				(channelCount & 3) << 6 | size >> 11, size >> 3, (size & 7) << 5 | 0x1f, 0xfc], staged);
			staged += ADTS_HEADER_BYTES;
			staging.set(packet.data, staged);
			staged += packet.byteLength;
		}
		const leadingFrames = Math.max(0, -firstFrame);
		if (declaredRatio === 2) {
			const source = inputBytes.buffer instanceof ArrayBuffer
				? new Uint8Array(inputBytes.buffer, inputBytes.byteOffset, inputBytes.byteLength) : Uint8Array.from(inputBytes);
			const presentationEnd = await readIsoAudioPresentationEnd(new Blob([source]), track.id, signal);
			if (presentationEnd !== null) endFrame = Math.min(endFrame, Math.round(presentationEnd * sampleRate));
		}
		const frameCount = endFrame - Math.max(0, firstFrame);
		if (leadingFrames > MAXIMUM_TRIMMED_PREROLL || frameCount < 1 || frameCount * channelCount * 4 > maximumPcmBytes) return null;
		if (staged) await file.writeFile(staging.subarray(0, staged), { signal });
		return { sampleRate, channelCount, coreRate, declaredRatio, maximumRatio, leadingFrames, decodedFrames, frameCount };
	} catch (error) {
		signal?.throwIfAborted();
		// A demuxer refusal is an open-format fallback. A scratch I/O error is terminal.
		if (error instanceof Error && 'code' in error) throw error;
		return null;
	} finally {
		input.dispose();
	}
}

function inspectRawAdts(bytes: Uint8Array, maximumPcmBytes: number): DecodePlan | null {
	const profile = bytes[2]! >>> 6;
	const frequency = (bytes[2]! >>> 2) & 15;
	const channelCount = (bytes[2]! & 1) * 4 + (bytes[3]! >>> 6);
	const sampleRate = AAC_RATES[frequency];
	if (profile !== 1 || !sampleRate || !supportsFdkAacGeometry(sampleRate, channelCount)) return null;
	const format = bytes[2]! & 0xfd;
	const channelBits = bytes[3]! & 0xc0;
	const mpegId = bytes[1]! & 8;
	let frameCount = 0;
	for (let offset = 0; offset < bytes.length;) {
		if (bytes.length - offset < ADTS_HEADER_BYTES || bytes[offset] !== 0xff
			|| (bytes[offset + 1]! & 0xfe) !== (0xf0 | mpegId) || (bytes[offset + 2]! & 0xfd) !== format
			|| (bytes[offset + 3]! & 0xc0) !== channelBits || (bytes[offset + 6]! & 3) !== 0) return null;
		const length = ((bytes[offset + 3]! & 3) << 11) | (bytes[offset + 4]! << 3) | (bytes[offset + 5]! >>> 5);
		const header = adtsHeaderLength(bytes[offset + 1]!);
		if (length <= header || length > bytes.length - offset) return null;
		frameCount += AAC_PACKET_FRAMES;
		if (frameCount * channelCount * 4 > maximumPcmBytes) return null;
		offset += length;
	}
	const maximumRatio = channelCount <= 2 && AAC_RATES.some(rate => rate === sampleRate * 2) ? 2 : 1;
	return { sampleRate, channelCount, coreRate: sampleRate, declaredRatio: 1, maximumRatio,
		leadingFrames: 0, decodedFrames: frameCount, frameCount };
}

function adtsHeaderLength(flags: number): number {
	return ADTS_HEADER_BYTES + ((flags & 1) === 0 ? 2 : 0);
}

/** Write AAC priming as an MP4 edit, and remove trailing padding from the presentation duration. */
export async function muxFdkAac(adtsPath: string, outputPath: string, geometry: Geometry,
	frameCount: number, delay: number, maximumBytes: number, he: boolean, signal?: AbortSignal): Promise<void> {
	signal?.throwIfAborted();
	const { sampleRate, channelCount } = geometry;
	const ratio = he ? 2 : 1;
	const packetFrames = AAC_PACKET_FRAMES * ratio;
	const mediaFrames = Math.ceil(frameCount / ratio) * ratio;
	const input = new Input({ formats: [ADTS], source: new FilePathSource(adtsPath, { maxCacheSize: 256 * 1024 }) });
	await using file = await open(outputPath, 'wx', 0o600);
	const writable = new WritableStream<import('mediabunny').StreamTargetChunk>({
		async write({ data, position }) {
			signal?.throwIfAborted();
			if (position + data.byteLength > maximumBytes) throw new RangeError('The AAC/M4A output exceeds its byte bound.');
			const wrote = await file.write(data, 0, data.byteLength, position);
			if (wrote.bytesWritten !== data.byteLength) throw new Error('The M4A scratch write was incomplete.');
		},
	});
	const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new StreamTarget(writable) });
	const source = new EncodedAudioPacketSource('aac');
	output.addAudioTrack(source);
	try {
		const track = await input.getPrimaryAudioTrack();
		const config = await track?.getDecoderConfig();
		if (!track || !config || config.codec !== 'mp4a.40.2' || config.sampleRate !== sampleRate / ratio
			|| config.numberOfChannels !== channelCount) throw new Error('The FDK AAC output geometry changed.');
		// The AAC core clock is the media timescale. The explicit SBR extension
		// carries the reconstructed sample rate for decoders.
		const decoderConfig = he ? { ...config,
			description: heAacAudioSpecificConfig(sampleRate, channelCount) } : config;
		await output.start();
		let encodedFrames = 0;
		let adtsBytes = 0;
		for await (const packet of new EncodedPacketSink(track).packets()) {
			signal?.throwIfAborted();
			const frame = encodedFrames - delay;
			if (frame >= frameCount || Math.round(packet.duration * sampleRate) !== packetFrames) {
				throw new Error('The FDK AAC output has unexpected packets.');
			}
			const duration = Math.min(packetFrames, mediaFrames - frame);
			// An explicit ASC makes the MP4 muxer expect raw access units.
			const data = he ? packet.data.subarray(adtsHeaderLength(packet.data[1]!)) : packet.data;
			await source.add(new EncodedPacket(data, 'key', frame / sampleRate, duration / sampleRate),
				encodedFrames === 0 ? { decoderConfig } : undefined);
			encodedFrames += packetFrames;
			adtsBytes += packet.byteLength;
		}
		if (adtsBytes !== (await stat(adtsPath)).size) throw new Error('The FDK AAC output has unexpected packets.');
		if (encodedFrames !== Math.ceil((delay + frameCount) / packetFrames) * packetFrames) {
			throw new Error('The FDK AAC output does not cover the PCM source.');
		}
		await output.finalize();
		if (he) await writeHeAacPresentationDuration(file, outputPath, frameCount, sampleRate, signal);
	} catch (error) {
		if (output.state !== 'finalized') await output.cancel();
		throw error;
	} finally {
		input.dispose();
	}
}

/** Core-clock samples are pairs of PCM frames. Use the movie clock for an odd presentation end. */
async function writeHeAacPresentationDuration(file: FileHandle, path: string, frames: number, rate: number,
	signal?: AbortSignal): Promise<void> {
	const movieFile = await openAsBlob(path);
	const { boxes, read } = createIsoBoxReader(movieFile, signal);
	const one = (fields: readonly IsoBox[], type: string): IsoBox => {
		const matches = fields.filter(box => box.type === type);
		if (matches.length !== 1) throw new Error(`The HE-AAC v1 output has an invalid ${type} box.`);
		return matches[0]!;
	};
	const children = async (box: IsoBox) => await boxes(box.start, box.end);
	const movie = await children(one(await boxes(0, movieFile.size), 'moov'));
	const track = await children(one(movie, 'trak'));
	const mvhd = one(movie, 'mvhd');
	const elst = one(await children(one(track, 'edts')), 'elst');
	const tkhd = one(track, 'tkhd');
	const mvhdBytes = await read(mvhd.start, 32, mvhd.end);
	const tkhdBytes = await read(tkhd.start, 29, tkhd.end);
	const edit = await read(elst.start, 12, elst.end);
	const movieVersion = mvhdBytes.getUint8(0), trackVersion = tkhdBytes.getUint8(0), editVersion = edit.getUint8(0);
	if (movieVersion > 1 || trackVersion > 1 || editVersion > 1 || edit.getUint32(4) !== 1) {
		throw new Error('The HE-AAC v1 output has an invalid presentation edit.');
	}
	const timescale = mvhdBytes.getUint32(movieVersion ? 20 : 12);
	const duration = Math.round(frames * timescale / rate);
	if (!Number.isSafeInteger(duration) || duration < 1 || duration > 0xffff_ffff
		|| Math.round(duration * rate / timescale) !== frames) {
		throw new RangeError('The HE-AAC v1 presentation duration is outside its movie clock.');
	}
	for (const [offset, version] of [
		[mvhd.start + (movieVersion ? 24 : 16), movieVersion],
		[tkhd.start + (trackVersion ? 28 : 20), trackVersion],
		[elst.start + 8, editVersion],
	] as const) {
		signal?.throwIfAborted();
		const data = new Uint8Array(version ? 8 : 4);
		new DataView(data.buffer).setUint32(version ? 4 : 0, duration);
		if ((await file.write(data, 0, data.length, offset)).bytesWritten !== data.length) {
			throw new Error('The HE-AAC v1 presentation duration write was incomplete.');
		}
	}
}
