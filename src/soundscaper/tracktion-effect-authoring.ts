/* SPDX-License-Identifier: AGPL-3.0-only */

import { createNativePluginEffect, normalizeNativePluginEffect } from '../common/editor/native-plugin-effect.ts';
import { createStableId } from '../common/editor/stable-id.js';
import { selectAudioEditorEditBlock, type AudioEditorEditBlockingSnapshot } from '../common/editor/edit-blocking.ts';
import type { EditorProjectToken } from '../common/editor/controller/shared/lifecycle.ts';
import type { SoundscaperDesktopProjectLibraryRenderer } from './desktop-project-library-renderer.ts';
import { createSoundscaperNativePluginState } from './editor-native-plugin-state.ts';
import { applySoundscaperProjectCommand, type SoundscaperNativePluginBindingCommand } from './editor-project-commands.ts';
import { validateSoundscaperProject } from './editor-project-validation.ts';
import type { TracktionCapturedEffectState, TracktionEffectAuthoringBridge, TracktionEffectParameterChange } from './tracktion-effect-contract.ts';
import { readTracktionEditorEdit } from './tracktion-editor-edit.ts';
import type { createTracktionSavedEffectAdmission } from './tracktion-saved-effect-admission.ts';

export interface TracktionEffectAuthoringController {
	readonly project: unknown;
	getSnapshot(): AudioEditorEditBlockingSnapshot & Readonly<{ selectedTrackId?: string | null; selectedClipId?: string | null }>;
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
		target(scope: 'track' | 'clip' = 'track') {
			const project = controller.project;
			if (!project || !validateSoundscaperProject(project)) return null;
			const { selectedTrackId, selectedClipId } = controller.getSnapshot();
			const clip = scope === 'clip' ? project.clips.find(candidate => candidate.id === selectedClipId) : undefined;
			if (scope === 'clip' && clip?.kind !== 'audio') return null;
			const track = project.tracks.find(candidate => candidate.type === 'audio'
				&& (clip ? candidate.clipIds.includes(clip.id) : candidate.id === selectedTrackId));
			if (!track) return null;
			const binding = { trackId: track.id, ...(clip && { clipId: clip.id }) };
			const token = controller.captureProjectGeneration(project.id);
			function active() {
				controller.assertProjectGeneration(token);
				const value = controller.project;
				const project = validateSoundscaperProject(value) ? value : null;
				const target = project?.tracks.find(candidate => candidate.id === binding.trackId);
				if (!project || target?.type !== 'audio') return null;
				const leaf = binding.clipId && target.clipIds.includes(binding.clipId)
					? project.clips.find(candidate => candidate.id === binding.clipId) : undefined;
				if (binding.clipId && leaf?.kind !== 'audio') return null;
				return { project, rack: leaf?.kind === 'audio' ? leaf.effects ?? [] : target.effects };
			}
			function current() {
				const selection = active();
				if (!selection || selectAudioEditorEditBlock(controller.getSnapshot()).blocked) {
					throw new Error('The selected audio rack is unavailable for editing.');
				}
				return selection;
			}
			function attached(effectId: string) {
				const { project: active, rack } = current();
				const slot = rack.find(candidate => candidate.id === effectId && candidate.type === 'native-plugin');
				if (!slot) throw new Error('The selected effect was removed.');
				const effect = normalizeNativePluginEffect(slot);
				const state = active.nativePluginStates.find(candidate => candidate.instanceId === effect.params.instanceId);
				if (!state) throw new Error('The selected effect has no editable state.');
				return { effect, state, sampleRate: active.sampleRate };
			}
			async function openSavedBinding(effectId: string) {
				const base = attached(effectId);
				const { format, stablePluginId: stableId, binarySha256: sha256, stateBody } = base.state;
				const stored = await library.readNativePluginState(stateBody.bodyId);
				if (!stored || stored.sha256 !== stateBody.sha256 || stored.byteLength !== stateBody.byteLength) {
					throw new Error('The selected effect has no verified state body.');
				}
				assertBinding();
				const request = { identity: { format, stableId, sha256 }, sampleRate: base.sampleRate, bytes: stored.bytes };
				return { request, assertBinding, commit };

				function assertBinding() {
					const latest = attached(effectId);
					if (JSON.stringify(latest) !== JSON.stringify(base)) throw new Error('The selected effect changed while its editor was open.');
					return latest;
				}
				async function commit(updated: TracktionCapturedEffectState): Promise<void> {
					assertBinding();
					if (updated.latencyFrames === base.state.latencySamples && equalState(updated.bytes, request.bytes)) return;
					const body = await library.persistNativePluginState(updated.bytes);
					const { effect, state } = assertBinding();
					controller.actions.edit.commit({ type: 'native-plugin/bind', operation: 'restore', ...binding,
						effect: { ...effect, params: { ...effect.params, latencyFrames: updated.latencyFrames } },
						state: { ...state, latencySamples: updated.latencyFrames, stateBody: body } });
				}
			}
			return {
				name: clip?.title ?? track.name,
				hasVendorWindows: Boolean(bridge.vendor),
				effects: () => active()?.rack.filter(effect => effect.type === 'native-plugin').map(normalizeNativePluginEffect) ?? [],
				async openParameters(effectId: string) {
					const { request, assertBinding, commit } = await openSavedBinding(effectId);
					const parameters = await bridge.parameters(request);
					assertBinding();
					return {
						parameters,
						async apply(changes: readonly TracktionEffectParameterChange[]) {
							assertBinding();
							if (!changes.length) return;
							await commit(await bridge.updateParameters({ ...request, changes }));
						},
					};
				},
				async openVendorWindow(effectId: string) {
					const vendor = bridge.vendor;
					if (!vendor) throw new Error('The installed plug-in has no vendor interface.');
					const { request, assertBinding, commit } = await openSavedBinding(effectId);
					const id = await vendor.open(request);
					if (!id) throw new Error('The installed plug-in has no vendor interface.');
					try { assertBinding(); }
					catch (error) { await vendor.close(id, false); throw error; }
					let closed = false;
					return {
						async close(save: boolean) {
							if (closed) return;
							closed = true;
							if (save) {
								try { assertBinding(); }
								catch (error) { await vendor.close(id, false); throw error; }
							}
							const captured = await vendor.close(id, save);
							if (save && captured) await commit(captured);
						},
					};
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
						...binding, effect, state };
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

function equalState(left: Uint8Array, right: Uint8Array): boolean {
	return left.byteLength === right.byteLength && left.every((value, index) => value === right[index]);
}
