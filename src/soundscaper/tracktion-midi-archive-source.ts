/* SPDX-License-Identifier: AGPL-3.0-only */

import type { GeneratedMidiSource, RenderGeneratedMidi } from '../common/editor/storage/midi-source-contract.d.ts';
import { isTracktionOscillator } from './tracktion-midi-audition-contract.ts';

/** Bake the same continuous 4OSC source that Tracktion uses for clip transforms. */
export const renderTracktionMidiArchiveSource: RenderGeneratedMidi = (record, signal) =>
	renderTracktionMidiSource(record, signal);

export function renderTracktionMidiSource(record: GeneratedMidiSource, signal?: AbortSignal, endFrame = record.frameCount) {
	return isTracktionOscillator(record.midiRecipe.instrument) ? readTracktionMidiSource(record, endFrame, signal) : null;
}

async function* readTracktionMidiSource(record: GeneratedMidiSource, endFrame: number, signal = new AbortController().signal) {
	const [{ createAudioSource }, { createTracktionGeneratedMidiEdit }, { desktopRenderBridge },
		{ openTracktionMidiWaveChunks, tracktionMidiSourceChunks }] = await Promise.all([
		import('../common/editor/project-media-factory.ts'), import('./tracktion-generated-midi-source.ts'),
		import('./tracktion-desktop-render-host.ts'), import('./tracktion-midi-source-chunks.ts'),
	]);
	signal.throwIfAborted();
	const { id, frameCount, channelCount, chunkFrames, midiRecipe: { sampleRate } } = record;
	if (!id || typeof frameCount !== 'number' || !Number.isSafeInteger(frameCount) || frameCount < 1
		|| (channelCount !== 1 && channelCount !== 2) || typeof chunkFrames !== 'number'
		|| !Number.isSafeInteger(chunkFrames) || chunkFrames < 1 || !Number.isSafeInteger(endFrame) || endFrame < 1 || endFrame > frameCount) {
		throw new Error('The Tracktion MIDI source geometry is invalid.');
	}
	const source = createAudioSource({ id, storageKey: id, frameCount, channelCount, chunkFrames, sampleRate });
	const dry = createTracktionGeneratedMidiEdit(source, record);
	if (!dry) throw new Error('Tracktion could not prepare the MIDI source.');
	const outputSource = endFrame === frameCount ? source : { ...source, frameCount: endFrame };
	if (desktopRenderBridge()) {
		const [{ openDesktopTracktionMidiWave }, { isTracktionSnapshotRenderRange }] = await Promise.all([
			import('./tracktion-desktop-generated-midi.ts'), import('./tracktion-snapshot-render-contract.ts'),
		]);
		const output = await openDesktopTracktionMidiWave(outputSource, dry, signal, isTracktionSnapshotRenderRange(0, endFrame));
		try {
			const chunks = await openTracktionMidiWaveChunks(outputSource, output.file, signal);
			yield* chunks(signal);
		} finally { await output.dispose(); }
		return;
	}
	const [{ openWebTracktionMidiStream }, { tracktionPcmPacketFrames }] = await Promise.all([
		import('./tracktion-web-generated-midi.ts'), import('./tracktion-pcm-stream.ts'),
	]);
	if (tracktionPcmPacketFrames % chunkFrames !== 0) throw new Error('The Tracktion MIDI source chunk size is invalid.');
	const stream = await openWebTracktionMidiStream(outputSource, dry, signal);
	try {
		let offset = 0;
		for await (const channels of stream.chunks) {
			yield* tracktionMidiSourceChunks(channels, chunkFrames, offset, signal);
			offset += channels[0]!.length;
		}
	} finally { await stream.dispose(); }
}
