/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	createDefaultVideoKeyframeCurves,
	normalizeVideoKeyframeCurves,
	type VideoKeyframeCurves,
} from '../common/editor/video-keyframe-curves.ts';
import {
	reconcileFramescaperProjectFeatureRequirementsRetime,
} from './editor-project-feature-requirements-retime.ts';
import { FRAMESCAPER_COMPOSITION_PROJECT_RUNTIME_PROFILE } from './editor-domain-runtime-profile.ts';
import {
	createFramescaperProjectComposition,
	type FramescaperProjectCompositionOptions,
} from './editor-project-composition.ts';
import {
	assertFramescaperProjectRetimeProfile,
	type FramescaperProjectRetimeProfile,
} from './editor-domain-runtime-profile.ts';
import {
	FRAMESCAPER_PROJECT_RETIME_SCHEMA_VERSION,
	validateFramescaperProjectRetime,
	type FramescaperProjectRetime,
} from './editor-project-retime-validation.ts';
import { admitFramescaperProjectRetimeStructure } from './editor-project-retime-structural-admission.ts';

export {
	FRAMESCAPER_PROJECT_RETIME_SCHEMA_VERSION,
	framescaperProjectCompositionFoundationRetime,
	validateFramescaperProjectRetime,
	type FramescaperProjectRetime,
} from './editor-project-retime-validation.ts';

export type FramescaperProjectRetimeOptions = FramescaperProjectCompositionOptions;

/** Create exact retime from the immutable exact-composition factory. */
export function createFramescaperProjectRetime(
	profile: FramescaperProjectRetimeProfile | unknown,
	options: FramescaperProjectRetimeOptions = {},
): FramescaperProjectRetime {
	assertFramescaperProjectRetimeProfile(profile);
	const foundation = createFramescaperProjectComposition(
		FRAMESCAPER_COMPOSITION_PROJECT_RUNTIME_PROFILE,
		options,
	) as unknown as Record<string, unknown>;
	foundation.schemaVersion = FRAMESCAPER_PROJECT_RETIME_SCHEMA_VERSION;
	addDefaultFramescaperProjectClipKeyframesForRetimeUpgrade(foundation);
	normalizeFramescaperProjectClipKeyframesRetime(foundation);
	foundation.featureRequirements = reconcileFramescaperProjectFeatureRequirementsRetime(profile, foundation);
	validateFramescaperProjectRetime(profile, foundation);
	return foundation as FramescaperProjectRetime;
}

/** Add contextual empty fields only while upgrading a fresh exact-composition factory result. */
export function addDefaultFramescaperProjectClipKeyframesForRetimeUpgrade(
	project: Record<string, unknown>,
): void {
	visitClipCollections(project, (clip, name) => {
		const kind = dataProperty(clip, 'kind', name);
		const descriptor = Object.getOwnPropertyDescriptor(clip, 'videoKeyframes');
		if (descriptor) {
			throw new TypeError(`${name}.videoKeyframes must be absent from the composition upgrade foundation.`);
		}
		if (kind === 'video') {
			clip.videoKeyframes = createDefaultVideoKeyframeCurves(clipDuration(clip, name));
		}
	});
}

/** Strictly normalize mandatory fields on an already-exact retime document. */
export function normalizeFramescaperProjectClipKeyframesRetime(
	project: Record<string, unknown>,
): void {
	admitFramescaperProjectRetimeStructure(project);
	const replacements: Array<Readonly<{
		clip: Record<string, unknown>;
		keyframes: VideoKeyframeCurves;
	}>> = [];
	visitClipCollections(project, (clip, name) => {
		const kind = dataProperty(clip, 'kind', name);
		const descriptor = Object.getOwnPropertyDescriptor(clip, 'videoKeyframes');
		if (kind === 'video') {
			if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
				throw new TypeError(`${name}.videoKeyframes must be an own enumerable data property.`);
			}
			replacements.push({ clip, keyframes: normalizeVideoKeyframeCurves(
				descriptor.value, normalizationOptions(clip, name), `${name}.videoKeyframes`,
			) });
		} else if (kind === 'audio' && descriptor) {
			throw new TypeError(`${name} must not carry videoKeyframes.`);
		}
	});
	for (const { clip, keyframes } of replacements) clip.videoKeyframes = keyframes;
}

function visitClipCollections(
	project: Record<string, unknown>,
	visit: (clip: Record<string, unknown>, name: string) => void,
): void {
	visitClipArray(dataProperty(project, 'clips', 'Framescaper project'), 'Framescaper project.clips', visit);
	const projectBin = dataRecord(dataProperty(project, 'projectBin', 'Framescaper project'), 'Framescaper project.projectBin');
	visitClipArray(dataProperty(projectBin, 'clips', 'Framescaper project.projectBin'), 'Framescaper project.projectBin.clips', visit);
}

function visitClipArray(
	value: unknown,
	name: string,
	visit: (clip: Record<string, unknown>, name: string) => void,
): void {
	if (!Array.isArray(value)) throw new TypeError(`${name} must be an array.`);
	for (let index = 0; index < value.length; index += 1) {
		const item = arrayDataProperty(value, index, name);
		visit(dataRecord(item, `${name}[${String(index)}]`), `${name}[${String(index)}]`);
	}
}

function normalizationOptions(clip: Record<string, unknown>, name: string): Readonly<Record<string, unknown>> {
	return {
		duration: clipDuration(clip, name),
		composition: dataProperty(clip, 'videoComposition', name),
		videoEffects: dataProperty(clip, 'videoEffects', name),
	};
}

function clipDuration(clip: Record<string, unknown>, name: string): Readonly<{ num: number; den: 1 }> {
	const value = dataProperty(clip, 'sequenceFrameCount', name);
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
		throw new RangeError(`${name}.sequenceFrameCount must be a positive safe integer.`);
	}
	return { num: value, den: 1 };
}

function arrayDataProperty(value: unknown[], index: number, name: string): unknown {
	const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
	if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
		throw new TypeError(`${name}[${String(index)}] must be an own enumerable data property.`);
	}
	return descriptor.value;
}

function dataProperty(value: Record<string, unknown>, key: string, name: string): unknown {
	const descriptor = Object.getOwnPropertyDescriptor(value, key);
	if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
		throw new TypeError(`${name}.${key} must be an own enumerable data property.`);
	}
	return descriptor.value;
}

function dataRecord(value: unknown, name: string): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new TypeError(`${name} must be an object.`);
	}
	return value as Record<string, unknown>;
}
