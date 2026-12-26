/* SPDX-License-Identifier: AGPL-3.0-only */

import { AUDIO_EDITOR_TIMELINE_ANNOTATION_COLORS } from '../common/editor/timeline-annotation.ts';

type DataRecord = Readonly<Record<string, unknown>>;
type AnnotationChange = Readonly<{ field: 'color' | 'opaqueExtensions' | 'kind' | 'anchor'; reason: string }>;

const COORDINATES_BY_ANCHOR = {
	sample: ['positionFrame', 'startFrame', 'endFrame'],
	musical: ['positionBeat', 'startBeat', 'endBeat'],
} as const;

/** Propose local annotation repairs for full collection admission against its saved owner. */
export function repairSoundscaperRecoveryAnnotation(annotation: DataRecord): Readonly<{
	annotation: DataRecord; changes: readonly AnnotationChange[];
}> | null {
	const fields: Record<string, unknown> = {};
	const changes: AnnotationChange[] = [];
	if (!AUDIO_EDITOR_TIMELINE_ANNOTATION_COLORS.some(color => color === annotation.color)) {
		fields.color = 'auto';
		changes.push({ field: 'color', reason: 'Reset an invalid annotation color to automatic.' });
	}
	if (!Object.hasOwn(annotation, 'anchor')) {
		for (const [anchor, [point, start, end]] of Object.entries(COORDINATES_BY_ANCHOR)) {
			const marker = annotation.kind === 'marker' && Object.hasOwn(annotation, point);
			const region = annotation.kind === 'region' && Object.hasOwn(annotation, start) && Object.hasOwn(annotation, end);
			if (marker || region) {
				fields.anchor = anchor;
				const domain = anchor === 'sample' ? 'sample' : 'beat';
				changes.push({ field: 'anchor', reason: `Restored the missing annotation anchor from its saved ${domain} coordinates.` });
				break;
			}
		}
	}
	if (!Object.hasOwn(annotation, 'opaqueExtensions')) {
		fields.opaqueExtensions = {};
		changes.push({ field: 'opaqueExtensions', reason: 'Restored the empty annotation extension record.' });
	}
	const { anchor } = annotation;
	if ((anchor === 'sample' || anchor === 'musical') && !Object.hasOwn(annotation, 'kind')) {
		const [point, start, end] = COORDINATES_BY_ANCHOR[anchor];
		const hasPoint = Object.hasOwn(annotation, point);
		const hasStart = Object.hasOwn(annotation, start);
		const hasEnd = Object.hasOwn(annotation, end);
		const marker = hasPoint && !hasStart && !hasEnd;
		const region = !hasPoint && hasStart && hasEnd;
		if (marker || region) {
			fields.kind = marker ? 'marker' : 'region';
			const domain = anchor === 'sample' ? 'sample' : 'beat';
			changes.push({ field: 'kind', reason: `Restored the missing annotation kind from its saved ${domain} coordinates.` });
		}
	}
	return changes.length ? { annotation: { ...annotation, ...fields }, changes } : null;
}
