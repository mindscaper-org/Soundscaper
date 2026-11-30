/* SPDX-License-Identifier: AGPL-3.0-only */

import type { GeneratedMidiSource, RenderGeneratedMidi } from '../common/editor/storage/midi-source-contract.d.ts';
import { isTracktionOscillator } from './tracktion-midi-audition-contract.ts';

/** Bake the same continuous 4OSC source that Tracktion uses for clip transforms. */
export const renderTracktionMidiArchiveSource: RenderGeneratedMidi = (record, signal) =>
	isTracktionOscillator(record.midiRecipe.instrument) ? readTracktionMidiArchiveSource(record, signal) : null;

async function* readTracktionMidiArchiveSource(record: GeneratedMidiSource, signal = new AbortController().signal) {
	const [{ createAudioSource }, { createTracktionGeneratedMidiEdit }, { desktopRenderBridge },
		{ openTracktionMidiWaveChunks, tracktionMidiSourceChunks }] = await Promise.all([
		import('../common/editor/project-media-factory.ts'), import('./tracktion-generated-midi-source.ts'),
		import('./tracktion-desktop-render-host.ts'), import('./tracktion-midi-source-chunks.ts'),
	]);
	signal.throwIfAborted();
	const { id, frameCount, channelCount, chunkFrames, midiRecipe: { sampleRate } } = record;
	if (!id || typeof frameCount !== 'number' || !Number.isSafeInteger(frameCount) || frameCount < 1
		|| (channelCount !== 1 && channelCount !== 2) || typeof chunkFrames !== 'number'
		|| !Number.isSafeInteger(chunkFrames) || chunkFrames < 1) throw new Error('The Tracktion MIDI source geometry is invalid.');
	const source = createAudioSource({ id, storageKey: id, frameCount, channelCount, chunkFrames, sampleRate });
	const dry = createTracktionGeneratedMidiEdit(source, record);
	if (!dry) throw new Error('Tracktion could not prepare the MIDI source for saving.');
	if (desktopRenderBridge()) {
		const [{ openDesktopTracktionMidiWave }, { isTracktionSnapshotRenderRange }] = await Promise.all([
			import('./tracktion-desktop-generated-midi.ts'), import('./tracktion-snapshot-render-contract.ts'),
		]);
		const output = await openDesktopTracktionMidiWave(source, dry, signal, isTracktionSnapshotRenderRange(0, frameCount));
		try {
			const chunks = await openTracktionMidiWaveChunks(source, output.file, signal);
			yield* chunks(signal);
		} finally { await output.dispose(); }
		return;
	}
	const [{ openWebTracktionMidiStream }, { tracktionPcmPacketFrames }] = await Promise.all([
		import('./tracktion-web-generated-midi.ts'), import('./tracktion-pcm-stream.ts'),
	]);
	if (tracktionPcmPacketFrames % chunkFrames !== 0) throw new Error('The Tracktion MIDI archive chunk size is invalid.');
	const stream = await openWebTracktionMidiStream(source, dry, signal);
	try {
		let offset = 0;
		for await (const channels of stream.chunks) {
			yield* tracktionMidiSourceChunks(channels, chunkFrames, offset, signal);
			offset += channels[0]!.length;
		}
	} finally { await stream.dispose(); }
}
