/*
 * Real-time host for the bitcrusher. All of the signal work lives in the
 * shared DSP core, so this file only owns the AudioWorklet lifecycle.
 */

import { createBitcrusherProcessor } from './first-party-effects/bitcrusher/dsp.js';
import { EffectPlaybackRun, effectPlaybackRunParameter } from './effect-playback-run.ts';

const PROCESSOR_NAME = 'kw-audio-bitcrusher';

export class BitcrusherProcessor extends (globalThis.AudioWorkletProcessor || class {}) {
	static get parameterDescriptors() { return [effectPlaybackRunParameter]; }

	constructor(options = {}) {
		super();
		const settings = options.processorOptions || {};
		this.processor = createBitcrusherProcessor({
			sampleRate: globalThis.sampleRate,
			channelCount: Math.min(32, Math.max(1, Number(settings.channelCount) || 2)),
			params: settings.params || {},
			seed: settings.seed,
		});
		this.playback = new EffectPlaybackRun(() => this.processor.reset(),
			(inputs, output, frames) => this.processor.processBlock(inputs[0] || [], output, frames));
		if (this.port) {
			this.port.onmessage = (event) => {
				const message = event?.data;
				if (message?.type === 'configure') this.processor.updateParams(message.params || {});
				else if (message?.type === 'reset') this.processor.reset();
			};
		}
	}

	process(inputs, outputs, parameters) {
		this.playback.process(inputs, outputs[0] || [], parameters?.playbackRun);
		return true;
	}
}

if (typeof globalThis.registerProcessor === 'function') {
	globalThis.registerProcessor(PROCESSOR_NAME, BitcrusherProcessor);
}

export { PROCESSOR_NAME as BITCRUSHER_WORKLET_NAME };
