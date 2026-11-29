/* SPDX-License-Identifier: AGPL-3.0-only */

import { isSoundscaperProductionProject } from '../common/editor/project-schema-version.ts';
import { readSessionSnapshots, snapshotProjectState } from '../common/editor/session-snapshots.ts';
import { inactiveNativeClipBindings } from './editor-native-clip-bindings.ts';
import { SOUNDSCAPER_NATIVE_PLUGIN_STATE_LIMITS, type SoundscaperNativePluginState } from './editor-native-plugin-state.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import type { TracktionSavedEffectAvailability, TracktionSavedEffectIdentity } from './tracktion-effect-contract.ts';

const encoder = new TextEncoder();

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
			signal?.throwIfAborted();
			const candidates = new Map<string, TracktionSavedEffectIdentity>();
			await collectArrangement(authored, candidates, signal);
			for (const snapshot of readSessionSnapshots(authored)) {
				if (!Array.isArray(snapshot.state.nativePluginStates) || !snapshot.state.nativePluginStates.length) continue;
				const view = snapshotProjectState(authored, snapshot) as unknown as SoundscaperProject;
				await collectArrangement(view, candidates, signal);
			}
			const entries = [...candidates];
			const allowed = new Set<string>();
			const limit = SOUNDSCAPER_NATIVE_PLUGIN_STATE_LIMITS.maximumEntries;
			for (let offset = 0; offset < entries.length; offset += limit) {
				signal?.throwIfAborted();
				const batch = entries.slice(offset, offset + limit);
				const available = await bridge.checkSavedPlaybackEffects(batch.map(([, identity]) => identity));
				if (!Array.isArray(available) || available.length !== batch.length || available.some(value => typeof value !== 'boolean')) {
					throw new TypeError('Invalid saved Tracktion effect availability.');
				}
				batch.forEach(([key], index) => { if (available[index]) allowed.add(key); });
			}
			signal?.throwIfAborted();
			if (allowed.size) byProject.set(authored.id, allowed);
			else byProject.delete(authored.id);
		},
	};
}

async function collectArrangement(project: SoundscaperProject, candidates: Map<string, TracktionSavedEffectIdentity>, signal?: AbortSignal): Promise<void> {
	signal?.throwIfAborted();
	const live = project.nativePluginStates.filter(state => state.continuity === 'live' && !candidates.has(effectKey(state)));
	if (!live.length) return;
	const byInstance = new Map(live.map(state => [state.instanceId, state]));
	const stereoSources = new Set(project.sources.flatMap(source => source.kind === 'audio' && source.channelCount === 2 ? [source.id] : []));
	for (const { clip, effect } of inactiveNativeClipBindings(project)) {
		const state = byInstance.get(effect.params.instanceId);
		if (state && typeof clip.sourceId === 'string' && stereoSources.has(clip.sourceId) && clip.effectsActive !== false
			&& effect.enabled && !effect.bypassed && effect.context.format === state.format
			&& effect.context.stablePluginId === state.stablePluginId && effect.context.binarySha256 === state.binarySha256) {
			add(state);
		}
	}
	if (!live.every(state => candidates.has(effectKey(state)))) {
		const { readTracktionEditorEdit } = await import('./tracktion-editor-edit.ts');
		signal?.throwIfAborted();
		const active = readTracktionEditorEdit(project, { renderNativePlugins: true })?.effectInstances;
		for (const state of live) if (active?.has(state.instanceId)) add(state);
	}

	function add(state: SoundscaperNativePluginState): void {
		const { format, stablePluginId: stableId, binarySha256: sha256 } = state;
		if (!stableId.includes('\0') && encoder.encode(stableId).byteLength <= 512) candidates.set(effectKey(state), { format, stableId, sha256 });
	}
}

function effectKey(state: SoundscaperNativePluginState): string {
	return JSON.stringify([state.format, state.stablePluginId, state.binarySha256]);
}
