/* SPDX-License-Identifier: AGPL-3.0-only */

import { raceAbortableRead } from '../foundation/abort-race.ts';
import { MATROSKA_TRACK_HEADER_PREFIX_BYTES, inspectMatroskaAudioTracks, primaryMatroskaAudioTrack } from './matroska-audio-tracks.ts';
import type { BrowserContainerAudioSample } from './browser-container-audio-decode.ts';

const MAXIMUM_PCM_BYTES = 128 * 1024 * 1024;
const MAXIMUM_PACKET_FRAMES = 65_536;
const MAXIMUM_CHANNELS = 32;

interface MatroskaPcm {
	readonly sampleRate: number;
	readonly channels: readonly Float32Array[];
}

interface MatroskaDecodeOptions<Native> {
	readonly signal?: AbortSignal;
	readonly decodeNative?: (encoded: ArrayBuffer, sampleRate: number | null) => Promise<Native>;
}

/** Decode the authored primary audio of a standalone Matroska recording. */
export async function decodeBrowserMatroskaAudio<Native = never>(file: Blob, options: MatroskaDecodeOptions<Native> = {}):
	Promise<Readonly<{ pcm: MatroskaPcm } | { native: Native }> | null> {
	const { signal, decodeNative } = options;
	const { AudioSampleSink, BlobSource, Input, MATROSKA, UnsupportedInputFormatError } = await import('mediabunny');
	signal?.throwIfAborted();
	const input = new Input({ source: new BlobSource(file, { maxCacheSize: 4 * 1024 * 1024, useStreamReader: false }),
		formats: [MATROSKA] });
	const dispose = (): void => input.dispose();
	signal?.addEventListener('abort', dispose, { once: true });
	try {
		try { await raceAbortableRead(() => input.getFormat(), signal); }
		catch (error) {
			if (error instanceof UnsupportedInputFormatError) return null;
			throw error;
		}
		const [tracks, header] = await Promise.all([
			input.getAudioTracks(), raceAbortableRead(() => file.slice(0, MATROSKA_TRACK_HEADER_PREFIX_BYTES).arrayBuffer(), signal),
		]);
		const headers = inspectMatroskaAudioTracks(new Uint8Array(header));
		const selected = headers ? primaryMatroskaAudioTrack(headers) : null;
		const track = headers ? tracks.find(item => item.id === selected?.number) : await input.getPrimaryAudioTrack();
		if (!track) throw new Error('The Matroska file has no enabled audio track.');
		const [codec, rate, count, timeResolution, firstTimestamp, end] = await Promise.all([
			track.getCodec(), track.getSampleRate(), track.getNumberOfChannels(), track.getTimeResolution(),
			track.getFirstTimestamp(), track.computeDuration(),
		]);
		signal?.throwIfAborted();
		const minimumBytes = Math.max(0, end - Math.max(0, firstTimestamp)) * rate * count * Float32Array.BYTES_PER_ELEMENT;
		let reviewedOpus = false;
		if (codec === 'opus') {
			const { preferContainerOpusPreSkipDecoder } = await import('./browser-container-opus-decoder.ts');
			reviewedOpus = await preferContainerOpusPreSkipDecoder(track, signal, { source: file });
		} else if (codec === 'mp3' || codec === 'flac' || codec === 'vorbis') {
			const config = await track.getDecoderConfig();
			const { preferReviewedAudioImportDecoder } = await import('./browser-reviewed-streamed-audio-decoders.ts');
			if (config && preferReviewedAudioImportDecoder(codec, config)) track.getDecoderConfig = () => Promise.resolve(config);
		}
		const canDecode = await track.canDecode();
		if (decodeNative && headers?.length === 1 && (!canDecode || minimumBytes > MAXIMUM_PCM_BYTES)) {
			const nativeRate = codec === 'aac' && await track.getCodecParameterString() !== 'mp4a.40.2' ? null : rate;
			const encoded = await raceAbortableRead(() => file.arrayBuffer(), signal);
			const native = await raceAbortableRead(() => decodeNative(encoded, nativeRate), signal);
			return Object.freeze({ native });
		}
		if (!canDecode) throw new Error('This browser cannot decode the selected Matroska audio codec.');
		if (minimumBytes > MAXIMUM_PCM_BYTES) throw new RangeError('The selected Matroska audio track exceeds the decoded size limit.');
		const padding = reviewedOpus
			? await (await import('./matroska-opus-end-padding.ts')).readMatroskaOpusEndPadding(file, track.id, signal) : 0;
		const source = new AudioSampleSink(track).samples();
		const samples = codec === 'vorbis'
			? (await import('./browser-vorbis-decoder.ts')).canonicalVorbisSamples(source, count) : source;
		return Object.freeze({ pcm: await collectMatroskaPcm(samples, Math.max(0, firstTimestamp), timeResolution, padding, signal) });
	} catch (error) {
		signal?.throwIfAborted();
		throw error;
	} finally {
		signal?.removeEventListener('abort', dispose);
		dispose();
	}
}

