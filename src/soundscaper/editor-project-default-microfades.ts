/* SPDX-License-Identifier: AGPL-3.0-only */

import { clipCanLoop, clipLoopSegmentFields, readClipLoop } from '../common/editor/audio-clip-loop.ts';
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
	const retainedLoopOpenings = new Set<string>();
	const exposed = candidates.filter(clip => {
		const old = previousById.get(clip.id);
		if (!old) return true;
		// A loop reduced to one partial repeat can preserve an edge while moving the stored source window.
		const offset = retainedLoopSegmentOffset(old, clip);
		// Audio source windows use stored samples even when their timeline placement follows beats.
		if (offset !== null) loopOffsets.set(clip.id, offset);
		else if (old.sourceStartFrame === clip.sourceStartFrame && old.sourceDurationFrames === clip.sourceDurationFrames) return false;
		else if (before.sampleRate === after.sampleRate && preservesLoopPeriodOpening(old, clip)) retainedLoopOpenings.add(clip.id);
		previous.push(old);
		return true;
	});
	if (exposed.length === 0) return after;
	const reversedIds = new Set(exposed.filter(({ reversed }) => reversed).map(({ id }) => id));
	const changes = defaultClipMicrofadeChanges(
		audioClipProjection(before, previous, reversedIds, loopOffsets, 'before'),
		audioClipProjection(after, exposed, reversedIds, loopOffsets, 'after'),
	);
	if (changes.size === 0) return after;
	const clips = after.clips.map((clip) => {
		const update = changes.get(clip.id);
		if (!update) return clip;
		if (!retainedLoopOpenings.has(clip.id)) return { ...clip, ...update };
		const { fadeInFrames: _frames, fadeInShape: _shape, ...closing } = update;
		return closing.fadeOutFrames === undefined ? clip : { ...clip, ...closing };
	});
	if (retainedLoopOpenings.size && clips.every((clip, index) => clip === after.clips[index])) return after;
	const draft = { ...after, clips };
	if (!validateSoundscaperProject(draft)) throw new TypeError('Invalid Soundscaper microfade result.');
	return draft;
}

/** Editing the first period boundary can retain the complete audible lead-in of a phased repeat. */
function preservesLoopPeriodOpening(before: AudioClip, after: AudioClip): boolean {
	if (!clipCanLoop(before) || !clipCanLoop(after) || before.sourceId !== after.sourceId || before.reversed !== after.reversed
		|| before.timelineStartFrame !== after.timelineStartFrame || before.durationFrames !== after.durationFrames
		|| before.speedRatio !== 1 || after.speedRatio !== 1 || before.pitchCents !== 0 || after.pitchCents !== 0
		|| before.stretchToTempo || after.stretchToTempo) return false;
	const oldLoop = readClipLoop(before);
	const newLoop = readClipLoop(after);
	if (!oldLoop || !newLoop || oldLoop.periodFrames !== before.sourceDurationFrames || newLoop.periodFrames !== after.sourceDurationFrames) return false;
	const delta = newLoop.periodFrames - oldLoop.periodFrames;
	if (delta === 0 || newLoop.offsetFrames !== oldLoop.offsetFrames + delta) return false;
	// The unchanged opposite boundary and matched phase carry the same initial source segment.
	return before.reversed ? before.sourceStartFrame === after.sourceStartFrame
		: before.sourceStartFrame + before.sourceDurationFrames === after.sourceStartFrame + after.sourceDurationFrames;
}

function retainedLoopSegmentOffset(before: AudioClip, after: AudioClip): number | null {
	if (before.durationFrames === undefined || after.durationFrames === undefined || before.durationFrames <= after.durationFrames
		|| before.sourceId !== after.sourceId || before.reversed !== after.reversed || before.anchor !== 'sample' || after.anchor !== 'sample') return null;
	if (before.timelineStartFrame === undefined || after.timelineStartFrame === undefined || !readClipLoop(before)) return null;
	const offset = after.timelineStartFrame - before.timelineStartFrame;
	if (offset < 0 || offset > before.durationFrames - after.durationFrames) return null;
	const segment = clipLoopSegmentFields({ ...before, durationFrames: before.durationFrames }, offset, after.durationFrames);
	if (!segment || segment.sourceStartFrame !== after.sourceStartFrame || segment.sourceDurationFrames !== after.sourceDurationFrames) return null;
	const expected = readClipLoop(segment);
	const current = readClipLoop(after);
	return expected?.periodFrames === current?.periodFrames && expected?.offsetFrames === current?.offsetFrames ? offset : null;
}

function audioClipProjection(project: SoundscaperProject, clips: readonly AudioClip[], reversedIds: ReadonlySet<string>,
	loopOffsets: ReadonlyMap<string, number>, side: 'before' | 'after',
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
			// Use distance from the original playback start even when the phase wraps.
			const offset = loopOffsets.get(clip.id);
			if (offset !== undefined) return { ...clip, sourceStartFrame: side === 'before' ? 0 : offset, sourceDurationFrames: clip.durationFrames };
			// Reflect a reversed source window into its playback direction.
			return reversedIds.has(clip.id) ? { ...clip, sourceStartFrame: -clip.sourceEndFrame } : clip;
		}),
	};
}
