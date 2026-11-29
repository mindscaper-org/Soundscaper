/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineRenderMixOptions } from '../common/editor/engine/public-api.ts';
import { SOUNDSCAPER_PROJECT_SCHEMA_FAMILY } from '../common/editor/project-schema-identity.ts';
import type { RuntimeClipProjection } from '../common/editor/runtime-clip-projection.ts';
import { resolveTerminalChannelWidths } from '../common/editor/terminal-channel-widths.ts';
import { createSoundscaperProject } from './editor-project.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

type DryClipProjection = Readonly<{ project: SoundscaperProject; channelCount: number }>;
type DryClipSnapshot = Pick<SoundscaperProject, 'sampleRate' | 'masterChannels' | 'tempoMap' | 'signatureMap' | 'tracks' | 'clips' | 'sources'>
	& Readonly<{ schemaFamily?: string }>;

/** Turn isolated source capture or clip rendering into a disposable Edit. */
export function projectTracktionDryClip(snapshot: unknown, options: EngineRenderMixOptions): DryClipProjection | null {
	if (!snapshot || typeof snapshot !== 'object' || options.trackId == null || options.includeMaster !== false
		|| options.includeTrackPan !== false || options.respectMuteSolo !== false) return null;
	const project = snapshot as DryClipSnapshot;
	if ((project.schemaFamily !== undefined && project.schemaFamily !== SOUNDSCAPER_PROJECT_SCHEMA_FAMILY)
		|| !Array.isArray(project.tracks) || project.tracks.length !== 1) return null;
	const track = project.tracks[0];
	if (track?.type !== 'audio' || track.id !== options.trackId) return null;
	const clipIds = new Set(track.clipIds);
	const clips = project.clips.filter(clip => clipIds.has(clip.id));
	if (!clips.length || !clips.every(clip => clip.kind === 'audio' && clip.effectsActive === false)) return null;
	const sourceIds = new Set(clips.map(clip => clip.sourceId));
	const sources = project.sources.filter(source => sourceIds.has(source.id));
	const channels = resolveTerminalChannelWidths({ ...project, clips, sources }, project.masterChannels).tracks.get(track.id);
	if (channels === undefined) return null;
	const { channelCount: _previewChannels, ...trackFields } = track as typeof track & { channelCount?: number };
	// The detached master matches the source width. Mono goes to channel zero
	// at unity and the caller discards the spare channel of the stereo exchange.
	try {
		return { channelCount: channels, project: createSoundscaperProject({
			sampleRate: project.sampleRate, masterChannels: Math.max(2, channels), tempoMap: project.tempoMap, signatureMap: project.signatureMap,
			sources: sources.map(source => ({ ...source })),
			clips: clips.map(value => {
				const { timelineEndFrame: _timelineEnd, sourceEndFrame: _sourceEnd, sequenceStartFrame: _sequenceStart,
					sequenceEndFrame: _sequenceEnd, coordinateDomain: _domain, ...clip } = value as typeof value & Partial<RuntimeClipProjection>;
				return { ...clip, effects: [], groupId: null, avLinkId: null, binItemId: null };
			}),
			tracks: [{ ...trackFields, pan: channels === 1 ? -1 : 0, mute: false, solo: false }],
		}) };
	} catch (error) {
		if (error instanceof TypeError || error instanceof RangeError) return null;
		throw error;
	}
}
