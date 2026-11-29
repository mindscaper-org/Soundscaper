/* SPDX-License-Identifier: AGPL-3.0-only */

import { createNativePluginEffect, normalizeNativePluginEffect } from '../common/editor/native-plugin-effect.ts';
import { createStableId } from '../common/editor/stable-id.js';
import { selectAudioEditorEditBlock, type AudioEditorEditBlockingSnapshot } from '../common/editor/edit-blocking.ts';
import type { EditorProjectToken } from '../common/editor/controller/shared/lifecycle.ts';
import type { SoundscaperDesktopProjectLibraryRenderer } from './desktop-project-library-renderer.ts';
import { createSoundscaperNativePluginState } from './editor-native-plugin-state.ts';
import { applySoundscaperProjectCommand, type SoundscaperNativePluginBindingCommand } from './editor-project-commands.ts';
import { validateSoundscaperProject } from './editor-project-validation.ts';
import type { TracktionEffectAuthoringBridge, TracktionEffectParameterChange } from './tracktion-effect-contract.ts';
import { readTracktionEditorEdit } from './tracktion-editor-edit.ts';
import type { createTracktionSavedEffectAdmission } from './tracktion-saved-effect-admission.ts';

export interface TracktionEffectAuthoringController {
	readonly project: unknown;
	getSnapshot(): AudioEditorEditBlockingSnapshot & Readonly<{ selectedTrackId?: string | null }>;
	captureProjectGeneration(projectId?: string | null): EditorProjectToken;
	assertProjectGeneration(token: EditorProjectToken): void;
	readonly actions: Readonly<{ edit: Readonly<{ commit(command: SoundscaperNativePluginBindingCommand): unknown }> }>;
}

export type TracktionEffectStateLibrary = Pick<SoundscaperDesktopProjectLibraryRenderer, 'persistNativePluginState' | 'readNativePluginState'>;

export function createTracktionEffectAuthoring(controller: TracktionEffectAuthoringController,
	bridge: TracktionEffectAuthoringBridge, library: TracktionEffectStateLibrary,
	admission: ReturnType<typeof createTracktionSavedEffectAdmission>) {
	return {
		catalog: () => bridge.catalog(),
		scan: () => bridge.scan(),
		target() {
			const project = controller.project;
			if (!project || !validateSoundscaperProject(project)) return null;
			const { selectedTrackId } = controller.getSnapshot();
			const track = project.tracks.find(candidate => candidate.id === selectedTrackId && candidate.type === 'audio');
			if (!track) return null;
			const trackId = track.id;
			const token = controller.captureProjectGeneration(project.id);
			function active() {
				controller.assertProjectGeneration(token);
				const value = controller.project;
				const project = validateSoundscaperProject(value) ? value : null;
				const target = project?.tracks.find(candidate => candidate.id === trackId);
				return project && target?.type === 'audio' ? { project, track: target } : null;
			}
			function current() {
				const selection = active();
				if (!selection || selectAudioEditorEditBlock(controller.getSnapshot()).blocked) {
					throw new Error('The selected audio track is unavailable for editing.');
				}
				return selection;
			}
			function attached(effectId: string) {
				const { project: active, track: selected } = current();
				const slot = selected.effects.find(candidate => candidate.id === effectId && candidate.type === 'native-plugin');
				if (!slot) throw new Error('The selected effect was removed.');
				const effect = normalizeNativePluginEffect(slot);
				const state = active.nativePluginStates.find(candidate => candidate.instanceId === effect.params.instanceId);
				if (!state) throw new Error('The selected effect has no editable state.');
				return { effect, state, sampleRate: active.sampleRate };
			}
			return {
				name: track.name,
				effects: () => active()?.track.effects.filter(effect => effect.type === 'native-plugin').map(normalizeNativePluginEffect) ?? [],
				async openParameters(effectId: string) {
					const base = attached(effectId);
					const { format, stablePluginId: stableId, binarySha256: sha256, stateBody } = base.state;
					const stored = await library.readNativePluginState(stateBody.bodyId);
					if (!stored || stored.sha256 !== stateBody.sha256 || stored.byteLength !== stateBody.byteLength) {
						throw new Error('The selected effect has no verified state body.');
					}
					assertBinding();
					const request = { identity: { format, stableId, sha256 }, sampleRate: base.sampleRate, bytes: stored.bytes };
					const parameters = await bridge.parameters(request);
					assertBinding();
					return {
						parameters,
						async apply(changes: readonly TracktionEffectParameterChange[]) {
							assertBinding();
							if (!changes.length) return;
							const updated = await bridge.updateParameters({ ...request, changes });
							assertBinding();
							const body = await library.persistNativePluginState(updated.bytes);
							const { effect, state } = assertBinding();
							controller.actions.edit.commit({ type: 'native-plugin/bind', operation: 'restore', trackId,
								effect: { ...effect, params: { ...effect.params, latencyFrames: updated.latencyFrames } },
								state: { ...state, latencySamples: updated.latencyFrames, stateBody: body } });
						},
					};

					function assertBinding() {
						const latest = attached(effectId);
						if (JSON.stringify(latest) !== JSON.stringify(base)) throw new Error('The selected effect changed while its parameters were open.');
						return latest;
					}
				},
				async add(installationId: string) {
					const { sampleRate } = current().project;
					const opened = await bridge.initialize({ installationId, sampleRate });
					if (!opened) return null;
					current();
					const stateBody = await library.persistNativePluginState(opened.bytes);
					const { format, stableId: stablePluginId, sha256: binarySha256 } = opened.identity;
					const instanceId = createStableId('native-plugin');
					const state = createSoundscaperNativePluginState({ instanceId, format, stablePluginId, binarySha256,
						stateBody, latencySamples: opened.latencyFrames, enabled: true, bypassed: false, continuity: 'live' });
					const effect = createNativePluginEffect({ params: { instanceId, latencyFrames: state.latencySamples },
						context: { format, stablePluginId, binarySha256 } });
					const command: SoundscaperNativePluginBindingCommand = { type: 'native-plugin/bind', operation: 'author',
						trackId, effect, state };
					const preview = applySoundscaperProjectCommand(current().project, command);
					const edit = readTracktionEditorEdit(preview, { renderNativePlugins: true });
					if (!edit?.effectInstances.has(instanceId)) throw new Error('This routing or effect chain cannot play the selected plug-in through Tracktion.');
					admission.admit(preview.id, state);
					controller.actions.edit.commit(command);
					return effect.id;
				},
			};
		},
	};
}
