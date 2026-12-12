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
	const reversedIds = new Set(candidates.filter(({ reversed }) => reversed).map(({ id }) => id));
	const previous = before.clips.filter(clip => clip.kind === 'audio' && candidateIds.has(clip.id));
	const changes = defaultClipMicrofadeChanges(
		audioClipProjection(before, previous, reversedIds), audioClipProjection(after, candidates, reversedIds),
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
