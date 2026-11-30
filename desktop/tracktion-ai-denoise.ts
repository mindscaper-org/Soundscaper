/* SPDX-License-Identifier: AGPL-3.0-only */

import { aiDenoiseLatencyFrames, type AiDenoiseBlock } from '../src/common/editor/first-party-effects/ai-denoise/contract.ts';
import { AiDenoiseStream } from '../src/common/editor/first-party-effects/ai-denoise/stream.ts';
import type { TracktionOfflineEffectInstance, TracktionStereoBlock } from './tracktion-offline-effects.ts';

export interface TracktionAiDenoisePort {
	process(block: AiDenoiseBlock): Promise<unknown>;
	reset(): Promise<void>;
	close(): Promise<void>;
}

/** Adapt detached Tracktion blocks to the authenticated model’s PCM clock. */
export function createTracktionAiDenoiseInstance(port: TracktionAiDenoisePort, rate: number, width: 1 | 2):
	TracktionOfflineEffectInstance & { reset(): Promise<void> } {
	const queued: AiDenoiseBlock[] = [];
	const makeStream = () => new AiDenoiseStream(width, block => { queued.push(block); }, rate);
	let stream = makeStream();
	return {
		latencyFrames: aiDenoiseLatencyFrames(rate),
		async process(input: TracktionStereoBlock, output: TracktionStereoBlock) {
			stream.process(width === 1 ? [input[0]] : input, width === 1 ? [output[0]] : output);
			for (const block of queued) stream.receive(await port.process(block));
			queued.length = 0;
			if (width === 1) output[1].set(output[0]);
		},
		async reset() {
			await port.reset();
			queued.length = 0;
			stream = makeStream();
		},
		close: () => port.close(),
	};
}
