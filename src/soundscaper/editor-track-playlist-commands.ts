/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioEditorCommand, BatchAudioEditorCommand } from '../common/editor/commands/protocol.ts';
import { applyTrackPlaylistCommand } from '../common/editor/commands/track-playlist-runtime.ts';
import { TRACK_PLAYLIST_COMMAND_TYPES, type TrackPlaylistCommand } from '../common/editor/commands/track-playlist.ts';
import { createRackWidthTopologyAdmission } from '../common/editor/commands/rack-width-topology-admission.ts';
import { createClipControlTopologyAdmission } from '../common/editor/commands/clip-control-topology-admission.ts';
import { resolveTerminalChannelWidths } from '../common/editor/terminal-channel-widths.ts';
import { restateSoundscaperMixerChannelMap, soundscaperMixerWidths } from './editor-mixer-channel-maps.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

/** Capture persisted timing, before the inherited command adapter resolves sample coordinates. */
export function hasTrackPlaylistCommand(command: Readonly<{ type: string }>): command is TrackPlaylistCommand | BatchAudioEditorCommand {
	return command.type === 'batch' ? (command as BatchAudioEditorCommand).commands.some(hasTrackPlaylistCommand)
		: TRACK_PLAYLIST_COMMAND_TYPES.some(type => type === command.type);
}

export function applyTrackPlaylistCommandTree(project: SoundscaperProject, command: AudioEditorCommand,
	applyChild: (project: SoundscaperProject, command: AudioEditorCommand) => SoundscaperProject): Record<string, unknown> | null {
	if (command.type === 'batch') {
		let current = project;
		for (const child of command.commands) current = applyChild(current, child);
		return current === project ? null : structuredClone(current) as Record<string, unknown>;
	}
	const admissions = [createRackWidthTopologyAdmission(project), createClipControlTopologyAdmission(project)];
	for (const admission of admissions) admission.beforeCommand(project, command);
	const next = structuredClone(project);
	const draft = next as Record<string, unknown>;
	const playlists = next.metadata.trackPlaylists;
	applyTrackPlaylistCommand(draft, command as TrackPlaylistCommand);
	if (next.metadata.trackPlaylists === playlists) return null;
	if (command.type === 'track/playlist-activate' || (command.type === 'track/playlist-create' && command.mode === 'empty')) {
		const { masterChannels, mixer } = next;
		const previousWidths = soundscaperMixerWidths(masterChannels, resolveTerminalChannelWidths(project, masterChannels).tracks, mixer);
		const widths = soundscaperMixerWidths(masterChannels, resolveTerminalChannelWidths(next, masterChannels).tracks, mixer);
		draft.mixer = { ...mixer, edges: mixer.edges.map(edge => restateSoundscaperMixerChannelMap(edge, previousWidths, widths)) };
	}
	for (const admission of admissions) admission.assertPersistedResult(draft);
	return draft;
}
