/* SPDX-License-Identifier: AGPL-3.0-only */

import type { SourceRuntimeCompositionDependencies } from '../common/editor/controller/source/source-runtime-composition-types.ts';
import { createMidiTrack } from '../common/editor/midi-factory.ts';
import { hasMidiClipData, removeMidiClipData } from '../common/editor/midi-model.ts';
import { createAudioTrack } from '../common/editor/project-media-factory.ts';
import type { AudioClipLeaf, AudioTrackLeaf } from '../common/editor/project-media-types.ts';
import { resolveRuntimeClipProjection } from '../common/editor/runtime-clip-projection.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { isGeneratedMidiSource } from '../common/editor/storage/midi-source.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { projectTracktionDryClip } from './tracktion-dry-clip-project.ts';
import { createTracktionAudioMixStream } from './tracktion-editor-render.ts';
import { tracktionSpectrogramPcmWindows } from './tracktion-spectrogram-pcm-window.ts';

type OpenSpectrogram = NonNullable<SourceRuntimeCompositionDependencies['openProductSpectrogramPcm']>;

/** Use Tracktion's rendered clip clock while keeping analysis independent of the mix. */
export async function openTracktionSpectrogramPcm(store: AudioEditorProjectStore,
	...args: Parameters<OpenSpectrogram>): ReturnType<OpenSpectrogram> {
	const [document, visualClip, source, signal] = args;
	signal.throwIfAborted();
	if (visualClip.kind !== 'audio' || source.kind !== 'audio') throw new TypeError('Tracktion spectrograms require an audio clip.');
	const project = document as unknown as SoundscaperProject;
	const clip = visualClip as unknown as AudioClipLeaf;
	const { timelineStartFrame, durationFrames } = resolveRuntimeClipProjection(project, visualClip);
	const owner = project.tracks.find((track): track is Extract<SoundscaperProject['tracks'][number], { type: 'audio' }> =>
		track.type === 'audio' && track.clipIds.includes(clip.id));
	const trackFields = { clipIds: [clip.id], gain: 1, mute: false, solo: false, effects: [], effectsActive: false, envelope: [] };
	let track: AudioTrackLeaf = owner ? { ...owner, ...trackFields } : createAudioTrack(trackFields, project.sampleRate);
	let positioned = { ...clip };
	if (!owner) {
		positioned = { ...clip, anchor: 'sample', timelineStartFrame: 0, durationFrames, musicalExtent: 'fixedSamples',
			musicalDurationBeats: null, musicalStartBeat: null };
		if (hasMidiClipData(clip)) {
			const record = await store.getSourceMetadata(source.storageKey || source.id);
			signal.throwIfAborted();
			if (isGeneratedMidiSource(record)) track = createMidiTrack({ ...trackFields, instrument: record.midiRecipe.instrument }, project.sampleRate);
			else positioned = removeMidiClipData(positioned);
		}
	}
	const dry = projectTracktionDryClip({ ...project, tracks: [track], clips: [{ ...positioned, gain: 1, inverted: false,
		fadeInFrames: 0, fadeOutFrames: 0, envelope: [], effectsActive: false }] },
	{ trackId: track.id, includeMaster: false, includeTrackPan: false, respectMuteSolo: false });
	if (!dry) throw new Error('Tracktion could not prepare the clip for spectrogram analysis.');
	const startFrame = owner ? timelineStartFrame : 0;
	const range = { startFrame, endFrame: startFrame + durationFrames, outputFrames: durationFrames };
	const open = createTracktionAudioMixStream(store, { spectrogram: true });
	return tracktionSpectrogramPcmWindows(durationFrames, dry.channelCount, signal, async renderSignal => {
		const stream = await open({ project: dry.project, range, preferStreaming: true, signal: renderSignal });
		if (!stream) throw new Error('Tracktion could not render the clip for spectrogram analysis.');
		return stream;
	});
}
