/* SPDX-License-Identifier: AGPL-3.0-only */

import { audioBufferChannels, type PlanarPcm } from '../common/editor/rendered-audio-channels.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../common/editor/project-media-factory.ts';
import { createSoundscaperProject } from './editor-project.ts';

/** Play disposable PCM with a neutral Tracktion Edit. The source never enters the library. */
export function tracktionPreparedPcmEdit(pcm: PlanarPcm, sampleRate: number) {
	const planes = audioBufferChannels(pcm);
	const frameCount = planes[0]?.length ?? 0;
	if (!frameCount || planes.some(plane => plane.length !== frameCount)) throw new RangeError('Tracktion prepared PCM has invalid geometry.');
	// A mono AudioBufferSource was centred at unity. Publish the same samples on both sides.
	const channels = planes.length === 1 ? [planes[0]!, planes[0]!] : planes;
	const source = createAudioSource({ id: 'preview-pcm', storageKey: 'preview-pcm', frameCount, sampleRate, channelCount: channels.length });
	const clip = createAudioClip({ id: 'preview-clip', sourceId: source.id, durationFrames: frameCount, sourceDurationFrames: frameCount });
	const track = createAudioTrack({ id: 'preview-track', clipIds: [clip.id] }, sampleRate);
	const project = createSoundscaperProject({ sampleRate, masterChannels: channels.length, sources: [source], clips: [clip], tracks: [track] });
	const buffers = new Map([[source.id, { length: frameCount, sampleRate, numberOfChannels: channels.length,
		getChannelData: (channel: number) => channels[channel]! }]]);
	return { project, buffers };
}
