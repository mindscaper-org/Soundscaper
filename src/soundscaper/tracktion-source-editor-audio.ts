/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EffectsCompositionDependencies } from '../common/editor/controller/effects/effects-composition-types.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { isGeneratedMidiSource } from '../common/editor/storage/midi-source.ts';
import { renderTracktionMidiSource } from './tracktion-midi-archive-source.ts';

type ReadProductSourceAudio = NonNullable<EffectsCompositionDependencies['readProductSourceAudio']>;

/** Use the dry Tracktion 4OSC signal before destructive source processing. */
export async function readTracktionSourceAudio(store: Pick<AudioEditorProjectStore, 'getSourceMetadata'>,
	...args: Parameters<ReadProductSourceAudio>): ReturnType<ReadProductSourceAudio> {
	const [source, { startFrame, endFrame, signal }] = args;
	signal?.throwIfAborted();
	const record = await store.getSourceMetadata(source.storageKey || source.id);
	signal?.throwIfAborted();
	if (!isGeneratedMidiSource(record)) return null;
	const chunks = renderTracktionMidiSource(record, signal, endFrame);
	if (!chunks) return null;
	if (record.frameCount !== source.frameCount || record.channelCount !== source.channelCount
		|| record.midiRecipe.sampleRate !== source.sampleRate) throw new RangeError('The Tracktion MIDI source geometry changed.');
	const channels = Array.from({ length: source.channelCount }, () => new Float32Array(endFrame - startFrame));
	let offset = 0;
	for await (const chunk of chunks) {
		signal?.throwIfAborted();
		const from = Math.max(startFrame, offset);
		const to = Math.min(endFrame, offset + chunk.frames);
		if (from < to) for (let channel = 0; channel < channels.length; channel++) {
			channels[channel]!.set(chunk.channels[channel]!.subarray(from - offset, to - offset), from - startFrame);
		}
		offset += chunk.frames;
		if (offset >= endFrame) return { sourceId: source.id, startFrame, endFrame, channels };
	}
	throw new RangeError('Tracktion returned incomplete MIDI source audio.');
}
