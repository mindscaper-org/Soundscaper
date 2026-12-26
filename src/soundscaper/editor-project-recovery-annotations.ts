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
	const missingAnchor = !Object.hasOwn(annotation, 'anchor');
	const missingKind = !Object.hasOwn(annotation, 'kind');
	const geometry = missingAnchor || missingKind ? inferAnnotationGeometry(annotation, missingAnchor, missingKind) : null;
	if (!AUDIO_EDITOR_TIMELINE_ANNOTATION_COLORS.some(color => color === annotation.color)) {
		fields.color = 'auto';
		changes.push({ field: 'color', reason: 'Reset an invalid annotation color to automatic.' });
	}
	if (missingAnchor && geometry) {
		fields.anchor = geometry.anchor;
		changes.push({ field: 'anchor', reason: `Restored the missing annotation anchor from its saved ${geometry.domain} coordinates.` });
	}
	if (!Object.hasOwn(annotation, 'opaqueExtensions')) {
		fields.opaqueExtensions = {};
		changes.push({ field: 'opaqueExtensions', reason: 'Restored the empty annotation extension record.' });
	}
	if (missingKind && geometry) {
		fields.kind = geometry.kind;
		changes.push({ field: 'kind', reason: `Restored the missing annotation kind from its saved ${geometry.domain} coordinates.` });
	}
	return changes.length ? { annotation: { ...annotation, ...fields }, changes } : null;
}

function inferAnnotationGeometry(annotation: DataRecord, missingAnchor: boolean, missingKind: boolean) {
	for (const [anchor, [point, start, end]] of Object.entries(COORDINATES_BY_ANCHOR)) {
		if (!missingAnchor && anchor !== annotation.anchor) continue;
		const hasPoint = Object.hasOwn(annotation, point);
		const hasStart = Object.hasOwn(annotation, start);
		const hasEnd = Object.hasOwn(annotation, end);
		const marker = hasPoint && !hasStart && !hasEnd;
		const region = !hasPoint && hasStart && hasEnd;
		if (!marker && !region) continue;
		const kind = marker ? 'marker' : 'region';
		if (missingKind || kind === annotation.kind) return { anchor, kind, domain: anchor === 'sample' ? 'sample' : 'beat' };
	}
	return null;
}
