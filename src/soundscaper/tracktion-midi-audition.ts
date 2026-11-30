/* SPDX-License-Identifier: AGPL-3.0-only */

import { midiBuiltinChannelCount, midiPanGains } from '../common/editor/engine/midi-channel-pan.ts';
import { compileMidiExpression } from '../common/editor/engine/midi-expression.ts';
import type { EngineMidiNotePreview } from '../common/editor/engine/public-api.ts';
import { inspectWavBlobPcm } from '../common/editor/wav-import.js';
import { createWavBlobPcmChunkReader } from '../common/editor/wav-pcm-chunk-reader.ts';
import { serializeTracktionOperations } from './tracktion-desktop-project-archive.ts';
import type { TracktionEditorPlayback } from './tracktion-editor-playback.ts';
import { isTracktionOscillator } from './tracktion-midi-audition-contract.ts';

type AuditionPort = Pick<TracktionEditorPlayback, 'renderMidiAudition' | 'warmMidiAudition'>;

export function tracktionMidiAudition({ renderMidiAudition, warmMidiAudition }: AuditionPort): Partial<EngineMidiNotePreview> {
	if (!renderMidiAudition) return {};
	const serialize = serializeTracktionOperations();
	return {
		prepareMidiNotePreview(instrument) {
			if (isTracktionOscillator(instrument)) warmMidiAudition?.();
		},
		async renderMidiNotePreview(score, instrument, sampleRate, frames, signal) {
			if (!isTracktionOscillator(instrument)) return null;
			return await serialize(async () => {
				signal?.throwIfAborted();
				const note = score.notes[0];
				if (!note) throw new Error('The Tracktion piano audition is missing its note.');
				const expression = compileMidiExpression(score.interchange?.events ?? [])[note.channel]!.states.at(-1)!;
				const channels = midiBuiltinChannelCount(score);
				const [left, right] = channels === 2 ? midiPanGains(expression.pan) : [1, 1];
				const gain = expression.volume * expression.expression;
				const pcm = await renderMidiAudition({ waveform: instrument, sampleRate, pitch: note.pitch,
					bend: 12 * Math.log2(expression.bendRatio), left: left * gain, right: right * gain });
				signal?.throwIfAborted();
				const source = new Blob([pcm]);
				const descriptor = await inspectWavBlobPcm(source, { signal });
				if (descriptor.sampleFormat !== 'float32' || descriptor.sampleRate !== sampleRate
					|| descriptor.frameCount !== frames || descriptor.channelCount !== 2) {
					throw new Error('Tracktion returned unexpected piano audition PCM.');
				}
				const reader = createWavBlobPcmChunkReader(source, { descriptor });
				const audio = Array.from({ length: channels }, () => new Float32Array(frames));
				for (let index = 0; index < reader.chunkCount; index++) {
					const chunk = await reader.readChunk(index, { signal });
					for (const [channel, output] of audio.entries()) output.set(chunk.channels[channel]!, chunk.frameOffset);
				}
				return audio;
			});
		},
	};
}
