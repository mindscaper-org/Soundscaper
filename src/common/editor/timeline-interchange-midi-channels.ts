/* SPDX-License-Identifier: AGPL-3.0-only */
import { midiScoreChannels, splitMidiTrackChannels } from './midi-track-channels.ts';
import type { TimelineInterchangeTrack } from './timeline-interchange-types.ts';

/** Split session tracks before allocating their independent synthesized sources. */
export function splitTimelineMidiChannels(tracks: readonly TimelineInterchangeTrack[]): TimelineInterchangeTrack[] {
	return tracks.flatMap(track => {
		const channels = new Map<number, TimelineInterchangeTrack['clips'][number][]>();
		const other: TimelineInterchangeTrack['clips'][number][] = [];
		for (const clip of track.clips) {
			const data = clip.midi;
			if (!data) { other.push(clip); continue; }
			const parts = splitMidiTrackChannels({ name: clip.name, notes: data.notes, events: data.interchange?.events });
			// Empty MIDI regions and their device setup belong to the primary lane.
			if (!midiScoreChannels(data.notes, data.interchange?.events).length) { other.push(clip); continue; }
			for (const part of parts) {
				const clips = channels.get(part.channel) ?? [];
				clips.push(parts.length === 1 ? clip : { ...clip, id: `${clip.id}:channel-${part.channel}`, midi: {
					...data, notes: part.notes, ...(data.interchange ? { interchange: { ...data.interchange, events: part.events ?? [] } } : {}),
				} });
				channels.set(part.channel, clips);
			}
		}
		if (channels.size < 2) return [track];
		return [...channels].map(([channel, clips], index) => ({ ...track,
			id: index === 0 ? track.id : `${track.id}:channel-${channel}`,
			name: `${track.name} (Ch ${channel + 1})`, clips: index === 0 ? [...clips, ...other] : clips,
		}));
	});
}
