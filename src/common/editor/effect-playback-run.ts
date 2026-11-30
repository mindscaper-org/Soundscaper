/* SPDX-License-Identifier: AGPL-3.0-only */

export const MAX_EFFECT_PLAYBACK_RUN = 16_777_216;
export const effectPlaybackRunParameter = {
	name: 'playbackRun', defaultValue: 1, minValue: 0, maxValue: MAX_EFFECT_PLAYBACK_RUN, automationRate: 'a-rate',
};

type EffectInputs = readonly (readonly Float32Array[])[];
type EffectOutput = readonly Float32Array[];

/** Reset retained DSP on the first frame of a new source schedule. */
export class EffectPlaybackRun {
	private current = 1;

	constructor(private readonly reset: () => void,
		private readonly render: (inputs: EffectInputs, output: EffectOutput, frames: number) => void) {}

	process(inputs: EffectInputs, output: EffectOutput, runs?: Float32Array): void {
		const frames = output[0]?.length ?? 0;
		if (!frames) return;
		if (!runs || runs.length === 1) {
			this.processSpan(inputs, output, frames, runs?.[0] ?? 1);
			return;
		}
		// A source can start partway through a render quantum.
		for (let start = 0; start < frames;) {
			const run = runs[start]!;
			let end = start + 1;
			while (end < frames && runs[end] === run) end++;
			this.processSpan(inputs.map(channels => channels.map(channel => channel.subarray(start, end))),
				output.map(channel => channel.subarray(start, end)), end - start, run);
			start = end;
		}
	}

	private processSpan(inputs: EffectInputs, output: EffectOutput, frames: number, run: number): void {
		if (run !== this.current) {
			if (run) this.reset();
			this.current = run;
		}
		if (run) this.render(inputs, output, frames);
		else for (const channel of output) channel.fill(0);
	}
}
