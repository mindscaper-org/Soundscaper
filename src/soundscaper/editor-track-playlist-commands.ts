/* SPDX-License-Identifier: AGPL-3.0-only */

import type { BatchAudioEditorCommand } from '../common/editor/commands/protocol.ts';
import { applyTrackPlaylistCommand } from '../common/editor/commands/track-playlist-runtime.ts';
import { TRACK_PLAYLIST_COMMAND_TYPES, type TrackPlaylistCommand } from '../common/editor/commands/track-playlist.ts';
import { createRackWidthTopologyAdmission } from '../common/editor/commands/rack-width-topology-admission.ts';
import { createClipControlTopologyAdmission } from '../common/editor/commands/clip-control-topology-admission.ts';
import { records, trackPlaylistName } from '../common/editor/track-playlist-records.ts';
import { resolveTerminalChannelWidths } from '../common/editor/terminal-channel-widths.ts';
import { restateSoundscaperMixerChannelMap, soundscaperMixerWidths } from './editor-mixer-channel-maps.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

/** Capture persisted timing, before the inherited command adapter resolves sample coordinates. */
export function hasTrackPlaylistCommand(command: Readonly<{ type: string }>): command is TrackPlaylistCommand | BatchAudioEditorCommand {
	return command.type === 'batch' ? (command as BatchAudioEditorCommand).commands.some(hasTrackPlaylistCommand)
		: TRACK_PLAYLIST_COMMAND_TYPES.some(type => type === command.type);
}

export function applyTrackPlaylistCommandDraft(project: SoundscaperProject, command: TrackPlaylistCommand): Record<string, unknown> | null {
	const renaming = command.type === 'track/playlist-rename';
	const reselecting = command.type === 'track/playlist-activate' && records(project.metadata.trackPlaylists)
		.some(({ trackId, activeId }) => trackId === command.trackId && activeId === command.id);
	// These commands write only playlist metadata. Capture the detached project after the update.
	const metadataOnly = renaming || reselecting || command.type === 'track/playlist-remove';
	const admissions = metadataOnly ? [] : [createRackWidthTopologyAdmission(project), createClipControlTopologyAdmission(project)];
	for (const admission of admissions) admission.beforeCommand(project, command);
	const next = metadataOnly ? { ...project, metadata: { ...project.metadata } } : structuredClone(project);
	const draft = next as Record<string, unknown>;
	const playlists = next.metadata.trackPlaylists;
	applyTrackPlaylistCommand(draft, command);
	if (next.metadata.trackPlaylists === playlists) return null;
	if (renaming) {
		// The shared command already admitted the opening playlist inventory.
		const collection = records(project.metadata.trackPlaylists).find(({ trackId }) => trackId === command.trackId);
		const previous = records(collection?.playlists).find(({ id }) => id === command.id);
		if (previous && trackPlaylistName(previous.name) === trackPlaylistName(command.name)) return null;
	}
	if (command.type === 'track/playlist-activate' || (command.type === 'track/playlist-create' && command.mode === 'empty')) {
		const { masterChannels, mixer } = next;
		const previousTracks = resolveTerminalChannelWidths(project, masterChannels).tracks;
		// Playlist installation changes audio geometry only on the recalled track.
		const replacementWidth = resolveTerminalChannelWidths({
			tracks: next.tracks.filter(({ id }) => id === command.trackId), sources: next.sources, clips: next.clips,
		}, masterChannels).tracks.get(command.trackId);
		if (replacementWidth !== previousTracks.get(command.trackId)) {
			const previousWidths = soundscaperMixerWidths(masterChannels, previousTracks, mixer);
			const widths = soundscaperMixerWidths(masterChannels, {
				get: id => id === command.trackId ? replacementWidth : previousTracks.get(id),
			}, mixer);
			draft.mixer = { ...mixer, edges: mixer.edges.map(edge => restateSoundscaperMixerChannelMap(edge, previousWidths, widths)) };
		}
	}
	for (const admission of admissions) admission.assertPersistedResult(draft);
	return metadataOnly ? structuredClone(draft) : draft;
}
