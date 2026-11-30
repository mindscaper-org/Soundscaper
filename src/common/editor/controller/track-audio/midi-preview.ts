/* SPDX-License-Identifier: AGPL-3.0-only */
import { openThreadedMidiRenderer } from '../../engine/midi-threaded-renderer.ts';
import type { EngineMidiNotePreview, EnginePublicApi } from '../../engine/public-api.ts';
import type { MidiClipData, MidiInstrument } from '../../midi-model.ts';
import { raceAbortableRead } from '../../../foundation/abort-race.ts';

export async function previewMidiNote(engine: Pick<EnginePublicApi, 'getAudioContext' | 'getPlaybackDestination'> & Partial<EngineMidiNotePreview>,
	pitch: number, instrument: MidiInstrument, signal?: AbortSignal, openRenderer = openThreadedMidiRenderer, data?: MidiClipData): Promise<void> {
	const context = await raceAbortableRead(() => engine.getAudioContext(), signal, 'immediate');
	signal?.throwIfAborted();
	const frames = Math.round(context.sampleRate * 0.35);
	const score: MidiClipData = { ...data, version: 1, notes: [{ ...data?.notes[0], id: 'preview', pitch, startFrame: 0,
		durationFrames: frames, velocity: 100, channel: data?.notes[0]?.channel ?? 0 }] };
	const planes = await raceAbortableRead(() => engine.renderMidiNotePreview?.(score, instrument, context.sampleRate, frames, signal),
		signal, 'immediate') ?? await readSource();
	signal?.throwIfAborted();
	const buffer = context.createBuffer(planes.length, frames, context.sampleRate);
	for (const [channel, samples] of planes.entries()) buffer.getChannelData(channel).set(samples);
	const source = context.createBufferSource();
	source.buffer = buffer;
	await new Promise<void>((resolve, reject) => {
		const finish = () => {
			signal?.removeEventListener('abort', abort);
			source.onended = null;
			source.disconnect();
		};
		const abort = () => {
			finish();
			try { source.stop(); } finally { reject(signal?.reason); }
		};
		source.onended = () => { finish(); resolve(); };
		signal?.addEventListener('abort', abort, { once: true });
		try {
			source.connect(engine.getPlaybackDestination());
			source.start();
		} catch (error) { finish(); reject(error); }
	});

	async function readSource() {
		signal?.throwIfAborted();
		const render = await openRenderer(score, instrument, context.sampleRate);
		try { return await render.render(0, frames); }
		finally { await render.close(); }
	}
}
