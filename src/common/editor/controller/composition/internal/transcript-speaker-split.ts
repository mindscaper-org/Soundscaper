/* SPDX-License-Identifier: AGPL-3.0-only */

import { resolveAudioWarpEditFrame } from '../../../audio-warp-clip-edit.ts';
import { sequenceForTrack } from '../../../commands/clipboard-time-runtime.js';
import { createAddClipCommand, createAddTrackCommand } from '../../../commands/factories.ts';
import type { AudioEditorCommand } from '../../../commands/protocol.ts';
import { segmentOfClip } from '../../../commands/shared-runtime.js';
import type { RuntimeClipProjection } from '../../../runtime-clip-projection.ts';
import { createStableId } from '../../../stable-id.js';
import {
	projectTranscriptSpeakerSegments, type transcriptEditingProject, type TranscriptEditingBody,
} from '../../../transcript-editing.ts';

type Project = ReturnType<typeof transcriptEditingProject>;
type SpeakerSegment = ReturnType<typeof projectTranscriptSpeakerSegments>[number];

export function prepareTranscriptSpeakerSplit(project: Project, track: Project['tracks'][number],
	clips: readonly RuntimeClipProjection[], bodies: readonly TranscriptEditingBody[]) {
	const segments = projectTranscriptSpeakerSegments(project, bodies, track, clips);
	const groups = new Map<string, { speaker: string; segments: SpeakerSegment[] }>();
	for (const segment of segments) {
		// Anonymous speaker numbers belong to the analysis that assigned them.
		const key = JSON.stringify([segment.assetId, segment.speaker]);
		const group = groups.get(key);
		if (group) group.segments.push(segment);
		else groups.set(key, { speaker: segment.speaker, segments: [segment] });
	}
	if (groups.size === 0) return null;
	const { id: sequenceId } = sequenceForTrack(project, String(track.id));
	const clipsById = new Map(clips.map(clip => [clip.id, clip]));
	const names = new Set(project.tracks.map(existing => existing.name));
	const warpProject = project.tempoMap ? { ...project, tempoMap: project.tempoMap } : null;
	const commands: AudioEditorCommand[] = [];
	for (const { speaker, segments } of groups.values()) {
		let name = speaker;
		for (let suffix = 2; names.has(name); suffix += 1) name = `${speaker} (${String(suffix)})`;
		names.add(name);
		const addTrack = createAddTrackCommand({ name, mute: true }, project.sampleRate);
		commands.push(project.sequences && project.sequences.length > 1 ? { ...addTrack, sequenceId } : addTrack);
		for (const segment of segments) {
			const clip = clipsById.get(segment.clipId)!;
			const start = warpProject ? resolveAudioWarpEditFrame(warpProject, clip, segment.startFrame) : segment.startFrame;
			const end = warpProject ? resolveAudioWarpEditFrame(warpProject, clip, segment.endFrame) : segment.endFrame;
			if (start === null || end === null || end <= start) {
				throw new RangeError('A speaker segment is too short to cut at the available audio warp boundaries.');
			}
			const piece = segmentOfClip(project, clip, start, end, start, createStableId('clip'));
			commands.push(createAddClipCommand(addTrack.track.id, { ...piece, groupId: null, avLinkId: null }));
		}
	}
	return { count: groups.size, command: { type: 'batch', commands } satisfies AudioEditorCommand };
}
