/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineRenderMixOptions, EngineSourceBufferInput } from './public-api.ts';

export interface ProductAudioMix {
	readonly channels: readonly Float32Array[];
	readonly sampleRate: number;
	readonly frameCount: number;
}

export type ProductAudioMixRenderer = (project: unknown, range: EngineRenderMixOptions, signal: AbortSignal | null,
	stagedSources?: EngineSourceBufferInput) => Promise<ProductAudioMix | null>;

/** Expose engine-buffer geometry without copying the renderer's PCM. */
export function productAudioBufferView(rendered: ProductAudioMix) {
	return {
		...rendered,
		length: rendered.frameCount,
		numberOfChannels: rendered.channels.length,
		getChannelData(channel: number) {
			const samples = rendered.channels[channel];
			if (!samples) throw new RangeError('The product render has no such channel.');
			return samples;
		},
	};
}
