/* SPDX-License-Identifier: AGPL-3.0-only */

import { AUDIO_EDITOR_TIMELINE_ANNOTATION_COLORS } from '../common/editor/timeline-annotation.ts';

type DataRecord = Readonly<Record<string, unknown>>;
type AnnotationChange = Readonly<{ field: 'color' | 'opaqueExtensions' | 'kind'; reason: string }>;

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
	if (!Object.hasOwn(annotation, 'opaqueExtensions')) {
		fields.opaqueExtensions = {};
		changes.push({ field: 'opaqueExtensions', reason: 'Restored the empty annotation extension record.' });
	}
	if (annotation.anchor === 'sample' && !Object.hasOwn(annotation, 'kind')) {
		const hasPoint = Object.hasOwn(annotation, 'positionFrame');
		const hasStart = Object.hasOwn(annotation, 'startFrame');
		const hasEnd = Object.hasOwn(annotation, 'endFrame');
		const marker = hasPoint && !hasStart && !hasEnd;
		const region = !hasPoint && hasStart && hasEnd;
		if (marker || region) {
			fields.kind = marker ? 'marker' : 'region';
			changes.push({ field: 'kind', reason: 'Restored the missing annotation kind from its saved sample coordinates.' });
		}
	}
	return changes.length ? { annotation: { ...annotation, ...fields }, changes } : null;
}
