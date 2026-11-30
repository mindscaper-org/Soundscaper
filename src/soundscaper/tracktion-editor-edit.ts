/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineProject } from '../common/editor/engine/types.ts';
import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import type { TracktionEditProjection } from './tracktion-edit-projection.ts';
import { buildLegacyTracktionEdit, type TracktionWavePlacement } from './tracktion-legacy-edit.ts';
import { maximumTracktionEditBytes } from './tracktion-legacy-edit-xml.ts';
import { readTracktionMixProject } from './tracktion-mix-project.ts';
import { tracktionLiveParametricEq } from './tracktion-live-parametric-eq.ts';
import { tracktionLiveRackSettings } from './tracktion-live-rack-settings.ts';
import { readTracktionLiveRackControl } from './tracktion-rack-control.ts';

export function readTracktionEditorEdit(input: unknown, projection?: TracktionEditProjection,
	movableClips?: Map<number, TracktionWavePlacement>) {
	const project = readTracktionMixProject(input);
	if (!project) return null;
	try {
		const converted = buildLegacyTracktionEdit(project, { ...projection, timelineOnly: true }, movableClips);
		return new TextEncoder().encode(converted.edit).byteLength <= maximumTracktionEditBytes ? { ...converted, project } : null;
	} catch (error) {
		if (error instanceof UnsupportedTracktionProjection) return null;
		throw error;
	}
}

export function readTracktionLiveEdit(input: unknown, projection?: TracktionEditProjection) {
	const clips = new Map<number, TracktionWavePlacement>();
	const snapshot = readTracktionEditorEdit(input, projection, clips);
	if (!snapshot) return null;
	const { edit, project, media, omitMedia, effectStateBodies } = snapshot;
	const sources = [...media].flatMap(([id, { path, source }]) => omitMedia(id) ? [] : [
		[path, id, source.storageKey, source.sampleRate, source.channelCount, source.frameCount, source.sampleFormat, source.chunkFrames],
	]);
	return { project, effectStateBodies, omitMedia, liveEdit: { xml: edit, clips, mediaKey: JSON.stringify(sources) } };
}

export type TracktionLiveEdit = NonNullable<ReturnType<typeof readTracktionLiveEdit>>['liveEdit'];
type ClipMove = Readonly<{ kind: 'moveClip'; clipId: string; trackId: string; start: number }>;

export function tracktionLiveRackChange(current: TracktionLiveEdit, next: TracktionLiveEdit, project: EngineProject) {
	return tracktionLiveRackSettings(current, next, project.sampleRate) ?? readTracktionLiveRackControl(current, next) ?? tracktionLiveParametricEq(current, next, project);
}

export function tracktionLiveClipMove(current: TracktionLiveEdit, next: TracktionLiveEdit): ClipMove | 'unchanged' | null {
	if (current.mediaKey !== next.mediaKey) return null;
	if (current.xml === next.xml) return 'unchanged';
	for (const [id, { start, trackId }] of next.clips) {
		const previous = current.clips.get(id);
		if (!previous || previous.start === start || previous.trackId !== trackId) continue;
		// The converted Edit accounts for derived fades, routing, timing and effects.
		// Preserve the graph only if changing this one attribute reproduces it exactly.
		const startAttribute = new RegExp(`(<AUDIOCLIP id="${id}" [^<>]*? start=")[^"]+"`, 'u');
		if (current.xml.replace(startAttribute, '$1"') !== next.xml.replace(startAttribute, '$1"')) return null;
		return { kind: 'moveClip', clipId: String(id), trackId: String(trackId), start };
	}
	return null;
}
