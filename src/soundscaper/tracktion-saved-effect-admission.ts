/* SPDX-License-Identifier: AGPL-3.0-only */

import { isSoundscaperProductionProject } from '../common/editor/project-schema-version.ts';
import type { SoundscaperNativePluginState } from './editor-native-plugin-state.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import type { TracktionSavedEffectAvailability } from './tracktion-effect-contract.ts';

/** Resolve the exact allowed installation before the editor admits a saved rack for playback. */
export function createTracktionSavedEffectAdmission(bridge?: TracktionSavedEffectAvailability) {
	const byProject = new Map<string, ReadonlySet<string>>();
	return {
		available(projectId: string, state: SoundscaperNativePluginState): boolean {
			return byProject.get(projectId)?.has(effectKey(state)) === true;
		},
		admit(projectId: string, state: SoundscaperNativePluginState): void {
			byProject.set(projectId, new Set([...(byProject.get(projectId) ?? []), effectKey(state)]));
		},
		async prepare(project: unknown, { signal }: Readonly<{ signal?: AbortSignal }> = {}): Promise<void> {
			if (!bridge || !isSoundscaperProductionProject(project)) return;
			const authored = project as SoundscaperProject;
			if (!authored.nativePluginStates?.some(state => state.continuity === 'live')) {
				byProject.delete(authored.id);
				return;
			}
			signal?.throwIfAborted();
			const { readTracktionEditorEdit } = await import('./tracktion-editor-edit.ts');
			const snapshot = readTracktionEditorEdit(authored, { renderNativePlugins: true });
			const admitted = snapshot?.effectInstances;
			const states = authored.nativePluginStates.filter(state => state.continuity === 'live' && admitted?.has(state.instanceId));
			signal?.throwIfAborted();
			const available = states.length ? await bridge.checkSavedPlaybackEffects(states.map(state => ({
				format: state.format, stableId: state.stablePluginId, sha256: state.binarySha256,
			}))) : [];
			signal?.throwIfAborted();
			if (!Array.isArray(available) || available.length !== states.length || available.some(value => typeof value !== 'boolean')) {
				throw new TypeError('Invalid saved Tracktion effect availability.');
			}
			byProject.set(authored.id, new Set(states.flatMap((state, index) => available[index] ? [effectKey(state)] : [])));
		},
	};
}

function effectKey(state: SoundscaperNativePluginState): string {
	return JSON.stringify([state.instanceId, state.format, state.stablePluginId, state.binarySha256]);
}