async function collectMatroskaPcm(samples: AsyncIterable<BrowserContainerAudioSample>, origin: number,
	timeResolution: number, padding: number, signal?: AbortSignal): Promise<MatroskaPcm> {
	const chunks: { start: number; channels: Float32Array[] }[] = [];
	let end = 0, sampleRate = 0, channelCount = 0;
	for await (const sample of samples) {
		try {
			signal?.throwIfAborted();
			sampleRate ||= sample.sampleRate;
			channelCount ||= sample.numberOfChannels;
			if (!Number.isSafeInteger(sampleRate) || sampleRate < 1 || sampleRate > 768_000 || sampleRate !== sample.sampleRate
				|| !Number.isSafeInteger(channelCount) || channelCount < 1 || channelCount > MAXIMUM_CHANNELS
				|| channelCount !== sample.numberOfChannels || !Number.isSafeInteger(sample.numberOfFrames)
				|| sample.numberOfFrames < 1 || sample.numberOfFrames > MAXIMUM_PACKET_FRAMES) {
				throw new RangeError('The Matroska audio samples have unsupported or changing geometry.');
			}
			let start = Math.round((sample.timestamp - origin) * sampleRate);
			if (!Number.isSafeInteger(start) || !Number.isFinite(timeResolution) || timeResolution <= 0) {
				throw new RangeError('The Matroska audio sample timestamp is invalid.');
			}
			// Block timestamps can be rounded to segment ticks independently of PCM frames.
			if (Math.abs(start - end) <= Math.ceil(sampleRate / timeResolution)) start = end;
			if (end > 0 && start < end) throw new RangeError('The Matroska audio samples overlap.');
			const frameOffset = Math.max(0, -start);
			const frameCount = sample.numberOfFrames - frameOffset;
			if (frameCount <= 0) continue;
			start += frameOffset;
			end = start + frameCount;
			if (end * channelCount * Float32Array.BYTES_PER_ELEMENT > MAXIMUM_PCM_BYTES) {
				throw new RangeError('The selected Matroska audio track exceeds the decoded size limit.');
			}
			const channels = Array.from({ length: channelCount }, (_, planeIndex) => {
				const channel = new Float32Array(frameCount);
				sample.copyTo(channel, { planeIndex, format: 'f32-planar', frameOffset, frameCount });
				return channel;
			});
			chunks.push({ start, channels });
		} finally { sample.close(); }
	}
	signal?.throwIfAborted();
	const frameCount = end - padding;
	if (frameCount < 1) throw new Error('The Matroska audio track produced no playable samples.');
	const channels = Array.from({ length: channelCount }, (_, index) => {
		const channel = new Float32Array(frameCount);
		for (const chunk of chunks) {
			if (chunk.start < frameCount) channel.set(chunk.channels[index]!.subarray(0, frameCount - chunk.start), chunk.start);
		}
		return channel;
	});
	return Object.freeze({ channels: Object.freeze(channels), sampleRate });
}
