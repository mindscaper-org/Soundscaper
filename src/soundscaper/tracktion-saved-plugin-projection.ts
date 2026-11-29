/* SPDX-License-Identifier: AGPL-3.0-only */

import { normalizeNativePluginEffect } from '../common/editor/native-plugin-effect.ts';
import type { SoundscaperNativePluginState } from './editor-native-plugin-state.ts';
import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import { element } from './tracktion-legacy-edit-xml.ts';

export function tracktionSavedPluginStatePath(sha256: string): string {
	return `media/plugin-state-${sha256}.bin`;
}

/** Resolve rack references to exact saved identities for an isolated desktop render. */
export function createTracktionSavedPluginProjection(states: readonly SoundscaperNativePluginState[]) {
	const byInstance = new Map(states.map((state) => [state.instanceId, state]));
	const instances = new Set<string>();
	const bodies = new Set<string>();
	return {
		bodies,
		plugin(effect: Readonly<Record<string, unknown>>, id: number): string {
			const { params: { instanceId }, context } = normalizeNativePluginEffect(effect);
			const state = byInstance.get(instanceId);
			if (!state || state.continuity !== 'live' || instances.has(instanceId) || state.format !== context.format
				|| state.stablePluginId !== context.stablePluginId || state.binarySha256 !== context.binarySha256
				|| new TextEncoder().encode(state.stablePluginId).byteLength > 512 || state.stablePluginId.includes('\0')) {
				throw new UnsupportedTracktionProjection('This Soundscaper rack requires a compatible saved plug-in instance.');
			}
			instances.add(instanceId);
			bodies.add(state.stateBody.bodyId);
			return element('PLUGIN', { type: 'soundscaperOfflineEffect', id, enabled: true,
				soundscaperEffectFormat: state.format, soundscaperEffectStableId: state.stablePluginId,
				soundscaperEffectSha256: state.binarySha256, soundscaperEffectStateSha256: state.stateBody.sha256 });
		},
	};
}
