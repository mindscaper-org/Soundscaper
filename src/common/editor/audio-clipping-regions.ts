/* SPDX-License-Identifier: AGPL-3.0-only */

import { validateAnalysisChannels } from './audio-spectrum.ts';

// Include the positive signed PCM16 endpoint, matching Audacity's MAX_AUDIO.
export const AUDIO_CLIPPING_FULL_SCALE_THRESHOLD = 1 - 1 / 32_768;

interface ClippingOptions {
	readonly threshold?: number;
	readonly minimumConsecutiveSamples?: number;
}

export interface AudioClippingRegion {
	readonly startFrame: number;
	readonly endFrame: number;
	readonly frameCount: number;
	readonly clippedSamples: number;
	readonly peakAmplitude: number;
}

/** Admit consecutive runs per channel, then report their linked time ranges. */
export function findAudioClippingRegions(channels: readonly Float32Array[], options: ClippingOptions = {}): readonly AudioClippingRegion[] {
	validateAnalysisChannels(channels);
	const threshold = Number(options.threshold ?? AUDIO_CLIPPING_FULL_SCALE_THRESHOLD);
	const minimumConsecutiveSamples = Number(options.minimumConsecutiveSamples ?? 3);
	if (!Number.isFinite(threshold) || threshold <= 0) throw new RangeError('Clipping threshold must be positive.');
	if (!Number.isSafeInteger(minimumConsecutiveSamples) || minimumConsecutiveSamples <= 0) {
		throw new RangeError('Minimum consecutive clipping samples must be positive.');
	}
	if (channels.length === 1) return monoClippingRegions(channels[0]!, threshold, minimumConsecutiveSamples);
	const frameCount = channels[0]!.length;
	// One byte per rendered frame bounds the union independently of how many
	// overlapping channel runs qualify, without allocating an object per run.
	let covered: Uint8Array | undefined;
	for (const channel of channels) {
		let start = -1;
		for (let frame = 0; frame <= frameCount; frame++) {
			if (frame < frameCount && Math.abs(channel[frame]!) >= threshold) {
				if (start < 0) start = frame;
			} else if (start >= 0) {
				if (frame - start >= minimumConsecutiveSamples) (covered ??= new Uint8Array(frameCount)).fill(1, start, frame);
				start = -1;
			}
		}
	}
	if (!covered) return Object.freeze([]);
	const regions: AudioClippingRegion[] = [];
	let start = -1;
	let peakAmplitude = 0;
	let clippedSamples = 0;
	for (let frame = 0; frame <= frameCount; frame++) {
		if (covered[frame]) {
			if (start < 0) start = frame;
			for (const channel of channels) {
				const amplitude = Math.abs(channel[frame]!);
				peakAmplitude = Math.max(peakAmplitude, amplitude);
				if (amplitude >= threshold) clippedSamples++;
			}
		} else if (start >= 0) {
			regions.push(Object.freeze({ startFrame: start, endFrame: frame,
				frameCount: frame - start, clippedSamples, peakAmplitude }));
			start = -1;
			peakAmplitude = 0;
			clippedSamples = 0;
		}
	}
	return Object.freeze(regions);
}

function monoClippingRegions(channel: Float32Array, threshold: number, minimum: number): readonly AudioClippingRegion[] {
	const regions: AudioClippingRegion[] = [];
	let startFrame = -1, peakAmplitude = 0;
	for (let frame = 0; frame <= channel.length; frame++) {
		const amplitude = frame < channel.length ? Math.abs(channel[frame]!) : 0;
		if (amplitude >= threshold) {
			if (startFrame < 0) startFrame = frame;
			peakAmplitude = Math.max(peakAmplitude, amplitude);
		} else if (startFrame >= 0) {
			const frameCount = frame - startFrame;
			if (frameCount >= minimum) regions.push(Object.freeze({
				startFrame, endFrame: frame, frameCount, clippedSamples: frameCount, peakAmplitude,
			}));
			startFrame = -1;
			peakAmplitude = 0;
		}
	}
	return Object.freeze(regions);
}
