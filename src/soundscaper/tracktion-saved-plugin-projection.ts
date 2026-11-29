/* SPDX-License-Identifier: AGPL-3.0-only */

import { normalizeNativePluginEffect } from '../common/editor/native-plugin-effect.ts';
import { soundscaperNativePluginFeatureId } from './editor-native-plugin-requirements.ts';
import type { SoundscaperNativePluginState } from './editor-native-plugin-state.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import { element } from './tracktion-legacy-edit-xml.ts';

export function tracktionSavedPluginStatePath(sha256: string): string {
	return `media/plugin-state-${sha256}.bin`;
}

export function projectForTracktionSavedEffectArchive(project: SoundscaperProject, bodies: ReadonlySet<string>): SoundscaperProject {
	if (!project.nativePluginStates.length) return project;
	const omitted = new Set(project.nativePluginStates.flatMap(({ stateBody, instanceId, format }) =>
		bodies.has(stateBody.bodyId) ? [] : [soundscaperNativePluginFeatureId(instanceId, format)]));
	return { ...project, nativePluginStates: project.nativePluginStates.filter(({ stateBody }) => bodies.has(stateBody.bodyId)),
		featureRequirements: { ...project.featureRequirements,
			requirements: project.featureRequirements.requirements.filter(({ featureId }) => !omitted.has(featureId)) } };
}

/** Resolve rack references to exact saved identities for an isolated desktop render. */
export function createTracktionSavedPluginProjection(states: readonly SoundscaperNativePluginState[]) {
	const byInstance = new Map(states.map((state) => [state.instanceId, state]));
	const instances = new Set<string>();
	const bodies = new Set<string>();
	return {
		bodies, instances,
		plugin(effect: Readonly<Record<string, unknown>>, id: number, mapping?: Readonly<Record<string, string>>): string {
			const { params: { instanceId }, context } = normalizeNativePluginEffect(effect);
			const state = byInstance.get(instanceId);
			if (!state || state.continuity !== 'live' || instances.has(instanceId) || state.format !== context.format
				|| state.stablePluginId !== context.stablePluginId || state.binarySha256 !== context.binarySha256
				|| new TextEncoder().encode(state.stablePluginId).byteLength > 512 || state.stablePluginId.includes('\0')) {
				throw new UnsupportedTracktionProjection('This Soundscaper rack requires a compatible saved plug-in instance.');
			}
			instances.add(instanceId);
			bodies.add(state.stateBody.bodyId);
			return element('PLUGIN', { ...mapping, type: 'soundscaperOfflineEffect', id, enabled: true,
				soundscaperEffectFormat: state.format, soundscaperEffectStableId: state.stablePluginId,
				soundscaperEffectSha256: state.binarySha256, soundscaperEffectStateSha256: state.stateBody.sha256 });
		},
	};
}
