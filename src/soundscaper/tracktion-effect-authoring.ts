/* SPDX-License-Identifier: AGPL-3.0-only */

import { createNativePluginEffect } from '../common/editor/native-plugin-effect.ts';
import { createStableId } from '../common/editor/stable-id.js';
import { selectAudioEditorEditBlock, type AudioEditorEditBlockingSnapshot } from '../common/editor/edit-blocking.ts';
import type { EditorProjectToken } from '../common/editor/controller/shared/lifecycle.ts';
import type { SoundscaperDesktopProjectLibraryRenderer } from './desktop-project-library-renderer.ts';
import { createSoundscaperNativePluginState } from './editor-native-plugin-state.ts';
import { applySoundscaperProjectCommand, type SoundscaperNativePluginBindingCommand } from './editor-project-commands.ts';
import { validateSoundscaperProject } from './editor-project-validation.ts';
import type { TracktionEffectAuthoringBridge } from './tracktion-effect-contract.ts';
import { readTracktionEditorEdit } from './tracktion-editor-edit.ts';
import type { createTracktionSavedEffectAdmission } from './tracktion-saved-effect-admission.ts';

export interface TracktionEffectAuthoringController {
	readonly project: unknown;
	getSnapshot(): AudioEditorEditBlockingSnapshot & Readonly<{ selectedTrackId?: string | null }>;
	captureProjectGeneration(projectId?: string | null): EditorProjectToken;
	assertProjectGeneration(token: EditorProjectToken): void;
	readonly actions: Readonly<{ edit: Readonly<{ commit(command: SoundscaperNativePluginBindingCommand): unknown }> }>;
}

export function createTracktionEffectAuthoring(controller: TracktionEffectAuthoringController,
	bridge: TracktionEffectAuthoringBridge, library: Pick<SoundscaperDesktopProjectLibraryRenderer, 'persistNativePluginState'>,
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
			function current() {
				controller.assertProjectGeneration(token);
				const value = controller.project;
				if (!validateSoundscaperProject(value) || selectAudioEditorEditBlock(controller.getSnapshot()).blocked
					|| !value.tracks.some(candidate => candidate.id === trackId && candidate.type === 'audio')) {
					throw new Error('The selected audio track is unavailable for editing.');
				}
				return value;
			}
			return {
				name: track.name,
				async add(installationId: string) {
					const { sampleRate } = current();
					const opened = await bridge.initialize({ installationId, sampleRate });
					if (!opened) return false;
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
					const preview = applySoundscaperProjectCommand(current(), command);
					const edit = readTracktionEditorEdit(preview, { renderNativePlugins: true });
					if (!edit?.effectInstances.has(instanceId)) throw new Error('This routing or effect chain cannot play the selected plug-in through Tracktion.');
					admission.admit(preview.id, state);
					controller.actions.edit.commit(command);
					return true;
				},
			};
		},
	};
}
