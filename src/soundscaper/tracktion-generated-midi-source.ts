/* SPDX-License-Identifier: AGPL-3.0-only */

import { createMidiClip, createMidiTrack } from '../common/editor/midi-factory.ts';
import { hasCompactMidiScore, MIDI_EXTENSION_KEY } from '../common/editor/midi-model.ts';
import type { AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import type { GeneratedMidiSource } from '../common/editor/storage/midi-source-contract.d.ts';
import { isGeneratedMidiSource } from '../common/editor/storage/midi-source.ts';
import { createSoundscaperProject } from './editor-project.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { isTracktionOscillator } from './tracktion-midi-audition-contract.ts';

/** Build dry Edits only for generated sources needed by Tracktion WaveAudioClips. */
export async function* tracktionGeneratedMidiSources(project: SoundscaperProject, store: AudioEditorProjectStore,
	omitMedia: (sourceId: string) => boolean, signal?: AbortSignal) {
	const midiSourceIds = new Set(project.clips.flatMap(clip => clip.kind === 'audio'
		&& !omitMedia(clip.sourceId) && (hasCompactMidiScore(clip) || Object.hasOwn(clip.opaqueExtensions, MIDI_EXTENSION_KEY))
		? [clip.sourceId] : []));
	for (const source of project.sources) {
		if (source.kind !== 'audio' || !midiSourceIds.has(source.id)) continue;
		signal?.throwIfAborted();
		const record = await store.getSourceMetadata(source.storageKey);
		const dry = isGeneratedMidiSource(record) ? createTracktionGeneratedMidiEdit(source, record) : null;
		if (dry) yield { source, dry };
	}
}

export function createTracktionGeneratedMidiEdit(source: AudioSourceLeaf, record: GeneratedMidiSource): SoundscaperProject | null {
	const { data, instrument, sampleRate } = record.midiRecipe;
	if (!isTracktionOscillator(instrument)) return null;
	if (sampleRate !== source.sampleRate || record.frameCount !== source.frameCount || record.channelCount !== source.channelCount) {
		throw new Error('The Tracktion MIDI source geometry changed.');
	}
	const clip = createMidiClip({ sourceId: source.id, durationFrames: source.frameCount,
		notes: data.notes, interchange: data.interchange, compactScore: true });
	const track = createMidiTrack({ instrument, clipIds: [clip.id], pan: source.channelCount === 2 ? 0 : -1 }, sampleRate);
	return createSoundscaperProject({ sampleRate, masterChannels: 2, sources: [source], clips: [clip], tracks: [track] });
}

export function tracktionMidiSourceRange(source: AudioSourceLeaf) {
	return { start: 0, end: source.frameCount };
}
