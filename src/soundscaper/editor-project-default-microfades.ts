/* SPDX-License-Identifier: AGPL-3.0-only */

import { readClipLoop } from '../common/editor/audio-clip-loop.ts';
import { defaultClipMicrofadeChanges } from '../common/editor/commands/default-microfades.ts';
import { resolveRuntimeProjectProjection } from '../common/editor/runtime-clip-projection.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';

type AudioClip = Extract<SoundscaperProject['clips'][number], { readonly kind: 'audio' }>;

/** Apply clip defaults after the inherited projection is elevated to product authority. */
export function withSoundscaperDefaultMicrofades(
	before: SoundscaperProject,
	after: SoundscaperProject,
): SoundscaperProject {
	if (before === after) return after;
	const candidates = after.clips.filter((clip): clip is AudioClip => clip.kind === 'audio'
		&& ((clip.fadeInFrames ?? 0) === 0 || (clip.fadeOutFrames ?? 0) === 0));
	if (candidates.length === 0) return after;
	const candidateIds = new Set(candidates.map(({ id }) => id));
	const previousById = new Map<string, AudioClip>();
	for (const clip of before.clips) {
		if (clip.kind === 'audio' && candidateIds.has(clip.id)) previousById.set(clip.id, clip);
	}
	const previous: AudioClip[] = [];
	const loopOffsets = new Map<string, number>();
	const exposed = candidates.filter(clip => {
		const old = previousById.get(clip.id);
		// Audio source windows use stored samples even when their timeline placement follows beats.
		if (old && old.sourceStartFrame === clip.sourceStartFrame && old.sourceDurationFrames === clip.sourceDurationFrames) {
			const offset = clip.fadeOutFrames === 0 ? shortenedLoopOffset(old, clip) : null;
			if (offset === null) return false;
			loopOffsets.set(clip.id, offset);
		}
		if (old) previous.push(old);
		return true;
	});
	if (exposed.length === 0) return after;
	const reversedIds = new Set(exposed.filter(({ reversed }) => reversed).map(({ id }) => id));
	const changes = defaultClipMicrofadeChanges(
		audioClipProjection(before, previous, reversedIds, loopOffsets), audioClipProjection(after, exposed, reversedIds, loopOffsets),
	);
	if (changes.size === 0) return after;
	const clips = after.clips.map((clip) => {
		const update = changes.get(clip.id);
		return update ? { ...clip, ...update } : clip;
	});
	const draft = { ...after, clips };
	if (!validateSoundscaperProject(draft)) throw new TypeError('Invalid Soundscaper microfade result.');
	return draft;
}

function shortenedLoopOffset(before: AudioClip, after: AudioClip): number | null {
	if (before.durationFrames === undefined || after.durationFrames === undefined || before.durationFrames <= after.durationFrames
		|| before.sourceId !== after.sourceId || before.reversed !== after.reversed || before.anchor !== 'sample' || after.anchor !== 'sample') return null;
	const previous = readClipLoop(before);
	const current = readClipLoop(after);
	return previous && current && previous.periodFrames === current.periodFrames && previous.offsetFrames === current.offsetFrames
		&& after.durationFrames > current.periodFrames - current.offsetFrames && before.timelineStartFrame === after.timelineStartFrame
		? current.offsetFrames : null;
}

function audioClipProjection(project: SoundscaperProject, clips: readonly AudioClip[], reversedIds: ReadonlySet<string>,
	loopOffsets: ReadonlyMap<string, number>,
) {
	const projection = resolveRuntimeProjectProjection({
		sampleRate: project.sampleRate,
		tempoMap: project.tempoMap,
		clips,
	});
	if (reversedIds.size === 0 && loopOffsets.size === 0) return projection;
	return {
		sampleRate: projection.sampleRate,
		clips: projection.clips.map(clip => {
			// The loop's playback span changes even when its stored source window stays the same.
			const offset = loopOffsets.get(clip.id);
			if (offset !== undefined) return { ...clip, sourceStartFrame: offset, sourceDurationFrames: clip.durationFrames };
			// Reflect a reversed source window into its playback direction.
			return reversedIds.has(clip.id) ? { ...clip, sourceStartFrame: -clip.sourceEndFrame } : clip;
		}),
	};
}
