/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineRenderMixOptions } from '../common/editor/engine/public-api.ts';
import { SOUNDSCAPER_PROJECT_SCHEMA_FAMILY } from '../common/editor/project-schema-identity.ts';
import { resolveTerminalChannelWidths } from '../common/editor/terminal-channel-widths.ts';
import { createSoundscaperProject } from './editor-project.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

type DryWarpProjection = Readonly<{ project: SoundscaperProject; channelCount: 1 | 2 }>;

/** Turn the effect service's isolated pre-fader input into a disposable Edit. */
export function projectTracktionDryWarp(snapshot: unknown, options: EngineRenderMixOptions): DryWarpProjection | null {
	if (!snapshot || typeof snapshot !== 'object' || options.trackId == null || options.includeMaster !== false
		|| options.includeTrackPan !== false || options.respectMuteSolo !== false) return null;
	const project = snapshot as SoundscaperProject;
	if (project.schemaFamily !== SOUNDSCAPER_PROJECT_SCHEMA_FAMILY || project.masterChannels !== 2
		|| !Array.isArray(project.tracks) || project.tracks.length !== 1) return null;
	const track = project.tracks[0];
	if (track?.type !== 'audio' || track.id !== options.trackId) return null;
	const clipIds = new Set(track.clipIds);
	const clips = project.clips.filter(clip => clipIds.has(clip.id));
	if (!clips.every(clip => clip.kind === 'audio') || !clips.every(clip => clip.effectsActive === false)
		|| !clips.some(clip => clip.warpMap != null)) return null;
	const sourceIds = new Set(clips.map(clip => clip.sourceId));
	const sources = project.sources.filter(source => sourceIds.has(source.id));
	const channels = resolveTerminalChannelWidths({ ...project, clips, sources }, project.masterChannels).tracks.get(track.id);
	if (channels !== 1 && channels !== 2) return null;
	// Send mono to channel zero at unity. The caller retains the native
	// channel count and discards the other channel of the stereo exchange.
	try {
		return { channelCount: channels, project: createSoundscaperProject({
			sampleRate: project.sampleRate, tempoMap: project.tempoMap, signatureMap: project.signatureMap,
			sources: sources.map(source => ({ ...source })),
			clips: clips.map(clip => ({ ...clip, effects: [], groupId: null, avLinkId: null, binItemId: null })),
			tracks: [{ ...track, pan: channels === 1 ? -1 : 0 }],
		}) };
	} catch (error) {
		if (error instanceof TypeError || error instanceof RangeError) return null;
		throw error;
	}
}
