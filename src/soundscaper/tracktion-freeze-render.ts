/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ProductAudioMixRenderer } from '../common/editor/engine/product-audio-mix-renderer.ts';
import type { RuntimeProjectProjection } from '../common/editor/runtime-clip-projection.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { createSoundscaperProject } from './editor-project.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { createTracktionAudioMixRenderer } from './tracktion-editor-render.ts';

/** Capture a detached track after the rack and before the authored panner. */
export function createTracktionFreezeRenderer(store: AudioEditorProjectStore): ProductAudioMixRenderer {
	const render = createTracktionAudioMixRenderer(store);
	return async (input, range, signal) => {
		if (!input || typeof input !== 'object') return null;
		const snapshot = input as RuntimeProjectProjection<SoundscaperProject>;
		const channelCount = snapshot.masterChannels;
		const track = snapshot.tracks[0];
		if ((channelCount !== 1 && channelCount !== 2) || snapshot.tracks.length !== 1 || track?.type !== 'audio') return null;
		const { audioFreeze: _priorFreeze, ...strip } = track;
		let project: SoundscaperProject;
		try {
			project = createSoundscaperProject({ sampleRate: snapshot.sampleRate, tempoMap: snapshot.tempoMap,
				signatureMap: snapshot.signatureMap, sources: snapshot.sources, automationLanes: snapshot.automationLanes,
				tracks: [{ ...strip, pan: channelCount === 1 ? -1 : 0 }],
				clips: snapshot.clips.map(({ timelineStartFrame, durationFrames, timelineEndFrame: _end,
					sourceEndFrame: _sourceEnd, sequenceStartFrame: _sequenceStart, sequenceEndFrame: _sequenceEnd,
					coordinateDomain: _domain, ...clip }) => ({ ...clip, groupId: null, avLinkId: null, binItemId: null,
					...(clip.anchor === 'sample' && { timelineStartFrame }),
					...(clip.musicalExtent !== 'beat' && { durationFrames }),
				})),
			});
		} catch (error) {
			if (error instanceof TypeError || error instanceof RangeError) return null;
			throw error;
		}
		const output = await render(project, { ...range, includeTrackPan: true }, signal);
		return output && { ...output, channels: output.channels.slice(0, channelCount) };
	};
}
