/* SPDX-License-Identifier: AGPL-3.0-only */

import { defaultClipMicrofadeChanges } from '../common/editor/commands/default-microfades.ts';
import { resolveRuntimeProjectProjection } from '../common/editor/runtime-clip-projection.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';

/** Apply clip defaults after the inherited projection is elevated to product authority. */
export function withSoundscaperDefaultMicrofades(
	before: SoundscaperProject,
	after: SoundscaperProject,
): SoundscaperProject {
	if (before === after) return after;
	const candidates = after.clips.filter(clip => clip.kind === 'audio'
		&& ((clip.fadeInFrames ?? 0) === 0 || (clip.fadeOutFrames ?? 0) === 0));
	if (candidates.length === 0) return after;
	const candidateIds = new Set(candidates.map(({ id }) => id));
	const previousById = new Map<string, SoundscaperProject['clips'][number]>();
	for (const clip of before.clips) {
		if (clip.kind === 'audio' && candidateIds.has(clip.id)) previousById.set(clip.id, clip);
	}
	const previous: SoundscaperProject['clips'][number][] = [];
	const exposed = candidates.filter(clip => {
		const old = previousById.get(clip.id);
		// Audio source windows use stored samples even when their timeline placement follows beats.
		if (old && old.sourceStartFrame === clip.sourceStartFrame
			&& (old.sourceDurationFrames ?? old.durationFrames) === (clip.sourceDurationFrames ?? clip.durationFrames)) return false;
		if (old) previous.push(old);
		return true;
	});
	if (exposed.length === 0) return after;
	const reversedIds = new Set(exposed.filter(({ reversed }) => reversed).map(({ id }) => id));
	const changes = defaultClipMicrofadeChanges(
		audioClipProjection(before, previous, reversedIds), audioClipProjection(after, exposed, reversedIds),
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

function audioClipProjection(project: SoundscaperProject, clips: SoundscaperProject['clips'], reversedIds: ReadonlySet<string>) {
	const projection = resolveRuntimeProjectProjection({
		sampleRate: project.sampleRate,
		tempoMap: project.tempoMap,
		clips,
	});
	if (reversedIds.size === 0) return projection;
	return {
		sampleRate: projection.sampleRate,
		// Compare both windows in the edited clip's playback direction. Reflecting
		// the interval makes its high source boundary the first audible edge.
		clips: projection.clips.map(clip => reversedIds.has(clip.id) ? { ...clip, sourceStartFrame: -clip.sourceEndFrame } : clip),
	};
}
